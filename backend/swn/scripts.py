"""On-demand batch script lookups, cached per cluster to protect slurmdbd."""

import asyncio
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass

MAX_SCRIPT_BYTES = 1 << 20
MAX_ENTRIES = 500
MAX_CACHED_BYTES = 8 << 20
CONCURRENT_LOOKUPS = 4
LOOKUP_TIMEOUT_S = 10.0
# How long a lookup result is reused. Scripts never change, so found ones stay for as
# long as the job is in the snapshot (and the LRU limits allow).
TTL_S = {None: float("inf"), "not_stored": 60.0, "unavailable": 10.0}


@dataclass(frozen=True)
class Script:
    """A lookup result: the script, or why there is none."""

    script: str | None
    reason: str | None  # None | "disabled" | "not_stored" | "unavailable"
    looked_up_at: int


def truncate(script: str, limit: int = MAX_SCRIPT_BYTES) -> str:
    encoded = script.encode()
    if len(encoded) <= limit:
        return script
    head = encoded[:limit].decode(errors="ignore")
    return (
        f"{head}\n# [truncated: the script is {len(encoded)} bytes, "
        f"only the first {limit} are shown]\n"
    )


Lookup = Callable[[int], Awaitable[tuple[str | None, str | None]]]


class ScriptCache:
    """Bounded LRU of lookups, with coalescing and a cap on concurrent lookups."""

    def __init__(self, lookup: Lookup) -> None:
        self._lookup = lookup
        self._entries: OrderedDict[int, tuple[Script, float]] = OrderedDict()
        self._bytes = 0
        self._pending: dict[int, asyncio.Future[Script]] = {}
        self._slots = asyncio.Semaphore(CONCURRENT_LOOKUPS)

    async def get(self, job_id: int) -> Script:
        cached = self._entries.get(job_id)
        if cached and cached[1] > time.monotonic():
            self._entries.move_to_end(job_id)
            return cached[0]
        pending = self._pending.get(job_id)
        if pending is None:
            pending = asyncio.ensure_future(self._fetch(job_id))
            self._pending[job_id] = pending
            pending.add_done_callback(lambda _: self._pending.pop(job_id, None))
        # Shielded: a client that disconnects does not cancel the lookup for the others.
        return await asyncio.shield(pending)

    async def _fetch(self, job_id: int) -> Script:
        async with self._slots:
            try:
                script, reason = await asyncio.wait_for(self._lookup(job_id), LOOKUP_TIMEOUT_S)
            except TimeoutError:
                script, reason = None, "unavailable"
        if script is not None:
            script = truncate(script)
        result = Script(script, reason, int(time.time()))
        self._store(job_id, result)
        return result

    def _store(self, job_id: int, result: Script) -> None:
        self._discard(job_id)
        self._entries[job_id] = (result, time.monotonic() + TTL_S[result.reason])
        self._bytes += len(result.script or "")
        while len(self._entries) > MAX_ENTRIES or self._bytes > MAX_CACHED_BYTES:
            self._discard(next(iter(self._entries)))

    def _discard(self, job_id: int) -> None:
        entry = self._entries.pop(job_id, None)
        if entry:
            self._bytes -= len(entry[0].script or "")

    def retain(self, job_ids: Iterable[int]) -> None:
        """Forget jobs that left the snapshot."""
        keep = set(job_ids)
        for job_id in [j for j in self._entries if j not in keep]:
            self._discard(job_id)
