from swn.demo import DemoCluster
from swn.normalize import normalize_cluster
from swn.topology import resolve

NOW = 1_800_000_000


def test_deterministic():
    a = DemoCluster(nodes=500, seed=3, now=NOW).fetch(NOW)
    b = DemoCluster(nodes=500, seed=3, now=NOW).fetch(NOW)
    c = DemoCluster(nodes=500, seed=4, now=NOW).fetch(NOW)
    assert a.raw == b.raw
    assert a.raw["jobs"] != c.raw["jobs"]


def test_content():
    data = normalize_cluster(DemoCluster(nodes=5000, now=NOW).fetch(NOW).raw, NOW)
    summary = data.summary
    assert summary["nodes"]["total"] == 5000
    by_state = summary["nodes"]["by_state"]
    for state in ("idle", "mixed", "allocated", "down", "drained", "draining", "reserved", "maint"):
        assert by_state[state] > 0, state
    assert by_state["planned"] > 0 and by_state["unknown"] == 0
    assert set(summary["gpus"]["by_model"]) == {"gh200", "a100"}
    assert summary["jobs"]["running"] > 1000 and summary["jobs"]["pending"] > 200
    assert any(j["array_task_id"] is not None for j in data.jobs)
    assert {r["state"] for r in data.reservations} == {"active", "upcoming"}
    assert len(data.partitions) == 5 and len(data.qos) == 5
    (root,) = data.accounts
    assert root["live"]["running_jobs"] == summary["jobs"]["running"]
    assert root["children"][0]["children"][0]["users"]
    mixed_gpu = [n for n in data.nodes if n["state"] == "mixed" and n["gpus"]]
    assert any(0 < n["gpus"][0]["alloc"] < n["gpus"][0]["total"] for n in mixed_gpu)
    # Node allocations and job allocations agree.
    jobs = {j["id"]: j for j in data.jobs}
    for node in data.nodes[:500]:
        cpus = sum(jobs[i]["cpus"] // jobs[i]["node_count"] for i in node["jobs"])
        assert cpus == node["cpus"]["alloc"]


def test_evolves_over_time():
    cluster = DemoCluster(nodes=1000, now=NOW)
    first = normalize_cluster(cluster.fetch(NOW).raw, NOW)
    later = NOW + 1800
    second = normalize_cluster(cluster.fetch(later).raw, later)
    before = {j["id"]: j for j in first.jobs if j["state"] == "RUNNING"}
    after = {j["id"]: j for j in second.jobs}
    assert any(after.get(i, {}).get("state") in ("COMPLETED", "FAILED", "TIMEOUT") for i in before)
    assert any(j["state"] == "RUNNING" and j["start_time"] == later for j in second.jobs)
    common = [i for i in before if after.get(i, {}).get("state") == "RUNNING"]
    assert all(after[i]["progress"] > before[i]["progress"] for i in common[:50])
    assert all(r["state"] != "past" for r in second.reservations)
    for data in (first, second):
        assert_accounts_match_summary(data)


def assert_accounts_match_summary(data):
    (root,) = data.accounts  # every demo job has a known account: no "(unknown)" node
    running = [j for j in data.jobs if j["state"] == "RUNNING"]
    assert root["live"] == {
        "running_jobs": data.summary["jobs"]["running"],
        "pending_jobs": data.summary["jobs"]["pending"],
        "cpus": sum(j["cpus"] for j in running),
        "gpus": sum(j["gpus"] for j in running),
    }


def test_layout_covers_all_nodes():
    cluster = DemoCluster(nodes=300, now=NOW)
    names = [n.name for n in cluster.nodes]
    topo = resolve(cluster.layout(), names)
    assert topo["levels"] == ["island", "rack", "chassis"]
    leaves = [c for i in topo["tree"] for r in i["children"] for c in r["children"]]
    assert sum(len(c["nodes"]) for c in leaves) == 300
    assert all(i["name"] != "unassigned" for i in topo["tree"])


def test_tiny_cluster():
    for nodes in (1, 2, 3, 10):
        cluster = DemoCluster(nodes=nodes, now=NOW)
        data = normalize_cluster(cluster.fetch(NOW + 60).raw, NOW + 60)
        assert data.summary["nodes"]["total"] == nodes


def test_job_resources_are_opt_in():
    plain = DemoCluster(nodes=200, now=NOW)
    job = next(j for j in plain.jobs.values() if j.state == "RUNNING")
    assert plain._raw_job(job)["job_resources"] == {}


def test_jobs_carry_job_resources():
    cluster = DemoCluster(nodes=200, now=NOW, job_resources=True)
    job = next(j for j in cluster.jobs.values() if j.state == "RUNNING")
    raw = cluster._raw_job(job)
    allocation = raw["job_resources"]["nodes"]["allocation"]
    assert len(allocation) == job.node_count
    cores = [c for s in allocation[0]["sockets"] for c in s["cores"]]
    kind = cluster.nodes[job.nodes[0]].kind
    assert len(cores) == kind.sockets * kind.cores
    allocated = sum(c["status"] == ["ALLOCATED"] for c in cores)
    assert allocated == job.cpus_per_node // kind.threads
    # fetch() goes through the slurmrestd parser, which drops the block.
    fetched = cluster.fetch(NOW)
    assert all("job_resources" not in j for j in fetched.raw["jobs"]["jobs"])
    # Same data as without the block, once normalised.
    plain = DemoCluster(nodes=200, now=NOW).fetch(NOW)
    assert normalize_cluster(fetched.raw, NOW) == normalize_cluster(plain.raw, NOW)
