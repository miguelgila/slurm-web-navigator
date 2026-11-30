import json
import logging

import httpx
import jwt
import pytest
import respx

from swn import slurmrestd
from swn.config import SlurmrestdConfig
from swn.normalize import normalize_cluster, normalize_job
from swn.slurmrestd import SlurmrestdClient, SlurmrestdError, parse_json, slurm_version
from tests.conftest import ENDPOINTS, FIXTURE_NOW, FIXTURES, load_fixture

URL = "http://slurmrestd.test:6820"
SLURMDB = {"qos", "accounts", "associations"}
NOT_FOUND = {"errors": [{"description": "Unable find requested URL", "error_number": 1}]}


def mock_cluster(router: respx.Router, version: str = "v0.0.42", slurmdb: bool = True) -> None:
    router.get(f"/slurm/{version}/ping").respond(json=load_fixture("ping"))
    for name in ENDPOINTS:
        prefix = "slurmdb" if name in SLURMDB else "slurm"
        route = router.get(f"/{prefix}/{version}/{name}")
        if name in SLURMDB and not slurmdb:
            route.respond(
                500,
                json={"errors": [{"description": "Unable to connect to database", "error": "x"}]},
            )
        else:
            route.respond(json=load_fixture(name))
    router.get("/openapi/v3").respond(json=load_fixture("openapi"))
    # slurmrestd answers 404 for data parser versions it does not have.
    router.get(url__regex=r"/slurm/v0\.0\.\d+/ping").respond(404, json=NOT_FOUND)


@pytest.fixture
def router():
    with respx.mock(base_url=URL, assert_all_called=False) as router:
        yield router


def openapi_route(router: respx.Router) -> respx.Route:
    return next(r for r in router.routes if "openapi" in str(r.pattern))


async def test_fetch_with_discovery(router):
    mock_cluster(router)
    client = SlurmrestdClient(SlurmrestdConfig(url=URL, user="swn", token="secret"))
    fetched = await client.fetch()
    await client.close()
    assert fetched.api_version == "v0.0.42"
    assert fetched.slurm_version == "24.11.3"
    assert set(fetched.raw) == set(ENDPOINTS)
    assert not openapi_route(router).called  # /ping probes are enough
    request = router.calls.last.request
    assert request.headers["X-SLURM-USER-NAME"] == "swn"
    assert request.headers["X-SLURM-USER-TOKEN"] == "secret"
    data = normalize_cluster(fetched.raw, FIXTURE_NOW)
    assert len(data.nodes) == 8 and data.accounts[0]["name"] == "root"


async def test_discovery_prefers_newest_tested_version(router):
    for minor in range(40, 50):
        status = 200 if minor in (41, 42, 46) else 404
        router.get(f"/slurm/v0.0.{minor}/ping").respond(status, json=load_fixture("ping"))
    client = SlurmrestdClient(SlurmrestdConfig(url=URL))
    assert await client.discover_version({}) == "v0.0.42"


async def test_discovery_uses_openapi_for_untested_versions(router, caplog, monkeypatch):
    router.get(url__regex=r"/slurm/v0\.0\.\d+/ping").respond(404, json=NOT_FOUND)
    spec = {"paths": {"/slurm/v0.0.50/ping/": {}, "/slurm/v0.0.49/ping/": {}}}
    openapi = router.get("/openapi/v3").respond(json=spec)
    clock = [1000.0]
    monkeypatch.setattr(slurmrestd.time, "monotonic", lambda: clock[0])
    client = SlurmrestdClient(SlurmrestdConfig(url=URL))
    with caplog.at_level(logging.WARNING):
        assert await client.discover_version({}) == "v0.0.50"
        # The 2 MB document is read at most once per backoff period.
        with pytest.raises(SlurmrestdError, match="later"):
            await client.discover_version({})
        assert openapi.call_count == 1
        clock[0] += 61
        assert await client.discover_version({}) == "v0.0.50"
    assert openapi.call_count == 2
    assert caplog.text.count("untested slurmrestd API v0.0.50") == 1


async def test_auth_failure_does_not_download_openapi(router):
    router.get(url__regex=r"/slurm/v0\.0\.\d+/ping").respond(
        401, json={"errors": [{"description": "Authentication failure"}]}
    )
    openapi = router.get("/openapi/v3").respond(json={"paths": {}})
    client = SlurmrestdClient(SlurmrestdConfig(url=URL))
    with pytest.raises(SlurmrestdError, match=r"HTTP 401.*check the token and user"):
        await client.fetch()
    assert not openapi.called


async def test_discovery_fails_cleanly(router):
    router.get(url__regex=r".*").respond(404, text="nope")
    client = SlurmrestdClient(SlurmrestdConfig(url=URL))
    with pytest.raises(SlurmrestdError, match="HTTP 404"):
        await client.fetch()


async def test_fixed_version_skips_discovery(router):
    mock_cluster(router, version="v0.0.41")
    client = SlurmrestdClient(SlurmrestdConfig(url=URL, api_version="v0.0.41"))
    assert (await client.fetch()).api_version == "v0.0.41"
    assert not openapi_route(router).called
    assert not any("v0.0.44" in str(c.request.url) for c in router.calls)


async def test_slurmdb_unavailable_is_tolerated(router):
    mock_cluster(router, slurmdb=False)
    fetched = await SlurmrestdClient(SlurmrestdConfig(url=URL)).fetch()
    assert fetched.raw["qos"] is None and fetched.raw["accounts"] is None
    data = normalize_cluster(fetched.raw, FIXTURE_NOW)
    assert data.qos == [] and data.accounts == [] and len(data.jobs) == 7


def calls(router: respx.Router, name: str) -> int:
    return sum(c.request.url.path.endswith(f"/v0.0.42/{name}") for c in router.calls)


async def test_accounting_is_fetched_once_per_interval(router, monkeypatch):
    mock_cluster(router)
    clock = [1000.0]
    monkeypatch.setattr(slurmrestd.time, "monotonic", lambda: clock[0])
    client = SlurmrestdClient(SlurmrestdConfig(url=URL), accounting_interval=600)
    for _ in range(3):
        fetched = await client.fetch()
        assert fetched.raw["associations"]["associations"]
        clock[0] += 20
    assert calls(router, "jobs") == calls(router, "nodes") == 3
    assert all(calls(router, name) == 1 for name in SLURMDB)
    clock[0] = 1000.0 + 600
    await client.fetch()
    assert all(calls(router, name) == 2 for name in SLURMDB)


async def test_accounting_failure_keeps_previous_answer_and_retries(router, monkeypatch):
    mock_cluster(router)
    clock = [1000.0]
    monkeypatch.setattr(slurmrestd.time, "monotonic", lambda: clock[0])
    client = SlurmrestdClient(SlurmrestdConfig(url=URL), accounting_interval=600)
    first = await client.fetch()
    clock[0] += 600
    associations = router.get("/slurmdb/v0.0.42/associations")
    associations.respond(500, json={"errors": [{"description": "Unable to connect to database"}]})
    fetched = await client.fetch()
    assert associations.calls.last.response.status_code == 500
    assert fetched.raw["associations"] == first.raw["associations"]
    assert calls(router, "qos") == calls(router, "associations") == 2
    clock[0] += 20  # retried on the next poll, not after another interval
    associations.respond(json=load_fixture("associations"))
    await client.fetch()
    assert calls(router, "associations") == 3
    clock[0] += 20
    await client.fetch()
    assert calls(router, "associations") == 3


def fake_clocks(monkeypatch) -> list[float]:
    """One fake clock for both monotonic and wall time."""
    clock = [1000.0]
    monkeypatch.setattr(slurmrestd.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(slurmrestd.time, "time", lambda: clock[0])
    return clock


def slow(clock: list[float], seconds: float, name: str):
    """A side effect answering with the fixture after advancing the fake clock."""

    def respond(request: httpx.Request) -> httpx.Response:
        clock[0] += seconds
        return httpx.Response(200, json=load_fixture(name))

    return respond


async def test_job_list_is_reused_within_jobs_interval(router, monkeypatch):
    mock_cluster(router)
    clock = fake_clocks(monkeypatch)
    client = SlurmrestdClient(SlurmrestdConfig(url=URL), jobs_interval=60)
    first = await client.fetch()
    assert first.jobs_at is None  # fetched in this poll
    for t in (1020, 1040):
        clock[0] = t
        fetched = await client.fetch()
        assert fetched.jobs_at == 1000 and fetched.raw["jobs"] == first.raw["jobs"]
    clock[0] = 1060
    assert (await client.fetch()).jobs_at is None
    assert calls(router, "jobs") == 2 and calls(router, "nodes") == 4


async def test_slow_jobs_are_asked_for_less_often(router, monkeypatch, caplog):
    mock_cluster(router)
    clock = fake_clocks(monkeypatch)
    router.get("/slurm/v0.0.42/jobs").mock(side_effect=slow(clock, 20, "jobs"))
    client = SlurmrestdClient(SlurmrestdConfig(url=URL), jobs_interval=20)
    with caplog.at_level(logging.INFO, logger="swn.slurmrestd"):
        for t in range(1000, 1201, 20):
            clock[0] = t
            await client.fetch()
    # A 20 s answer is not asked for again until 4 x 20 s after it came.
    assert calls(router, "jobs") == 3  # at 1000, 1100 and 1200
    assert caplog.text.count("job list is refreshed at most every 100 s instead of every 20 s") == 1


async def test_fast_answers_change_nothing(router, monkeypatch):
    mock_cluster(router)
    clock = fake_clocks(monkeypatch)
    router.get("/slurm/v0.0.42/jobs").mock(side_effect=slow(clock, 0.3, "jobs"))
    client = SlurmrestdClient(SlurmrestdConfig(url=URL), jobs_interval=20)
    for t in range(1000, 1101, 20):
        clock[0] = t
        await client.fetch()
        assert client.pause() < 20  # shorter than the poll interval
    assert calls(router, "jobs") == 6


async def test_slow_nodes_delay_the_next_poll(router, monkeypatch):
    mock_cluster(router)
    clock = fake_clocks(monkeypatch)
    router.get("/slurm/v0.0.42/nodes").mock(side_effect=slow(clock, 10, "nodes"))
    client = SlurmrestdClient(SlurmrestdConfig(url=URL))
    await client.fetch()
    assert client.pause() == 40
    clock[0] += 15
    assert client.pause() == 25


async def test_version_is_cached_and_rediscovered_after_failures(router, monkeypatch):
    mock_cluster(router)
    clock = [1000.0]
    monkeypatch.setattr(slurmrestd.time, "monotonic", lambda: clock[0])
    client = SlurmrestdClient(SlurmrestdConfig(url=URL))
    await client.fetch()
    probes = router.routes[0]  # the v0.0.42 ping
    jobs = router.get("/slurm/v0.0.42/jobs").respond(
        511, json={"errors": [{"description": "Failure to query jobs"}]}
    )

    def ping_calls() -> int:
        return probes.call_count

    for _ in range(2):
        with pytest.raises(SlurmrestdError, match="jobs: HTTP 511: Failure to query jobs"):
            await client.fetch()
    assert client._version == "v0.0.42"
    before = ping_calls()
    with pytest.raises(SlurmrestdError):
        await client.fetch()  # third failure in a row: version dropped
    assert client._version is None
    with pytest.raises(SlurmrestdError):
        await client.fetch()  # rediscovers (probes /ping again), still failing
    assert ping_calls() > before + 1
    assert client._version == "v0.0.42"
    # Within the backoff period the version stays cached despite more failures.
    for _ in range(4):
        with pytest.raises(SlurmrestdError):
            await client.fetch()
    assert client._version == "v0.0.42"
    clock[0] += 61
    with pytest.raises(SlurmrestdError):
        await client.fetch()
    assert client._version is None
    jobs.respond(json=load_fixture("jobs"))
    assert (await client.fetch()).api_version == "v0.0.42"
    assert client._failures == 0


async def test_transport_error_names_the_path(router):
    router.get(url__regex=r".*").mock(side_effect=httpx.ReadTimeout(""))
    client = SlurmrestdClient(SlurmrestdConfig(url=URL, api_version="v0.0.42"))
    with pytest.raises(SlurmrestdError, match=r"GET /slurm/v0.0.42/\w+: ReadTimeout: no detail"):
        await client.fetch()


async def test_errors_never_contain_secrets(router):
    url = "http://swn:hunter2@slurmrestd.test:6820"
    with respx.mock(base_url=url, assert_all_called=False) as r:
        r.get(url__regex=r".*").respond(500, text="echo token=tok-123 password hunter2")
        client = SlurmrestdClient(SlurmrestdConfig(url=url, token="tok-123"))
        with pytest.raises(SlurmrestdError) as err:
            await client.fetch()
    assert "tok-123" not in str(err.value) and "hunter2" not in str(err.value)
    assert "***" in str(err.value)


async def test_token_file_is_reread(router, tmp_path):
    mock_cluster(router)
    token_file = tmp_path / "token"
    token_file.write_text("SLURM_JWT=first\n")
    client = SlurmrestdClient(SlurmrestdConfig(url=URL, token_file=str(token_file)))
    await client.fetch()
    assert router.calls.last.request.headers["X-SLURM-USER-TOKEN"] == "first"
    token_file.write_text("second")
    await client.fetch()
    assert router.calls.last.request.headers["X-SLURM-USER-TOKEN"] == "second"


async def test_token_env(router, monkeypatch):
    mock_cluster(router)
    client = SlurmrestdClient(SlurmrestdConfig(url=URL, token_env="TEST_SWN_TOKEN"))
    with pytest.raises(SlurmrestdError, match="TEST_SWN_TOKEN"):
        await client.fetch()
    monkeypatch.setenv("TEST_SWN_TOKEN", "from-env")
    await client.fetch()
    assert router.calls.last.request.headers["X-SLURM-USER-TOKEN"] == "from-env"


async def test_minted_jwt(router, tmp_path):
    mock_cluster(router)
    key = b"k" * 64
    key_file = tmp_path / "jwt.key"
    key_file.write_bytes(key)
    client = SlurmrestdClient(SlurmrestdConfig(url=URL, user="swn", jwt_key_file=str(key_file)))
    await client.fetch()
    token = router.calls.last.request.headers["X-SLURM-USER-TOKEN"]
    claims = jwt.decode(token, key, algorithms=["HS256"])
    assert claims["sun"] == "swn"
    assert 0 < claims["exp"] - claims["iat"] <= 600


async def test_missing_token_file(router, tmp_path):
    client = SlurmrestdClient(SlurmrestdConfig(url=URL, token_file=str(tmp_path / "nope")))
    with pytest.raises(SlurmrestdError, match="cannot read"):
        await client.fetch()


def test_slurm_version_from_parts():
    ping = {"meta": {"slurm": {"version": {"major": 23, "minor": 11, "micro": 4}}}}
    assert slurm_version(ping) == "23.11.4"
    assert slurm_version({}) is None


def test_compact_parser():
    body = {
        "jobs": [
            {
                "job_id": 1,
                "job_state": ["RUNNING"],
                "job_resources": {"nodes": {"allocation": [{"sockets": []}]}},
                "time_limit": {"set": True, "infinite": False, "number": 60},
                "array_task_id": {"set": False, "infinite": False, "number": 0},
                "end_time": {"set": True, "infinite": True, "number": 0},
                "unused_field": "x",
            }
        ],
        "last_update": {"set": True, "infinite": False, "number": 5},
    }
    parsed = parse_json(json.dumps(body).encode())
    assert parsed["last_update"] == 5
    assert parsed["jobs"] == [
        {
            "job_id": 1,
            "job_state": ["RUNNING"],
            "time_limit": 60,
            "array_task_id": None,
            "end_time": None,
        }
    ]


def test_compact_parser_keeps_normalisation_identical():
    content = (FIXTURES / "jobs.json").read_bytes()
    full = json.loads(content)["jobs"]
    compact = parse_json(content)["jobs"]
    for a, b in zip(full, compact, strict=True):
        assert normalize_job(a, FIXTURE_NOW) == normalize_job(b, FIXTURE_NOW)


@pytest.mark.parametrize("window", [1, 5, 64, 1 << 20])
def test_streaming_parser_matches_json_loads(monkeypatch, window):
    monkeypatch.setattr(slurmrestd, "WINDOW", window)
    paths = sorted(FIXTURES.glob("*.json"))
    paths += sorted((FIXTURES.parents[3] / "fixtures" / "slurmrestd").glob("*/[np]*.json"))
    docs = [p.read_bytes() for p in paths if window > 1 or p.stat().st_size < 200_000]
    docs += [
        b'{"a": 123, "b": [1, 22, 333], "c": "\xc3\xa9\xe2\x82\xac", "d": []}',
        b"[1, 2]",
        b"12",
        b" { } ",
        b'{"x": [ {"set": true, "infinite": false, "number": 7} ] }',
    ]
    for doc in docs:
        assert parse_json(doc) == json.loads(doc, object_hook=slurmrestd._compact)


@pytest.mark.parametrize(
    "doc", [b'{"a":1', b'{"a":1}x', b'{"a" 1}', b"", b'{"a":[1,}', b'{"a":"\xc3']
)
def test_streaming_parser_rejects_invalid(doc):
    with pytest.raises(ValueError):
        parse_json(doc)


async def test_invalid_json_body(router):
    router.get(url__regex=r".*").respond(200, content=b'{"jobs": [1, 2')
    client = SlurmrestdClient(SlurmrestdConfig(url=URL, api_version="v0.0.42"))
    with pytest.raises(SlurmrestdError, match="invalid JSON"):
        await client.fetch()


async def test_large_body_is_streamed_through_the_parser(router, monkeypatch):
    monkeypatch.setattr(slurmrestd, "STREAM_QUEUE_CHUNKS", 2)
    mock_cluster(router)
    jobs = load_fixture("jobs")
    jobs["jobs"] = jobs["jobs"] * 100
    body = json.dumps(jobs, indent=2).encode()

    async def chunks():
        for i in range(0, len(body), 4096):
            yield body[i : i + 4096]

    router.get("/slurm/v0.0.42/jobs").mock(return_value=httpx.Response(200, content=chunks()))
    fetched = await SlurmrestdClient(SlurmrestdConfig(url=URL)).fetch()
    assert len(fetched.raw["jobs"]["jobs"]) == 700
    assert "job_resources" not in fetched.raw["jobs"]["jobs"][0]
