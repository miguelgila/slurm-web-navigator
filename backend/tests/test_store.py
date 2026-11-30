import logging

from swn.config import ClusterConfig, DemoConfig, SlurmrestdConfig
from swn.slurmrestd import Fetched, SlurmrestdClient
from swn.store import ClusterState, make_payload
from tests.conftest import ENDPOINTS, load_fixture


class FakeSource:
    def __init__(self) -> None:
        self.fail: Exception | None = None

    async def fetch(self) -> Fetched:
        if self.fail:
            raise self.fail
        raw = {name: load_fixture(name) for name in ENDPOINTS}
        return Fetched(api_version="v0.0.42", slurm_version="24.11.3", raw=raw)

    async def close(self) -> None:
        pass


def make_state() -> tuple[ClusterState, FakeSource]:
    state = ClusterState(ClusterConfig(id="t", name="T", poll_interval=20, demo=DemoConfig(10)))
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


def test_slurmrestd_client_gets_the_accounting_interval():
    config = ClusterConfig(
        id="t",
        name="T",
        poll_interval=20,
        accounting_interval=300,
        slurmrestd=SlurmrestdConfig(url="http://slurmrestd.test:6820"),
    )
    source = ClusterState(config).source
    assert isinstance(source, SlurmrestdClient) and source.accounting_interval == 300
