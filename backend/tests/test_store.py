import asyncio
import json
import logging
from typing import Any

import pytest

from swn import store
from swn.config import ClusterConfig, DemoConfig, SlurmrestdConfig
from swn.slurmrestd import Fetched, SlurmrestdClient
from swn.store import ClusterState, build_snapshot, make_payload
from tests.conftest import ENDPOINTS, FIXTURE_NOW, load_fixture


class FakeSource:
    def __init__(self) -> None:
        self.fail: Exception | None = None
        self.wait = 0.0

    async def fetch(self) -> Fetched:
        if self.fail:
            raise self.fail
        raw = {name: load_fixture(name) for name in ENDPOINTS}
        return Fetched(api_version="v0.0.42", slurm_version="24.11.3", raw=raw)

    def pause(self) -> float:
        return self.wait

    async def close(self) -> None:
        pass


def make_state(**config: Any) -> tuple[ClusterState, FakeSource]:
    state = ClusterState(
        ClusterConfig(id="t", name="T", poll_interval=20, demo=DemoConfig(10), **config)
    )
    source = FakeSource()
    state.source = source
    return state, source


def test_make_payload_is_stable():
    a, b = make_payload({"x": [1, "é"]}), make_payload({"x": [1, "é"]})
    assert a.etag == b.etag and a.etag.startswith('"')
    assert a.body == '{"x":[1,"é"]}'.encode()
    assert make_payload({"x": 2}).etag != a.etag


async def test_status_transitions():
    state, source = make_state()
    assert state.status == "down" and state.summary()["summary"] is None

    source.fail = ConnectionError("refused")
    await state.refresh()
    assert state.status == "down"
    assert state.error == "ConnectionError: refused"

    source.fail = None
    await state.refresh()
    assert state.status == "ok" and state.error is None
    snapshot = state.snapshot
    assert set(snapshot.payloads) == {
        "nodes", "jobs", "partitions", "reservations", "qos", "accounts", "topology"
    }  # fmt: skip
    assert snapshot.nodes_by_name["gpu001"]["state"] == "mixed"

    source.fail = TimeoutError()
    await state.refresh()
    assert state.status == "stale"
    assert state.error == "TimeoutError"
    assert state.snapshot is snapshot
    summary = state.summary()
    assert summary["status"] == "stale" and summary["summary"]["nodes"]["total"] == 8
    assert summary["slurm_version"] == "24.11.3" and summary["api_version"] == "v0.0.42"


async def test_logs_failures_and_transitions_only(caplog):
    state, source = make_state()
    with caplog.at_level(logging.INFO, logger="swn.store"):
        await state.refresh()
        await state.refresh()
        source.fail = TimeoutError()
        await state.refresh()
        source.fail = None
        await state.refresh()
    messages = [r.getMessage() for r in caplog.records]
    assert messages == [
        "cluster t: ok (Slurm 24.11.3, API v0.0.42)",
        "cluster t: poll failed (stale): TimeoutError",
        "cluster t: ok (Slurm 24.11.3, API v0.0.42)",
    ]


def slurmrestd_state(**intervals: float | None) -> ClusterState:
    url = "http://slurmrestd.test:6820"
    config = ClusterConfig(id="t", name="T", slurmrestd=SlurmrestdConfig(url=url), **intervals)
    return ClusterState(config)


@pytest.mark.parametrize(
    ("intervals", "jobs", "accounting"),
    [
        ({"poll_interval": 20}, 20, 600),
        ({"poll_interval": 20, "jobs_interval": 90, "accounting_interval": 300}, 90, 300),
        ({"poll_interval": 30, "jobs_interval": 5, "accounting_interval": 10}, 30, 30),
    ],
)
def test_effective_intervals(intervals, jobs, accounting):
    state = slurmrestd_state(**intervals)
    summary = state.summary()
    assert summary["jobs_interval"] == jobs and summary["accounting_interval"] == accounting
    source = state.source
    assert isinstance(source, SlurmrestdClient)
    assert source._jobs.interval == jobs and source._accounting.interval == accounting


def test_demo_fetches_everything_every_poll():
    config = ClusterConfig(
        id="t", name="T", poll_interval=20, jobs_interval=60, demo=DemoConfig(10)
    )
    summary = ClusterState(config).summary()
    assert summary["jobs_interval"] == summary["accounting_interval"] == 20


def test_reused_job_list_keeps_its_fetch_time(raw):
    fresh = build_snapshot(Fetched("v0.0.42", None, raw), None, FIXTURE_NOW)
    reused = build_snapshot(
        Fetched("v0.0.42", None, raw, jobs_at=FIXTURE_NOW), None, FIXTURE_NOW + 90
    )
    assert fresh.jobs_updated_at == fresh.updated_at == FIXTURE_NOW
    assert reused.updated_at == FIXTURE_NOW + 90 and reused.jobs_updated_at == FIXTURE_NOW
    body = json.loads(reused.payloads["jobs"].body)
    assert body["updated_at"] == FIXTURE_NOW and body["computed_at"] == FIXTURE_NOW + 90
    assert json.loads(reused.payloads["nodes"].body)["updated_at"] == FIXTURE_NOW + 90
    # Elapsed times move on with the poll even though the list is older.
    running = next(j for j in reused.data.jobs if j["state"] == "RUNNING")
    before = next(j for j in fresh.data.jobs if j["id"] == running["id"])
    assert running["elapsed_s"] == before["elapsed_s"] + 90


async def test_run_waits_for_the_source(monkeypatch):
    state, source = make_state()
    source.wait = 75.0
    delays = []

    async def sleep(delay: float) -> None:
        delays.append(delay)
        if len(delays) == 2:
            raise asyncio.CancelledError

    monkeypatch.setattr(store.asyncio, "sleep", sleep)
    with pytest.raises(asyncio.CancelledError):
        await state.run()
    assert delays == [0, 75.0]


async def test_gpu_models_reach_the_snapshot():
    state, _ = make_state(gpu_models=(("gpu", "gh200"),))
    await state.refresh()
    gpus = state.snapshot.nodes_by_name["gpu002"]["gpus"]
    assert gpus == [{"model": "gh200", "total": 4, "alloc": 4}]
    assert "gpu" not in state.summary()["summary"]["gpus"]["by_model"]
