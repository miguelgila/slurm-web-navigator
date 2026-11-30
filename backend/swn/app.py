"""HTTP API and static frontend."""

import os
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, PlainTextResponse
from starlette.middleware.gzip import GZipMiddleware

from swn import __version__
from swn.config import Config, load_config
from swn.scripts import Script
from swn.store import RESOURCES, Payload, Snapshot, Store, make_payload

DEFAULT_STATIC_DIR = "/app/static"
SECURITY_HEADERS = [
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-frame-options", b"DENY"),
]
# The built frontend loads only its own script and stylesheet files (no inline code).
CONTENT_SECURITY_POLICY = (
    b"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    b"connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; "
    b"form-action 'none'; frame-ancestors 'none'"
)
NO_FRONTEND = (
    "Slurm Web Navigator is running, but the web frontend is not installed.\n"
    "The API is available under /api, for example /api/clusters.\n"
)


def _etag_matches(header: str | None, etag: str) -> bool:
    if not header:
        return False
    if header.strip() == "*":
        return True
    return any(tag.strip().removeprefix("W/") == etag for tag in header.split(","))


def _accepts_gzip(header: str | None) -> bool:
    for part in (header or "").split(","):
        coding, _, params = part.partition(";")
        if coding.strip().lower() == "gzip":
            _, _, q = params.partition("q=")
            try:
                return float(q or 1) > 0
            except ValueError:
                return True
    return False


def payload_response(request: Request, payload: Payload) -> Response:
    """Serve a pre-serialised payload, honouring If-None-Match and Accept-Encoding."""
    headers = {"ETag": payload.etag, "Cache-Control": "no-cache", "Vary": "Accept-Encoding"}
    if _etag_matches(request.headers.get("if-none-match"), payload.etag):
        return Response(status_code=304, headers=headers)
    if _accepts_gzip(request.headers.get("accept-encoding")):
        headers["Content-Encoding"] = "gzip"
        return Response(payload.gzipped, media_type="application/json", headers=headers)
    return Response(payload.body, media_type="application/json", headers=headers)


class SecurityHeaders:
    """Adds the security headers to every response, and a CSP to HTML pages."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.extend(SECURITY_HEADERS)
                content_type = dict(headers).get(b"content-type", b"")
                if content_type.startswith(b"text/html"):
                    headers.append((b"content-security-policy", CONTENT_SECURITY_POLICY))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


def _api(store: Store, config: Config, app_version: str) -> APIRouter:
    router = APIRouter(prefix="/api")

    def get(path: str, **options: Any) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        """A GET route that also answers HEAD (kept out of the OpenAPI schema)."""

        def register(endpoint: Callable[..., Any]) -> Callable[..., Any]:
            router.add_api_route(path, endpoint, methods=["GET"], **options)
            router.add_api_route(path, endpoint, methods=["HEAD"], include_in_schema=False)
            return endpoint

        return register

    def snapshot(cluster_id: str) -> Snapshot:
        state = store.clusters.get(cluster_id)
        if state is None:
            raise HTTPException(404, f"unknown cluster {cluster_id!r}")
        if state.snapshot is None:
            reason = f": {state.error}" if state.error else ""
            raise HTTPException(503, f"cluster {cluster_id!r} has not been polled yet{reason}")
        return state.snapshot

    @get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @get("/version")
    def version() -> dict[str, str]:
        return {"version": app_version}

    @get("/clusters")
    def clusters(request: Request) -> Response:
        items = [state.summary() for state in store.clusters.values()]
        return payload_response(request, make_payload(items))

    @get("/clusters/{cluster_id}/nodes/{name}")
    def node(request: Request, cluster_id: str, name: str) -> Response:
        snap = snapshot(cluster_id)
        item = snap.nodes_by_name.get(name)
        if item is None:
            raise HTTPException(404, f"unknown node {name!r}")
        jobs = [snap.jobs_by_id[i] for i in item["jobs"] if i in snap.jobs_by_id]
        body = {
            "updated_at": snap.updated_at,
            "node": {**item, **snap.data.node_extra[name]},
            "jobs": jobs,
        }
        return payload_response(request, make_payload(body))

    def known_job(snap: Snapshot, job_id: str) -> dict[str, Any]:
        valid = job_id.isascii() and job_id.isdecimal()
        item = snap.jobs_by_id.get(int(job_id)) if valid else None
        if item is None:
            raise HTTPException(404, f"unknown job {job_id!r}")
        return item

    @get("/clusters/{cluster_id}/jobs/{job_id}")
    def job(request: Request, cluster_id: str, job_id: str) -> Response:
        snap = snapshot(cluster_id)
        item = known_job(snap, job_id)
        detail = {**item, **snap.data.job_extra[item["id"]]}
        if not config.show_job_commands:
            # Command lines can carry passwords or keys.
            detail["command"] = detail["submit_line"] = None
        body = {"updated_at": snap.jobs_updated_at, "computed_at": snap.updated_at, "job": detail}
        return payload_response(request, make_payload(body))

    @get("/clusters/{cluster_id}/jobs/{job_id}/script")
    async def job_script(cluster_id: str, job_id: str) -> Response:
        """Batch script, looked up in accounting on demand. Only jobs in the current
        snapshot can be asked for, so the endpoint cannot probe arbitrary job ids."""
        item = known_job(snapshot(cluster_id), job_id)
        if config.show_job_scripts:
            result = await store.clusters[cluster_id].scripts.get(item["id"])
        else:
            result = Script(None, "disabled", int(time.time()))
        body = {
            "updated_at": result.looked_up_at,
            "job_id": item["id"],
            "script": result.script,
            "reason": result.reason,
        }
        return Response(
            make_payload(body).body,
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )

    @get("/clusters/{cluster_id}/{resource}")
    def resource(request: Request, cluster_id: str, resource: str) -> Response:
        if resource not in RESOURCES:
            raise HTTPException(404, f"unknown resource {resource!r}")
        snap = snapshot(cluster_id)
        return payload_response(request, snap.payloads[resource])

    @get("/{path:path}", include_in_schema=False)
    def not_found(path: str) -> None:
        raise HTTPException(404, "Not Found")

    return router


def _frontend(app: FastAPI, static_dir: Path) -> None:
    root = static_dir.resolve()
    index = root / "index.html"

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def frontend(path: str) -> Response:
        if not index.is_file():
            if path:
                raise HTTPException(404, "Not Found")
            return PlainTextResponse(NO_FRONTEND)
        target = (root / path).resolve()
        if path and target.is_file() and target.is_relative_to(root):
            # Vite puts content-hashed files under assets/.
            immutable = path.startswith("assets/")
            cache = "public, max-age=31536000, immutable" if immutable else "no-cache"
            return FileResponse(target, headers={"Cache-Control": cache})
        if path.startswith("assets/"):
            raise HTTPException(404, "Not Found")
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


def create_app(config: Config | None = None, static_dir: str | None = None) -> FastAPI:
    """The application. ``SWN_VERSION`` overrides the reported version (set in the image),
    ``SWN_API_DOCS=1`` enables the interactive API docs under /api/docs."""
    config = config or load_config()
    store = Store(config)
    version = os.environ.get("SWN_VERSION") or __version__
    docs = os.environ.get("SWN_API_DOCS", "").lower() in ("1", "true", "yes")

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        await store.start()
        yield
        await store.stop()

    app = FastAPI(
        title="Slurm Web Navigator",
        version=version,
        lifespan=lifespan,
        docs_url="/api/docs" if docs else None,
        redoc_url=None,
        openapi_url="/api/openapi.json" if docs else None,
    )
    app.state.store = store
    # Pre-serialised API payloads carry their own Content-Encoding and are skipped here.
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    app.add_middleware(SecurityHeaders)
    app.include_router(_api(store, config, version))
    _frontend(app, Path(static_dir or os.environ.get("SWN_STATIC_DIR", DEFAULT_STATIC_DIR)))
    return app
