"""Async slurmrestd client: version discovery, authentication, concurrent fetch."""

import asyncio
import codecs
import contextlib
import json
import logging
import os
import queue
import re
import ssl
import sys
import time
from collections.abc import Awaitable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import jwt

from swn.config import DEFAULT_ACCOUNTING_INTERVAL, SlurmrestdConfig
from swn.normalize import JOB_FIELDS

log = logging.getLogger(__name__)

# Newest data parser version covered by the tests and captured fixtures. Discovery
# prefers it (or the newest older one) and only uses a newer one when nothing else works.
MAX_TESTED = 44
OLDEST_SUPPORTED = 40
# Fetched together with /ping. /jobs is fetched on its own, as it is far slower.
CHEAP_ENDPOINTS = ("nodes", "partitions", "reservations")
SLURMDB_ENDPOINTS = ("qos", "accounts", "associations")
JWT_LIFETIME_S = 300
# After this many failed polls in a row the cached API version is discovered again,
# at most once per backoff period (doubling up to the maximum).
REDISCOVER_AFTER = 3
BACKOFF_S = 60.0
MAX_BACKOFF_S = 3600.0
AUTH_STATUSES = {401, 403, 511}
# Polls start about poll_interval apart, give or take timer jitter. Without this slack an
# interval equal to the poll interval would be missed on every other poll.
INTERVAL_SLACK_S = 1.0
# A group of requests (ping, nodes, partitions and reservations; jobs; accounting) is not
# started again before slurmrestd has had LOAD_FACTOR times as long as the group's last
# run to itself. A 20 s /jobs answer is then asked for at most every 100 s, while 0.3 s
# answers change nothing. This way the dashboard alone never keeps slurmrestd busy.
LOAD_FACTOR = 4
_VERSION_PATH = re.compile(r"^/slurm/v0\.0\.(\d+)/")
_NUMBER_KEYS = frozenset(("set", "infinite", "number"))


class SlurmrestdError(Exception):
    pass


class VersionNotFound(SlurmrestdError):
    pass


@dataclass(frozen=True)
class Fetched:
    """One poll worth of raw responses, keyed by endpoint name."""

    api_version: str
    slurm_version: str | None
    raw: dict[str, dict[str, Any] | None]
    # Wall time the job list was fetched, when it comes from an earlier poll.
    jobs_at: int | None = None


def _compact(obj: dict[str, Any]) -> Any:
    """``json.loads`` object hook that keeps parsed responses small.

    ``{"set", "infinite", "number"}`` objects become the number (or None), and job
    records keep only the fields that are normalised. That drops ``job_resources``
    (per core allocation detail, about half of a real job record) while parsing,
    instead of holding every job's copy in memory at once.
    """
    if len(obj) == 3 and obj.keys() == _NUMBER_KEYS:
        return None if obj["infinite"] or not obj["set"] else obj["number"]
    if "job_id" in obj and "job_state" in obj:
        return {key: obj[key] for key in JOB_FIELDS if key in obj}
    return obj


_DECODER = json.JSONDecoder(object_hook=_compact)
_WHITESPACE = " \t\n\r"
WINDOW = 1 << 20
STREAM_QUEUE_CHUNKS = 64


class _Reader:
    """Decodes UTF-8 chunks as they come, keeping only a window of text in memory."""

    def __init__(self, chunks: Iterator[bytes | memoryview]) -> None:
        self.chunks = chunks
        self.done = False
        self.decoder = codecs.getincrementaldecoder("utf-8")()
        self.text = ""
        self.pos = 0

    def fill(self, chars: int) -> None:
        """Make sure at least ``chars`` characters are buffered after ``pos``, if possible."""
        parts = [self.text[self.pos :]]
        buffered = len(parts[0])
        while buffered < chars and not self.done:
            chunk = next(self.chunks, None)
            if chunk is None:
                self.done = True
                parts.append(self.decoder.decode(b"", final=True))
            else:
                parts.append(self.decoder.decode(chunk))
            buffered += len(parts[-1])
        self.text, self.pos = "".join(parts), 0

    def peek(self) -> str:
        """The next non-whitespace character ("" at the end), without consuming it."""
        while True:
            while self.pos < len(self.text) and self.text[self.pos] in _WHITESPACE:
                self.pos += 1
            if self.pos < len(self.text) or self.done:
                return self.text[self.pos : self.pos + 1]
            self.fill(WINDOW)

    def expect(self, chars: str) -> str:
        found = self.peek()
        if not found or found not in chars:
            raise ValueError(f"invalid JSON: expected one of {chars!r}, got {found!r}")
        self.pos += 1
        return found

    def value(self) -> Any:
        self.peek()
        while True:
            try:
                obj, end = _DECODER.raw_decode(self.text, self.pos)
            except json.JSONDecodeError:
                if self.done:
                    raise
                obj, end = None, len(self.text)
            # A value ending exactly at the window edge (e.g. a number) may be cut short.
            if end < len(self.text) or self.done:
                self.pos = end
                return obj
            self.fill(2 * (len(self.text) - self.pos) + WINDOW)  # grow geometrically


def parse_json(content: bytes | bytearray) -> Any:
    view = memoryview(content)
    return parse_chunks(view[i : i + WINDOW] for i in range(0, len(view), WINDOW))


def parse_chunks(chunks: Iterator[bytes | memoryview]) -> Any:
    """Parse a slurmrestd response arriving in chunks, with :func:`_compact` applied.

    Arrays directly under the top-level object (``jobs``, ``nodes``, ...) are decoded
    one element at a time from a sliding window. Neither the raw bytes nor the full text
    of a response of hundreds of MB is ever held at once, only the compacted result.
    """
    reader = _Reader(chunks)
    if reader.peek() != "{":
        reader.fill(sys.maxsize)
        return reader.value()
    reader.expect("{")
    result: dict[str, Any] = {}
    if reader.peek() == "}":
        reader.expect("}")
    else:
        while True:
            key = reader.value()
            reader.expect(":")
            if reader.peek() == "[":
                reader.expect("[")
                items: list[Any] = []
                if reader.peek() == "]":
                    reader.expect("]")
                else:
                    while True:
                        items.append(reader.value())
                        if reader.expect(",]") == "]":
                            break
                result[key] = items
            else:
                result[key] = reader.value()
            if reader.expect(",}") == "}":
                break
    if reader.peek():
        raise ValueError("invalid JSON: data after the top-level object")
    return result


def slurm_version(ping: dict[str, Any]) -> str | None:
    slurm = (ping.get("meta") or {}).get("slurm") or {}
    if slurm.get("release"):
        return str(slurm["release"])
    version = slurm.get("version") or {}
    parts = [version.get(k) for k in ("major", "minor", "micro")]
    return ".".join(str(p) for p in parts) if all(p is not None for p in parts) else None


def _error_detail(content: bytes, body: Any, reason: str) -> str:
    if isinstance(body, dict):
        for error in body.get("errors") or []:
            if isinstance(error, dict) and (error.get("description") or error.get("error")):
                return str(error.get("description") or error.get("error"))
    return content[:200].decode(errors="replace").strip() or reason


async def _parse_stream(response: httpx.Response) -> Any:
    """Feed the body to :func:`parse_chunks` in a worker thread while it downloads.

    A bounded queue between the two keeps at most a few MB of raw bytes in memory, and
    the event loop only moves chunks around.
    """
    chunks: queue.Queue[bytes | None] = queue.Queue(maxsize=STREAM_QUEUE_CHUNKS)

    def pull() -> Iterator[bytes]:
        while (chunk := chunks.get()) is not None:
            yield chunk

    parser = asyncio.ensure_future(asyncio.to_thread(parse_chunks, pull()))

    async def offer(chunk: bytes | None) -> None:
        while not parser.done():
            try:
                chunks.put_nowait(chunk)
                return
            except queue.Full:
                pass
            try:  # the parser is behind: wait for room without blocking the event loop
                await asyncio.to_thread(chunks.put, chunk, True, 0.5)
                return
            except queue.Full:
                continue

    try:
        async for chunk in response.aiter_bytes():
            await offer(chunk)
            if parser.done():
                break
    except BaseException:
        await offer(None)
        with contextlib.suppress(Exception):
            await parser
        raise
    await offer(None)
    return await parser


class _Pace:
    """When a group of requests may run again: ``interval`` after its last success, and
    not before slurmrestd has rested LOAD_FACTOR times as long as the last run took."""

    def __init__(self, interval: float = 0) -> None:
        self.interval = interval
        self.succeeded: float | None = None  # start of the last successful run
        self.finished = 0.0
        self.took = 0.0

    def rested_at(self) -> float:
        return self.finished + LOAD_FACTOR * self.took

    def interval_passed(self, now: float) -> bool:
        return self.succeeded is None or now - self.succeeded >= self.interval - INTERVAL_SLACK_S

    def due(self, now: float) -> bool:
        return self.interval_passed(now) and now >= self.rested_at()

    async def run(self, requests: list[Awaitable[Any]]) -> list[Any]:
        """Await the requests concurrently and time them. Exceptions are returned."""
        if not requests:
            return []
        started = time.monotonic()
        results = await asyncio.gather(*requests, return_exceptions=True)
        self.finished = time.monotonic()
        self.took = self.finished - started
        if all(isinstance(r, dict) for r in results):
            self.succeeded = started
        return results


class SlurmrestdClient:
    def __init__(
        self,
        cfg: SlurmrestdConfig,
        accounting_interval: float = DEFAULT_ACCOUNTING_INTERVAL,
        jobs_interval: float = 0,
    ) -> None:
        self.cfg = cfg
        verify: ssl.SSLContext | bool = cfg.verify_tls
        if cfg.verify_tls and cfg.ca_file:
            verify = ssl.create_default_context(cafile=cfg.ca_file)
        self._http = httpx.AsyncClient(base_url=cfg.url, verify=verify, timeout=cfg.timeout)
        self._auto = cfg.api_version == "auto"
        self._version = None if self._auto else cfg.api_version
        self._secrets: set[str] = {p for p in (urlsplit(cfg.url).password, cfg.token) if p}
        self._failures = 0
        self._backoff = BACKOFF_S
        self._rediscover_at = 0.0
        self._openapi_at = 0.0
        self._warned_untested = False
        self._slurm = _Pace()
        self._jobs = _Pace(jobs_interval)
        self._accounting = _Pace(accounting_interval)
        self._told_slow_jobs = False
        # Last good (compacted) answers, reused until they are fetched again.
        self._job_list: dict[str, Any] | None = None
        self._job_list_at = 0
        self._slurmdb: dict[str, dict[str, Any] | None] = dict.fromkeys(SLURMDB_ENDPOINTS)

    async def close(self) -> None:
        await self._http.aclose()

    def _token(self) -> str | None:
        """The token for this poll. Files are re-read every time so rotation works."""
        cfg = self.cfg
        if cfg.token:
            return cfg.token
        if cfg.token_env:
            token = os.environ.get(cfg.token_env)
            if not token:
                raise SlurmrestdError(f"environment variable {cfg.token_env} is not set")
            return token.strip()
        try:
            if cfg.token_file:
                return Path(cfg.token_file).read_text().strip().removeprefix("SLURM_JWT=")
            if cfg.jwt_key_file:
                key = Path(cfg.jwt_key_file).read_bytes()
                now = int(time.time())
                claims = {"sun": cfg.user, "iat": now, "exp": now + JWT_LIFETIME_S}
                return jwt.encode(claims, key, algorithm="HS256")
        except OSError as err:
            raise SlurmrestdError(f"cannot read {err.filename}: {err.strerror}") from err
        return None

    def _headers(self) -> dict[str, str]:
        headers = {}
        if self.cfg.user:
            headers["X-SLURM-USER-NAME"] = self.cfg.user
        if token := self._token():
            headers["X-SLURM-USER-TOKEN"] = token
            self._secrets.add(token)
        return headers

    def _error(self, message: str) -> SlurmrestdError:
        """An error whose text never contains the token or a URL password."""
        for secret in self._secrets:
            message = message.replace(secret, "***")
        return SlurmrestdError(message)

    async def _get(self, path: str, headers: dict[str, str]) -> dict[str, Any]:
        """GET and parse a JSON object (see :func:`parse_chunks`)."""
        try:
            async with self._http.stream("GET", path, headers=headers) as response:
                if response.status_code >= 400:
                    raise self._status_error(path, response, await response.aread())
                try:
                    body = await _parse_stream(response)
                except ValueError as err:
                    raise self._error(f"GET {path}: invalid JSON: {err}") from None
        except httpx.HTTPError as err:
            detail = str(err) or "no detail"
            raise self._error(f"GET {path}: {type(err).__name__}: {detail}") from None
        if not isinstance(body, dict):
            raise self._error(f"GET {path}: expected a JSON object")
        return body

    def _status_error(self, path: str, response: httpx.Response, content: bytes) -> SlurmrestdError:
        try:
            body = json.loads(content)
        except ValueError:
            body = None
        detail = _error_detail(content, body, response.reason_phrase)
        message = f"GET {path}: HTTP {response.status_code}: {detail}"
        if response.status_code in AUTH_STATUSES:
            message += " (check the token and user)"
        if response.status_code == 404 and path.endswith("/ping"):
            return VersionNotFound(message)
        return self._error(message)

    async def _optional(self, path: str, headers: dict[str, str]) -> dict[str, Any] | None:
        """slurmdb endpoints: missing slurmdbd must not fail the whole poll."""
        try:
            return await self._get(path, headers)
        except SlurmrestdError as err:
            log.debug("%s unavailable: %s", path, err)
            return None

    async def discover_version(self, headers: dict[str, str]) -> str:
        """Newest API version at or below MAX_TESTED that answers /ping.

        /ping is tiny; the 2 MB /openapi/v3 document is only read when none of the
        tested versions exist, and then at most once per backoff period.
        """
        for minor in range(MAX_TESTED, OLDEST_SUPPORTED - 1, -1):
            try:
                await self._get(f"/slurm/v0.0.{minor}/ping", headers)
            except VersionNotFound:
                continue
            return f"v0.0.{minor}"
        if time.monotonic() < self._openapi_at:
            raise self._error("no tested API version answers /ping; will check /openapi/v3 later")
        self._openapi_at = time.monotonic() + self._backoff
        spec = await self._get("/openapi/v3", headers)
        offered = {
            int(m.group(1)) for path in spec.get("paths") or {} if (m := _VERSION_PATH.match(path))
        }
        if not offered:
            raise self._error("no slurm API version listed in /openapi/v3")
        newest = max(offered)
        if newest > MAX_TESTED and not self._warned_untested:
            log.warning(
                "using untested slurmrestd API v0.0.%d (newest tested: v0.0.%d)", newest, MAX_TESTED
            )
            self._warned_untested = True
        return f"v0.0.{newest}"

    async def job_script(self, job_id: int) -> tuple[str | None, str | None]:
        """Batch script of one job from accounting: ``(script, None)`` or ``(None, reason)``.

        Only ``/slurmdb/{v}/jobs?show_batch_script&step=<id>`` returns scripts. A job the
        token's user may not read is silently left out, like a job without a stored script.
        """
        if self._version is None:
            return None, "unavailable"
        path = f"/slurmdb/{self._version}/jobs?show_batch_script=true&step={job_id}"
        try:
            body = await self._get(path, self._headers())
        except SlurmrestdError as err:
            log.warning("%s: job script lookup failed: %s", self.cfg.url, err)
            return None, "unavailable"
        for job in body.get("jobs") or []:
            if isinstance(job, dict) and job.get("job_id") == job_id:
                script = job.get("script")
                if isinstance(script, str) and script.strip():
                    return script, None
        return None, "not_stored"

    def _note_failure(self) -> None:
        self._failures += 1
        now = time.monotonic()
        if self._auto and self._failures >= REDISCOVER_AFTER and now >= self._rediscover_at:
            # The cluster may have been upgraded and dropped this data parser.
            self._version = None
            self._rediscover_at = now + self._backoff
            self._backoff = min(self._backoff * 2, MAX_BACKOFF_S)

    def pause(self) -> float:
        """Seconds the next poll must wait so that /ping, nodes, partitions and
        reservations respect LOAD_FACTOR too."""
        return max(0.0, self._slurm.rested_at() - time.monotonic())

    def _jobs_due(self, now: float) -> bool:
        if self._job_list is None:
            return True  # nothing to show without a job list
        pace = self._jobs
        if pace.interval_passed(now) and now < pace.rested_at() and not self._told_slow_jobs:
            self._told_slow_jobs = True
            log.info(
                "%s: /jobs took %.0f s, so the job list is refreshed at most every %.0f s "
                "instead of every %.0f s, to leave slurmrestd time for other clients",
                self.cfg.url,
                pace.took,
                (LOAD_FACTOR + 1) * pace.took,
                pace.interval,
            )
        return pace.due(now)

    def _keep_slurmdb(self, answers: list[Any]) -> None:
        """A failed slurmdb request keeps the previous answer. It is asked for again on the
        next poll, since only a complete success restarts the accounting interval."""
        for name, answer in zip(SLURMDB_ENDPOINTS, answers, strict=True):
            if isinstance(answer, dict):
                self._slurmdb[name] = answer

    async def fetch(self) -> Fetched:
        try:
            return await self._fetch()
        except Exception:
            self._note_failure()
            raise

    async def _fetch(self) -> Fetched:
        headers = self._headers()
        if self._version is None:
            self._version = await self.discover_version(headers)
            log.info("%s: using slurmrestd API %s", self.cfg.url, self._version)
        version = self._version
        now = time.monotonic()
        cheap = [f"/slurm/{version}/{name}" for name in ("ping", *CHEAP_ENDPOINTS)]
        jobs = [f"/slurm/{version}/jobs"] if self._jobs_due(now) else []
        slurmdb = (
            [f"/slurmdb/{version}/{name}" for name in SLURMDB_ENDPOINTS]
            if self._accounting.due(now)
            else []
        )
        cheap_results, jobs_results, slurmdb_results = await asyncio.gather(
            self._slurm.run([self._get(path, headers) for path in cheap]),
            self._jobs.run([self._get(path, headers) for path in jobs]),
            self._accounting.run([self._optional(path, headers) for path in slurmdb]),
        )
        if slurmdb_results:
            self._keep_slurmdb(slurmdb_results)
        if jobs_results and isinstance(jobs_results[0], dict):
            self._job_list, self._job_list_at = jobs_results[0], int(time.time())
        results = (*cheap_results, *jobs_results)
        if error := next((r for r in results if isinstance(r, BaseException)), None):
            raise error
        self._failures, self._backoff = 0, BACKOFF_S
        ping, nodes, partitions, reservations = cheap_results
        return Fetched(
            api_version=version,
            slurm_version=slurm_version(ping),
            raw={
                "nodes": nodes,
                "jobs": self._job_list,
                "partitions": partitions,
                "reservations": reservations,
                **self._slurmdb,
            },
            jobs_at=None if jobs_results else self._job_list_at,
        )
