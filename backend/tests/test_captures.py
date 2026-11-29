"""Normalise real slurmrestd captures from ``fixtures/slurmrestd/<slurm-version>/``.

The captures live at the repository root and are produced from a real Slurm test
environment. When there are none, the test is skipped.
"""

import json
import time
from pathlib import Path

import pytest

from swn.normalize import STATE_KEYS, normalize_cluster, timestamp
from swn.slurmrestd import slurm_version
from swn.store import make_payload
from swn.topology import infer_layout, parse_topology_conf, resolve

CAPTURES = Path(__file__).resolve().parents[2] / "fixtures" / "slurmrestd"
ENDPOINTS = ("nodes", "jobs", "partitions", "reservations", "qos", "accounts", "associations")
CAPTURE_DIRS = sorted(p for p in CAPTURES.glob("*") if (p / "nodes.json").is_file())


def _load(directory: Path, name: str):
    path = directory / f"{name}.json"
    return json.loads(path.read_text()) if path.is_file() else None


@pytest.mark.skipif(not CAPTURE_DIRS, reason=f"no captures under {CAPTURES}")
@pytest.mark.parametrize("directory", CAPTURE_DIRS, ids=lambda p: p.name)
def test_capture_normalises(directory):
    raw = {name: _load(directory, name) for name in ENDPOINTS}
    ping = _load(directory, "ping")
    now = timestamp(raw["nodes"].get("last_update")) or int(time.time())
    data = normalize_cluster(raw, now)

    assert data.nodes, "capture has no nodes"
    for node in data.nodes:
        assert node["name"] and node["state"] in STATE_KEYS
        assert node["cpus"]["total"] is not None
        assert node["memory_mb"]["total"] is not None
        for gpu in node["gpus"]:
            assert gpu["total"] >= 0 and (gpu["alloc"] is None or gpu["alloc"] <= gpu["total"])
    for job in data.jobs:
        assert isinstance(job["id"], int) and job["state"].isupper()
        assert job["progress"] is None or job["state"] == "RUNNING"
    if raw["associations"]:
        assert data.accounts and data.accounts[0]["name"] == "root"
        # Top-level nodes (root, plus "(unknown)" if any) add up to the summary.
        jobs = data.summary["jobs"]
        assert sum(a["live"]["running_jobs"] for a in data.accounts) == jobs["running"]
        assert sum(a["live"]["pending_jobs"] for a in data.accounts) == jobs["pending"]
    for qos in data.qos:
        assert qos["max_wall_s"] == qos["limits"].get("max_wall_clock_per_job_s")
    if ping:
        assert slurm_version(ping)
    # Everything must serialise and the topology must place every node exactly once.
    make_payload(data.__dict__)
    names = [n["name"] for n in data.nodes]
    topo = resolve(infer_layout([]), names)
    placed = [n for prefix in topo["tree"] for g in prefix["children"] for n in g["nodes"]]
    assert sorted(placed) == sorted(names)
    conf = directory / "topology.conf"
    if conf.is_file():
        assert resolve(parse_topology_conf(conf.read_text()), names)["tree"]
