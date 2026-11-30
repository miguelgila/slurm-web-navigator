import asyncio
import copy
import logging

import pytest
import respx

from swn import scripts
from swn.config import SlurmrestdConfig
from swn.scripts import ScriptCache, truncate
from swn.slurmrestd import SlurmrestdClient
from tests.conftest import load_fixture

URL = "http://slurmrestd.test:6820"
SCRIPT_URL = r"/slurmdb/v0\.0\.42/jobs\?show_batch_script=true&step=(\d+)$"


@pytest.fixture
def client():
    return SlurmrestdClient(SlurmrestdConfig(url=URL, api_version="v0.0.42", token="tok-1"))


def slurmdb_jobs(*records):
    body = load_fixture("slurmdb-job")
    template = body["jobs"][0]
    body["jobs"] = [{**copy.deepcopy(template), **record} for record in records]
    return body


# The slurmrestd lookup


async def test_script_found(client):
    with respx.mock(base_url=URL) as router:
        route = router.get(url__regex=SCRIPT_URL).respond(json=load_fixture("slurmdb-job"))
        script, reason = await client.job_script(4)
    assert reason is None
    assert script.startswith("#!/bin/bash\n#SBATCH --job-name=post-proc\n")
    request = route.calls.last.request
    assert request.url.params["step"] == "4"
    assert request.url.params["show_batch_script"] == "true"
    assert request.headers["X-SLURM-USER-TOKEN"] == "tok-1"


@pytest.mark.parametrize(
    "records",
    [
        [{"job_id": 4, "script": ""}],  # not stored (flag off, or job predates it)
        [],  # job left out: not visible to this user
        [{"job_id": 5, "script": "#!/bin/sh\n"}],  # some other job only
    ],
)
async def test_script_not_stored(client, records):
    with respx.mock(base_url=URL) as router:
        router.get(url__regex=SCRIPT_URL).respond(json=slurmdb_jobs(*records))
        assert await client.job_script(4) == (None, "not_stored")


async def test_array_task_picks_its_own_record(client):
    records = [
        {"job_id": 59, "script": "#!/bin/sh\n# task 2\n"},
        {"job_id": 60, "script": "#!/bin/sh\n# task 0\n"},
        {"job_id": 61, "script": "#!/bin/sh\n# task 1\n"},
    ]
    with respx.mock(base_url=URL) as router:
        router.get(url__regex=SCRIPT_URL).respond(json=slurmdb_jobs(*records))
        assert await client.job_script(61) == ("#!/bin/sh\n# task 1\n", None)


async def test_script_unavailable(client, caplog):
    with respx.mock(base_url=URL) as router, caplog.at_level(logging.WARNING):
        router.get(url__regex=SCRIPT_URL).respond(
            500, json={"errors": [{"description": "Unable to connect to database"}]}
        )
        assert await client.job_script(4) == (None, "unavailable")
    assert "job script lookup failed" in caplog.text
    assert "Unable to connect to database" in caplog.text
    assert "tok-1" not in caplog.text


async def test_script_before_discovery():
    client = SlurmrestdClient(SlurmrestdConfig(url=URL))
    assert await client.job_script(4) == (None, "unavailable")


# The cache


class Lookups:
    def __init__(self, answer=("#!/bin/sh\necho hi\n", None), delay=0.0):
        self.answer, self.delay = answer, delay
        self.calls: list[int] = []
        self.running = self.peak = 0

    async def __call__(self, job_id):
        self.calls.append(job_id)
        self.running += 1
        self.peak = max(self.peak, self.running)
        await asyncio.sleep(self.delay)
        self.running -= 1
        return self.answer


async def test_cache_keeps_found_scripts():
    lookups = Lookups()
    cache = ScriptCache(lookups)
    first = await cache.get(1)
    second = await cache.get(1)
    assert first is second and first.script == "#!/bin/sh\necho hi\n"
    assert lookups.calls == [1]
    cache.retain([2])  # job 1 left the snapshot
    await cache.get(1)
    assert lookups.calls == [1, 1]


@pytest.mark.parametrize(("reason", "ttl"), [("not_stored", 60), ("unavailable", 10)])
async def test_cache_expires_negative_results(monkeypatch, reason, ttl):
    clock = [100.0]
    monkeypatch.setattr(scripts.time, "monotonic", lambda: clock[0])
    lookups = Lookups(answer=(None, reason))
    cache = ScriptCache(lookups)
    assert (await cache.get(1)).reason == reason
    clock[0] += ttl - 1
    await cache.get(1)
    assert len(lookups.calls) == 1
    clock[0] += 2
    await cache.get(1)
    assert len(lookups.calls) == 2


async def test_concurrent_lookups_are_coalesced_and_capped():
    lookups = Lookups(delay=0.05)
    cache = ScriptCache(lookups)
    results = await asyncio.gather(*(cache.get(1) for _ in range(10)))
    assert lookups.calls == [1] and len({id(r) for r in results}) == 1
    await asyncio.gather(*(cache.get(job) for job in range(100, 120)))
    assert lookups.peak == scripts.CONCURRENT_LOOKUPS


async def test_cancelled_caller_does_not_cancel_lookup():
    lookups = Lookups(delay=0.05)
    cache = ScriptCache(lookups)
    waiter = asyncio.ensure_future(cache.get(1))
    await asyncio.sleep(0.01)
    waiter.cancel()
    assert (await cache.get(1)).script is not None
    assert lookups.calls == [1]


async def test_lookup_timeout(monkeypatch):
    monkeypatch.setattr(scripts, "LOOKUP_TIMEOUT_S", 0.01)
    cache = ScriptCache(Lookups(delay=1))
    result = await cache.get(1)
    assert (result.script, result.reason) == (None, "unavailable")


async def test_cache_bounds(monkeypatch):
    monkeypatch.setattr(scripts, "MAX_ENTRIES", 3)
    monkeypatch.setattr(scripts, "MAX_CACHED_BYTES", 100)
    lookups = Lookups(answer=("x" * 40, None))
    cache = ScriptCache(lookups)
    for job in (1, 2, 3):
        await cache.get(job)
    assert list(cache._entries) == [2, 3]  # 3 x 40 bytes > 100: oldest dropped
    lookups.answer = (None, "not_stored")
    for job in (4, 5):
        await cache.get(job)
    assert list(cache._entries) == [3, 4, 5]


async def test_scripts_are_truncated():
    cache = ScriptCache(Lookups(answer=("é" * scripts.MAX_SCRIPT_BYTES, None)))
    script = (await cache.get(1)).script
    assert len(script.encode()) < scripts.MAX_SCRIPT_BYTES + 200
    assert script.endswith(
        f"# [truncated: the script is {2 * scripts.MAX_SCRIPT_BYTES} bytes, "
        f"only the first {scripts.MAX_SCRIPT_BYTES} are shown]\n"
    )
    assert truncate("short") == "short"
