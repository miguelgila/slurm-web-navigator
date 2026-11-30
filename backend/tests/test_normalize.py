import pytest

from swn.normalize import (
    STATE_KEYS,
    account_tree,
    flatten_limits,
    gres_gpus,
    memory_mb,
    node_state,
    normalize_cluster,
    normalize_job,
    normalize_partition,
    number,
    parse_tres,
    state_tokens,
    tres_gpus,
)
from tests.conftest import FIXTURE_NOW


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (5, 5),
        (2.5, 2.5),
        ({"set": True, "infinite": False, "number": 7}, 7),
        ({"set": False, "infinite": False, "number": 7}, None),
        ({"set": False, "infinite": True, "number": 0}, None),
        ({"number": 3}, 3),
        (None, None),
        ("12", None),
        (True, None),
    ],
)
def test_number(value, expected):
    assert number(value) == expected


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("gpu:gh200:4", {"gh200": 4}),
        ("gpu:a100:8(S:0-1)", {"a100": 8}),
        ("gpu:gh200:2(IDX:0-1)", {"gh200": 2}),
        ("gpu:gh200:0(IDX:N/A)", {"gh200": 0}),
        ("gpu:4", {"gpu": 4}),
        ("gpu:0", {"gpu": 0}),
        ("gpu", {"gpu": 1}),
        ("gpu:h100:2,gpu:h200:4", {"h100": 2, "h200": 4}),
        ("gpu:h100:2(IDX:0-1),gpu:h200:4(IDX:2-5)", {"h100": 2, "h200": 4}),
        ("gpu:4(S:0-1),shard:16(S:0-1)", {"gpu": 4}),
        ("gpu:1(IDX:0),shard:0(0/4,0/4,0/4,0/4)", {"gpu": 1}),
        ("gpu:a100:no_consume:2", {"a100": 2}),
        ("craynetwork:4,mps:100", {}),
        ("gpu:a100:2(IDX:0,3)", {"a100": 2}),
        ("gres/gpu:4", {"gpu": 4}),
        ("gres/gpu=2", {"gpu": 2}),
        ("gres/gpu:h100:1", {"h100": 1}),
        (["gpu:h100:1(IDX:0)", "gpu:h100:1(IDX:0)"], {"h100": 2}),
        ("", {}),
        (None, {}),
        ("N/A", {}),
    ],
)
def test_gres_gpus(value, expected):
    assert gres_gpus(value) == expected


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("cpu=288,mem=800000M,gres/gpu=4,gres/gpu:gh200=4", {"gh200": 4}),
        ("cpu=64,mem=1G,gres/gpu=2", {"gpu": 2}),
        ("cpu=64,mem=1G", {}),
        ("cpu=1,gres/gpu=1,gres/gpu:h100=1,gres/gpu:h200=0", {"h100": 1, "h200": 0}),
        ("", {}),
    ],
)
def test_tres_gpus(value, expected):
    assert tres_gpus(parse_tres(value)) == expected


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("800000M", 800000),
        ("512G", 524288),
        ("1.50G", 1536),
        ("2T", 2097152),
        ("1024K", 1),
        ("4096", 4096),
        (4096, 4096),
        ("", None),
        (None, None),
    ],
)
def test_memory_mb(value, expected):
    assert memory_mb(value) == expected


def test_state_tokens():
    assert state_tokens(["MIXED", "drain"]) == ["MIXED", "DRAIN"]
    assert state_tokens("idle+drain") == ["IDLE", "DRAIN"]
    assert state_tokens(None) == []


@pytest.mark.parametrize(
    ("tokens", "busy", "state", "flags"),
    [
        (["IDLE"], False, "idle", []),
        (["MIXED"], True, "mixed", []),
        (["ALLOCATED"], True, "allocated", []),
        (["DOWN", "NOT_RESPONDING"], False, "down", ["NOT_RESPONDING"]),
        (["IDLE", "NOT_RESPONDING"], False, "down", ["NOT_RESPONDING"]),
        (["MIXED", "NOT_RESPONDING"], True, "down", ["NOT_RESPONDING"]),
        (["ALLOCATED", "NOT_RESPONDING"], True, "down", ["NOT_RESPONDING"]),
        (["IDLE", "DRAIN", "NOT_RESPONDING"], False, "down", ["DRAIN", "NOT_RESPONDING"]),
        (["DOWN", "DRAIN"], False, "down", ["DRAIN"]),
        (["IDLE", "DRAIN"], False, "drained", ["DRAIN"]),
        (["IDLE", "DRAIN"], True, "draining", ["DRAIN"]),
        (["MIXED", "DRAIN"], False, "draining", ["DRAIN"]),
        (["IDLE", "DRAIN", "COMPLETING"], False, "draining", ["DRAIN", "COMPLETING"]),
        (["IDLE", "MAINTENANCE", "RESERVED"], False, "maint", ["MAINTENANCE", "RESERVED"]),
        (["ALLOCATED", "MAINTENANCE"], True, "maint", ["MAINTENANCE"]),
        (["IDLE", "DRAIN", "MAINTENANCE"], False, "drained", ["DRAIN", "MAINTENANCE"]),
        (["IDLE", "RESERVED"], False, "reserved", ["RESERVED"]),
        (["MIXED", "RESERVED"], True, "mixed", ["RESERVED"]),
        (["IDLE", "PLANNED"], False, "planned", ["PLANNED"]),
        (["MIXED", "PLANNED"], True, "mixed", ["PLANNED"]),
        (["IDLE", "RESERVED", "PLANNED"], False, "reserved", ["RESERVED", "PLANNED"]),
        (["IDLE", "COMPLETING"], False, "idle", ["COMPLETING"]),
        (["FUTURE"], False, "unknown", []),
        (["UNKNOWN", "NOT_RESPONDING"], False, "unknown", ["NOT_RESPONDING"]),
        (["FUTURE", "NOT_RESPONDING"], False, "unknown", ["NOT_RESPONDING"]),
        ([], False, "unknown", []),
        (["MIX", "DRAINING"], False, "draining", ["DRAINING"]),
    ],
)
def test_node_state(tokens, busy, state, flags):
    assert node_state(tokens, busy) == (state, flags)


def test_nodes_from_fixture(raw):
    data = normalize_cluster(raw, FIXTURE_NOW)
    nodes = {n["name"]: n for n in data.nodes}
    assert {name: n["state"] for name, n in nodes.items()} == {
        "nid001000": "idle",
        "nid001001": "mixed",
        "nid001002": "drained",
        "nid001003": "down",
        "gpu001": "mixed",
        "gpu002": "draining",
        "gpu003": "maint",
        "gpu004": "planned",
    }
    mixed = nodes["nid001001"]
    assert mixed["cpus"] == {"total": 128, "alloc": 64}
    assert mixed["memory_mb"] == {"total": 256000, "alloc": 128000, "free": 124000}
    assert mixed["cpu_load"] == 64.1
    assert mixed["jobs"] == [1001]
    assert mixed["gpus"] == []
    assert nodes["nid001002"]["reason"] == "bad DIMM"
    assert nodes["nid001003"]["flags"] == ["NOT_RESPONDING"]
    assert nodes["gpu001"]["gpus"] == [{"model": "gh200", "total": 4, "alloc": 2}]
    assert nodes["gpu002"]["gpus"] == [{"model": "gpu", "total": 4, "alloc": 4}]
    assert nodes["gpu002"]["jobs"] == [1003]
    assert nodes["gpu003"]["gpus"] == [{"model": "gh200", "total": 4, "alloc": 0}]
    # No gres string, GPUs only visible through TRES.
    assert nodes["gpu004"]["gpus"] == [{"model": "a100", "total": 8, "alloc": 0}]
    extra = data.node_extra["gpu001"]
    assert extra["gres_used"] == "gpu:gh200:2(IDX:0-1)"
    assert extra["boot_time"] == FIXTURE_NOW - 86400
    assert extra["slurmd_version"] == "24.11.3"


def test_node_gpu_alloc_unknown_without_used_source():
    raw = {"name": "g1", "state": ["MIXED"], "gres": "gpu:a100:4", "tres": "cpu=8"}
    data = normalize_cluster({"nodes": {"nodes": [raw]}}, FIXTURE_NOW)
    assert data.nodes[0]["gpus"] == [{"model": "a100", "total": 4, "alloc": None}]


def test_node_typed_total_with_untyped_usage():
    raw = {"name": "g1", "state": ["MIXED"], "gres": "gpu:a100:4", "gres_used": "gpu:2"}
    data = normalize_cluster({"nodes": {"nodes": [raw]}}, FIXTURE_NOW)
    assert data.nodes[0]["gpus"] == [{"model": "a100", "total": 4, "alloc": 2}]


def _gpu_node(**fields):
    return {"name": "g1", "state": ["MIXED"], "features": ["gpu", "gh"], **fields}


@pytest.mark.parametrize(
    ("fields", "gpus"),
    [
        # Untyped GRES, usage from gres_used.
        (
            {"gres": "gpu:4(S:0-1)", "gres_used": "gpu:4(IDX:0-3)"},
            [{"model": "gh200", "total": 4, "alloc": 4}],
        ),
        # Untyped TRES only, usage from tres_used.
        (
            {"tres": "cpu=288,gres/gpu=4", "tres_used": "cpu=10,gres/gpu=1"},
            [{"model": "gh200", "total": 4, "alloc": 1}],
        ),
        # Nothing in use: alloc 0 under the mapped model, not a separate "gpu" entry.
        (
            {"gres": "gpu:4", "gres_used": "gpu:0(IDX:N/A)"},
            [{"model": "gh200", "total": 4, "alloc": 0}],
        ),
        # Typed GPUs keep Slurm's type.
        (
            {"gres": "gpu:a100:4", "gres_used": "gpu:a100:1(IDX:0)"},
            [{"model": "a100", "total": 4, "alloc": 1}],
        ),
        # Typed and mapped untyped GPUs of the same model are merged.
        (
            {"gres": "gpu:gh200:2,gpu:2", "gres_used": "gpu:gh200:1(IDX:0),gpu:1(IDX:2)"},
            [{"model": "gh200", "total": 4, "alloc": 2}],
        ),
        # Untyped next to another typed model.
        (
            {"gres": "gpu:a100:2,gpu:2", "gres_used": "gpu:a100:1(IDX:0),gpu:2(IDX:2-3)"},
            [{"model": "a100", "total": 2, "alloc": 1}, {"model": "gh200", "total": 2, "alloc": 2}],
        ),
        # No matching feature: stays "gpu".
        (
            {"features": ["cpu"], "gres": "gpu:4", "gres_used": "gpu:2(IDX:0-1)"},
            [{"model": "gpu", "total": 4, "alloc": 2}],
        ),
        # Whole feature names only, case-sensitive.
        (
            {"features": ["GH", "ghx"], "gres": "gpu:4", "gres_used": "gpu:2(IDX:0-1)"},
            [{"model": "gpu", "total": 4, "alloc": 2}],
        ),
        # active_features count too, also as a comma separated string.
        (
            {"features": "", "active_features": "x,gh", "gres": "gpu:4", "gres_used": "gpu:0"},
            [{"model": "gh200", "total": 4, "alloc": 0}],
        ),
    ],
)
def test_untyped_gpu_models_from_features(fields, gpus):
    raw = _gpu_node(**fields)
    data = normalize_cluster({"nodes": {"nodes": [raw]}}, FIXTURE_NOW, {"gh": "gh200"})
    assert data.nodes[0]["gpus"] == gpus


def test_first_configured_gpu_model_wins():
    nodes = {"nodes": {"nodes": [_gpu_node(features=["a", "b"], gres="gpu:4")]}}
    data = normalize_cluster(nodes, FIXTURE_NOW, {"b": "model-b", "a": "model-a"})
    assert data.nodes[0]["gpus"][0]["model"] == "model-b"
    data = normalize_cluster(nodes, FIXTURE_NOW, {"a": "model-a", "b": "model-b"})
    assert data.nodes[0]["gpus"][0]["model"] == "model-a"


def test_gpu_models_in_summary_and_partitions(raw):
    # gpu002 reports untyped GPUs; give it the feature the mapping looks for.
    node = next(n for n in raw["nodes"]["nodes"] if n["name"] == "gpu002")
    node["features"] = node["active_features"] = ["gpu", "gh"]
    plain = normalize_cluster(raw, FIXTURE_NOW)
    data = normalize_cluster(raw, FIXTURE_NOW, {"gh": "gh200"})
    assert data.summary["gpus"]["by_model"] == {
        "gh200": {"total": 12, "alloc": 6},
        "a100": {"total": 8, "alloc": 0},
    }
    assert data.summary["gpus"]["total"] == plain.summary["gpus"]["total"] == 20
    assert data.summary["gpus"]["alloc"] == plain.summary["gpus"]["alloc"] == 6
    assert [p["usage"] for p in data.partitions] == [p["usage"] for p in plain.partitions]


def test_jobs_from_fixture(raw):
    data = normalize_cluster(raw, FIXTURE_NOW)
    jobs = {j["id"]: j for j in data.jobs}
    running = jobs[1001]
    assert running["state"] == "RUNNING"
    assert running["state_reason"] is None
    assert running["elapsed_s"] == 3600
    assert running["time_limit_s"] == 7200
    assert running["progress"] == 0.5
    assert running["memory_mb"] == 128000
    assert running["gpus"] == 0
    assert running["array_job_id"] is None and running["array_task_id"] is None
    assert jobs[1002]["gpus"] == 2  # from gres_detail, TRES has no gres/gpu
    assert jobs[1003]["gpus"] == 4
    assert (jobs[1003]["array_job_id"], jobs[1003]["array_task_id"]) == (1000, 3)
    pending = jobs[1004]
    assert pending["state_reason"] == "Priority"
    assert pending["time_limit_s"] is None
    assert pending["progress"] is None and pending["elapsed_s"] is None
    assert pending["start_time"] is None and pending["nodes"] is None
    assert pending["memory_mb"] == 512000
    assert jobs[1005]["gpus"] == 8  # tres_per_job
    assert jobs[1005]["array_job_id"] == 1005 and jobs[1005]["array_task_id"] is None
    assert jobs[1006]["elapsed_s"] == 1000 and jobs[1006]["progress"] is None
    detail = data.job_extra[1007]
    assert detail["exit_code"] == 2
    assert detail["stdout"] == "/home/carol/work/slurm-1007.out"
    assert detail["stderr"] is None
    assert detail["node_list"] == ["nid001000"]
    assert data.job_extra[1001]["exit_code"] is None  # still running


@pytest.mark.parametrize(
    ("fields", "gpus"),
    [
        ({"tres_per_node": "gres/gpu:2", "node_count": 3}, 6),
        ({"tres_per_task": "gres/gpu=1", "tasks": {"set": True, "number": 4}}, 4),
        ({"tres_per_task": "gres/gpu=1"}, None),
        ({"tres_req_str": "cpu=4,gres/gpu=3"}, 3),
        ({"tres_per_socket": "gres/gpu:1"}, None),
        ({}, 0),
    ],
)
def test_pending_job_gpus(fields, gpus):
    item, _ = normalize_job({"job_id": 1, "job_state": "PENDING", **fields}, FIXTURE_NOW)
    assert item["gpus"] == gpus


def test_job_output_patterns():
    raw = {
        "job_id": 42,
        "job_state": ["RUNNING"],
        "user_name": "alice",
        "name": "train",
        "array_job_id": {"set": True, "number": 40},
        "array_task_id": {"set": True, "number": 2},
        "standard_output": "/scratch/%u/%x-%A_%a.out",
        "standard_error": "err-%j-100%%.log",
        "current_working_directory": "/home/alice",
    }
    _, extra = normalize_job(raw, FIXTURE_NOW)
    assert extra["stdout"] == "/scratch/alice/train-40_2.out"
    assert extra["stderr"] == "/home/alice/err-42-100%.log"


def test_partitions_from_fixture(raw):
    data = normalize_cluster(raw, FIXTURE_NOW)
    parts = {p["name"]: p for p in data.partitions}
    normal = parts["normal"]
    assert normal["state"] == "UP"
    assert normal["default"] is None  # v0.0.42 does not say
    assert normal["nodes"] == "nid[001000-001003]"
    assert normal["node_count"] == 4
    assert normal["max_time_s"] == 86400
    assert normal["default_time_s"] == 3600
    assert normal["usage"]["nodes_by_state"]["idle"] == 1
    assert normal["usage"]["nodes_by_state"]["drained"] == 1
    assert normal["usage"]["cpus"] == {"total": 512, "alloc": 64}
    assert normal["usage"]["jobs"] == {"running": 1, "pending": 1}
    assert parts["debug"]["usage"]["jobs"] == {"running": 0, "pending": 1}
    assert parts["debug"]["allow_qos"] == ["debug", "normal"]
    assert parts["debug"]["priority_tier"] == 2
    gpu = parts["gpu"]
    assert gpu["max_time_s"] is None
    assert gpu["allow_accounts"] == ["ml", "bio"]
    assert gpu["usage"]["gpus"] == {"total": 20, "alloc": 6}


def test_partition_default_flag():
    usage = {}
    assert normalize_partition({"name": "a", "flags": ["DEFAULT"]}, usage)["default"] is True
    assert normalize_partition({"name": "b", "flags": []}, usage)["default"] is False


def test_reservations_and_qos(raw):
    data = normalize_cluster(raw, FIXTURE_NOW)
    resv = {r["name"]: r for r in data.reservations}
    assert resv["gpu-maint"]["state"] == "active"
    assert resv["gpu-maint"]["flags"] == ["MAINT", "SPEC_NODES"]
    assert resv["workshop"]["state"] == "upcoming"
    assert resv["workshop"]["users"] == ["alice", "bob"]
    assert resv["workshop"]["accounts"] == ["ml"]
    qos = {q["name"]: q for q in data.qos}
    debug = qos["debug"]
    assert debug["priority"] == 500
    assert debug["preempt"] == ["normal"]
    assert debug["preempt_mode"] == "REQUEUE"
    assert debug["max_wall_s"] == 1800
    assert debug["usage_factor"] == 2.0
    assert debug["limits"]["max_jobs_per_user"] == 2
    assert debug["limits"]["max_wall_clock_per_job_s"] == 1800
    assert debug["limits"]["max_tres_per_job"] == "cpu=256,gres/gpu=4"
    assert qos["normal"]["max_wall_s"] is None


def test_flatten_limits_drops_unset():
    limits = {"max": {"jobs": {"per": {"user": {"set": False, "infinite": True, "number": 0}}}}}
    assert flatten_limits(limits) == {}


def test_flatten_limits_units():
    n = {"set": True, "infinite": False, "number": 90}
    limits = {
        "grace_time": 30,
        "max": {
            "wall_clock": {"per": {"job": n, "qos": n}},
            "jobs": {"per": {"wall_clock": n, "user": n}},
            "tres": {
                "per": {"job": [{"type": "cpu", "name": "", "count": 64}]},
                "minutes": {"per": {"job": [{"type": "gres", "name": "gpu", "count": 600}]}},
                "group": {"minutes": [{"type": "cpu", "name": "", "count": 1000}]},
            },
        },
    }
    assert flatten_limits(limits) == {
        "grace_time_s": 30,
        "max_wall_clock_per_job_s": 5400,
        "max_wall_clock_per_qos_s": 5400,
        "max_jobs_per_wall_clock_s": 5400,
        "max_jobs_per_user": 90,
        "max_tres_per_job": "cpu=64",
        "max_tres_per_job_mins": "gres/gpu=600",
        "max_tres_group_mins": "cpu=1000",
    }


def test_qos_max_wall_matches_limits(raw):
    for qos in normalize_cluster(raw, FIXTURE_NOW).qos:
        assert qos["max_wall_s"] == qos["limits"].get("max_wall_clock_per_job_s")


def test_account_tree(raw):
    data = normalize_cluster(raw, FIXTURE_NOW)
    (root,) = data.accounts
    assert root["name"] == "root" and root["parent"] is None
    assert [c["name"] for c in root["children"]] == ["bio", "physics"]
    physics = root["children"][1]
    assert physics["organization"] == "science"
    assert [c["name"] for c in physics["children"]] == ["astro", "ml"]
    astro, ml = physics["children"]
    assert astro["parent"] == "physics"
    assert astro["users"] == [
        {"name": "alice", "default_qos": "normal", "limits": {"jobs_per_count": 50}}
    ]
    assert astro["limits"] == {"tres_total": "cpu=1024"}
    assert [u["name"] for u in ml["users"]] == ["alice", "bob"]
    assert astro["live"] == {"running_jobs": 1, "pending_jobs": 0, "cpus": 64, "gpus": 0}
    assert ml["live"] == {"running_jobs": 2, "pending_jobs": 1, "cpus": 432, "gpus": 6}
    assert physics["live"] == {"running_jobs": 3, "pending_jobs": 1, "cpus": 496, "gpus": 6}
    assert root["live"] == {"running_jobs": 3, "pending_jobs": 2, "cpus": 496, "gpus": 6}
    summary = data.summary["jobs"]
    assert (root["live"]["running_jobs"], root["live"]["pending_jobs"]) == (
        summary["running"],
        summary["pending"],
    )


def _job(account, state="RUNNING", cpus=4, gpus=1):
    return {"account": account, "state": state, "cpus": cpus, "gpus": gpus}


def test_account_tree_orphans_and_empty():
    assert account_tree([], [], [_job("a")]) == []
    assocs = [
        {"account": "x", "parent_account": "nope"},
        {"account": "y", "parent_account": "x"},
    ]
    (root,) = account_tree([{"name": "lost"}], assocs, [])
    assert [c["name"] for c in root["children"]] == ["lost", "x"]
    x = root["children"][1]
    assert x["parent"] == "root"
    assert [(c["name"], c["parent"]) for c in x["children"]] == [("y", "x")]


def test_account_tree_parent_cycle_hangs_off_root():
    assocs = [
        {"account": "a", "parent_account": "b"},
        {"account": "b", "parent_account": "a"},
    ]
    (root,) = account_tree([], assocs, [_job("a"), _job("b")])
    assert sorted(c["name"] for c in root["children"]) == ["a", "b"]
    assert root["live"]["running_jobs"] == 2


def test_account_tree_unknown_accounts():
    assocs = [{"account": "known", "parent_account": "root"}]
    jobs = [
        _job("known"),
        _job("ghost"),
        _job("ghost", state="PENDING"),
        _job("other", gpus=None),
        _job(None, state="PENDING"),
        _job("known", state="COMPLETED"),
    ]
    root, unknown = account_tree([], assocs, jobs)
    assert root["live"] == {"running_jobs": 1, "pending_jobs": 0, "cpus": 4, "gpus": 1}
    assert unknown["name"] == "(unknown)" and unknown["parent"] is None
    assert [(c["name"], c["parent"]) for c in unknown["children"]] == [
        ("ghost", "(unknown)"),
        ("other", "(unknown)"),
    ]
    assert unknown["children"][0]["live"] == {
        "running_jobs": 1,
        "pending_jobs": 1,
        "cpus": 4,
        "gpus": 1,
    }
    assert unknown["live"] == {"running_jobs": 2, "pending_jobs": 2, "cpus": 8, "gpus": 1}


def test_summary(raw):
    summary = normalize_cluster(raw, FIXTURE_NOW).summary
    assert summary["nodes"]["total"] == 8
    assert set(summary["nodes"]["by_state"]) == set(STATE_KEYS)
    assert sum(summary["nodes"]["by_state"].values()) == 8
    assert summary["cpus"] == {"total": 128 * 4 + 288 * 3 + 64, "alloc": 64 + 144 + 288}
    assert summary["gpus"]["total"] == 20
    assert summary["gpus"]["alloc"] == 6
    assert summary["gpus"]["by_model"] == {
        "gh200": {"total": 8, "alloc": 2},
        "gpu": {"total": 4, "alloc": 4},
        "a100": {"total": 8, "alloc": 0},
    }
    assert summary["jobs"] == {"running": 3, "pending": 2, "other": 2}


def test_tolerates_missing_and_garbage():
    data = normalize_cluster(
        {"nodes": {"nodes": [{"name": "n1"}, "junk"]}, "jobs": None, "partitions": {}}, 0
    )
    (node,) = data.nodes
    assert node["state"] == "unknown"
    assert node["cpus"] == {"total": None, "alloc": None}
    assert node["cpu_load"] is None
    assert data.jobs == [] and data.partitions == [] and data.accounts == []


def test_not_responding_node_is_down(raw):
    # Real-shaped: the fixture's idle node, as slurmrestd reports it when slurmd is gone.
    node = next(n for n in raw["nodes"]["nodes"] if n["name"] == "nid001000")
    node["state"] = ["IDLE", "NOT_RESPONDING"]
    node["reason"] = ""
    node["free_mem"] = {"set": False, "infinite": False, "number": 0}
    data = normalize_cluster(raw, FIXTURE_NOW)
    item = next(n for n in data.nodes if n["name"] == "nid001000")
    assert item["state"] == "down"
    assert item["flags"] == ["NOT_RESPONDING"]
    assert item["reason"] is None
    by_state = data.summary["nodes"]["by_state"]
    assert (by_state["down"], by_state["idle"]) == (2, 0)
    normal = next(p for p in data.partitions if p["name"] == "normal")
    assert normal["usage"]["nodes_by_state"]["down"] == 2
