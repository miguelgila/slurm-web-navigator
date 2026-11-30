"""In-memory snapshots per cluster, refreshed by one background task each."""

import asyncio
import contextlib
import gzip
import hashlib
import json
import logging
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Protocol

from swn.config import ClusterConfig, Config, DemoConfig
from swn.demo import DemoCluster
from swn.normalize import ClusterData, normalize_cluster
from swn.scripts import ScriptCache
from swn.slurmrestd import Fetched, SlurmrestdClient, SlurmrestdError
from swn.topology import Layout, load_layout, resolve

log = logging.getLogger(__name__)
RESOURCES = ("nodes", "jobs", "partitions", "reservations", "qos", "accounts", "topology")


@dataclass(frozen=True)
class Payload:
    """A response body serialised once: plain and gzip bytes plus a strong ETag."""

    body: bytes
    gzipped: bytes
    etag: str


def make_payload(data: Any) -> Payload:
    body = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode()
    etag = f'"{hashlib.blake2b(body, digest_size=12).hexdigest()}"'
    return Payload(body, gzip.compress(body, compresslevel=6, mtime=0), etag)


@dataclass(frozen=True)
class Snapshot:
    updated_at: int
    # When the job list was fetched; earlier than updated_at when it was reused.
    jobs_updated_at: int
    api_version: str
    slurm_version: str | None
    data: ClusterData
    jobs_by_id: dict[int, dict[str, Any]]
    nodes_by_name: dict[str, dict[str, Any]]
    payloads: dict[str, Payload]


def build_snapshot(
    fetched: Fetched,
    layout: Layout | None,
    now: int,
    gpu_models: Mapping[str, str] | None = None,
) -> Snapshot:
    data = normalize_cluster(fetched.raw, now, gpu_models)
    jobs_at = now if fetched.jobs_at is None else fetched.jobs_at
    resources: dict[str, Any] = {
        "nodes": data.nodes,
        "partitions": data.partitions,
        "reservations": data.reservations,
        "qos": data.qos,
        "accounts": data.accounts,
    }
    payloads = {
        key: make_payload({"updated_at": now, key: value}) for key, value in resources.items()
    }
    # Elapsed times and progress are computed at `now`, even for a reused job list.
    payloads["jobs"] = make_payload({"updated_at": jobs_at, "computed_at": now, "jobs": data.jobs})
    topology = resolve(layout, [n["name"] for n in data.nodes])
    payloads["topology"] = make_payload({"updated_at": now, **topology})
    return Snapshot(
        updated_at=now,
        jobs_updated_at=jobs_at,
        api_version=fetched.api_version,
        slurm_version=fetched.slurm_version,
        data=data,
        jobs_by_id={j["id"]: j for j in data.jobs},
        nodes_by_name={n["name"]: n for n in data.nodes},
        payloads=payloads,
    )


class Source(Protocol):
    async def fetch(self) -> Fetched: ...

    async def job_script(self, job_id: int) -> tuple[str | None, str | None]: ...

    def pause(self) -> float: ...

    async def close(self) -> None: ...


class DemoSource:
    def __init__(self, config: DemoConfig) -> None:
        self.cluster = DemoCluster(
            nodes=config.nodes,
            seed=config.seed,
            now=int(time.time()),
            job_resources=config.job_resources,
        )

    async def fetch(self) -> Fetched:
        return await asyncio.to_thread(self.cluster.fetch, int(time.time()))

    async def job_script(self, job_id: int) -> tuple[str | None, str | None]:
        script = self.cluster.job_script(job_id)
        return (script, None) if script else (None, "not_stored")

    def pause(self) -> float:
        return 0.0

    async def close(self) -> None:
        pass


def _describe(err: Exception) -> str:
    return f"{type(err).__name__}: {err}" if str(err) else type(err).__name__


class ClusterState:
    def __init__(self, config: ClusterConfig) -> None:
        self.config = config
        self.snapshot: Snapshot | None = None
        self.error: str | None = None
        self.source: Source
        self.layout: Layout | None
        # What is actually used: nothing is fetched more often than the cluster is polled,
        # and the demo source makes everything anew on every poll.
        poll = config.poll_interval
        self.jobs_interval = poll if config.demo else max(config.jobs_interval or poll, poll)
        self.accounting_interval = poll if config.demo else max(config.accounting_interval, poll)
        topo = config.topology
        if config.demo:
            demo = DemoSource(config.demo)
            self.source = demo
            uses_files = topo.source != "auto" or topo.file or topo.layout_file
            self.layout = load_layout(topo) if uses_files else demo.cluster.layout()
        else:
            assert config.slurmrestd is not None
            self.source = SlurmrestdClient(
                config.slurmrestd,
                accounting_interval=self.accounting_interval,
                jobs_interval=self.jobs_interval,
            )
            self.layout = load_layout(topo)
        self.scripts = ScriptCache(self.source.job_script)

    @property
    def status(self) -> str:
        if self.snapshot is None:
            return "down"
        return "stale" if self.error else "ok"

    async def refresh(self) -> None:
        """Poll once. On failure the previous snapshot is kept and the error recorded."""
        before = self.status
        try:
            fetched = await self.source.fetch()
            snapshot = await asyncio.to_thread(
                build_snapshot,
                fetched,
                self.layout,
                int(time.time()),
                dict(self.config.gpu_models),
            )
            del fetched  # only the client keeps the raw answers it reuses
            self.snapshot, self.error = snapshot, None
            self.scripts.retain(snapshot.jobs_by_id)
        except Exception as err:
            self.error = str(err) if isinstance(err, SlurmrestdError) else _describe(err)
            log.warning("cluster %s: poll failed (%s): %s", self.config.id, self.status, self.error)
            return
        if before != "ok":
            snap = self.snapshot
            log.info(
                "cluster %s: ok (Slurm %s, API %s)",
                self.config.id,
                snap.slurm_version,
                snap.api_version,
            )

    async def run(self, delay: float = 0) -> None:
        await asyncio.sleep(delay)
        while True:
            started = time.monotonic()
            await self.refresh()
            elapsed = time.monotonic() - started
            await asyncio.sleep(max(1.0, self.config.poll_interval - elapsed, self.source.pause()))

    def summary(self) -> dict[str, Any]:
        """The ``/api/clusters`` entry."""
        snap = self.snapshot
        return {
            "id": self.config.id,
            "name": self.config.name,
            "description": self.config.description,
            "demo": self.config.demo is not None,
            "status": self.status,
            "error": self.error,
            "slurm_version": snap.slurm_version if snap else None,
            "api_version": snap.api_version if snap else None,
            "updated_at": snap.updated_at if snap else None,
            "poll_interval": self.config.poll_interval,
            "jobs_interval": self.jobs_interval,
            "accounting_interval": self.accounting_interval,
            "summary": snap.data.summary if snap else None,
        }


class Store:
    def __init__(self, config: Config) -> None:
        self.clusters = {c.id: ClusterState(c) for c in config.clusters}
        self._tasks: list[asyncio.Task[None]] = []

    async def start(self) -> None:
        # Demo clusters need no I/O: poll them before serving so the first request has data.
        await asyncio.gather(*(s.refresh() for s in self.clusters.values() if s.config.demo))
        for state in self.clusters.values():
            delay = state.config.poll_interval if state.config.demo else 0
            self._tasks.append(asyncio.create_task(state.run(delay), name=state.config.id))

    async def stop(self) -> None:
        for task in self._tasks:
            task.cancel()
        for task in self._tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._tasks.clear()
        await asyncio.gather(*(s.source.close() for s in self.clusters.values()))
