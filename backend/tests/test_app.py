import pytest
from fastapi.testclient import TestClient

from swn import __version__
from swn.app import create_app
from swn.config import parse_config
from swn.normalize import STATE_KEYS

CONFIG = {
    "clusters": [
        {"id": "demo", "name": "Demo", "demo": {"nodes": 400}},
        # Nothing listens on port 9: the cluster is never polled successfully.
        {"id": "dead", "slurmrestd": {"url": "http://127.0.0.1:9", "timeout": 1}},
    ]
}


@pytest.fixture(scope="module")
def client():
    app = create_app(parse_config(CONFIG), static_dir="/nonexistent")
    with TestClient(app) as client:
        yield client


def test_health_and_version(client):
    assert client.get("/api/health").json() == {"status": "ok"}
    assert client.get("/api/version").json() == {"version": __version__}


def test_clusters(client):
    demo, dead = client.get("/api/clusters").json()
    assert demo["id"] == "demo" and demo["demo"] is True and demo["status"] == "ok"
    assert demo["slurm_version"] and demo["api_version"].startswith("v0.0.")
    assert demo["poll_interval"] == 20 and isinstance(demo["updated_at"], int)
    assert set(demo["summary"]["nodes"]["by_state"]) == set(STATE_KEYS)
    assert demo["summary"]["nodes"]["total"] == 400
    assert dead["status"] == "down" and dead["summary"] is None and dead["demo"] is False


@pytest.mark.parametrize(
    "resource", ["nodes", "jobs", "partitions", "reservations", "qos", "accounts"]
)
def test_resources(client, resource):
    body = client.get(f"/api/clusters/demo/{resource}").json()
    assert isinstance(body["updated_at"], int)
    assert isinstance(body[resource], list) and body[resource]


def test_node_shape(client):
    node = client.get("/api/clusters/demo/nodes").json()["nodes"][0]
    assert set(node) == {
        "name", "state", "flags", "reason", "partitions", "features", "cpus", "memory_mb",
        "gpus", "cpu_load", "jobs",
    }  # fmt: skip


def test_job_shape(client):
    job = client.get("/api/clusters/demo/jobs").json()["jobs"][0]
    assert set(job) == {
        "id", "array_job_id", "array_task_id", "name", "user", "account", "partition", "qos",
        "state", "state_reason", "nodes", "node_count", "cpus", "gpus", "memory_mb",
        "submit_time", "start_time", "end_time", "time_limit_s", "elapsed_s", "progress",
        "priority",
    }  # fmt: skip


def test_topology(client):
    body = client.get("/api/clusters/demo/topology").json()
    assert body["source"] == "layout"
    assert body["levels"] == ["island", "rack", "chassis"]
    assert body["tree"][0]["children"][0]["children"][0]["nodes"]


def test_node_detail(client):
    nodes = client.get("/api/clusters/demo/nodes").json()["nodes"]
    busy = next(n for n in nodes if n["jobs"])
    body = client.get(f"/api/clusters/demo/nodes/{busy['name']}").json()
    assert body["node"]["name"] == busy["name"]
    assert {"arch", "os", "sockets", "boot_time", "tres", "gres_used"} <= set(body["node"])
    assert [j["id"] for j in body["jobs"]] == busy["jobs"]


def test_job_detail(client):
    job = client.get("/api/clusters/demo/jobs").json()["jobs"][0]
    body = client.get(f"/api/clusters/demo/jobs/{job['id']}").json()
    assert body["job"]["id"] == job["id"]
    assert {"command", "work_dir", "stdout", "tres_req", "exit_code", "node_list"} <= set(
        body["job"]
    )


@pytest.mark.parametrize(
    ("path", "status"),
    [
        ("/api/clusters/nope/nodes", 404),
        ("/api/clusters/demo/nodes/nope", 404),
        ("/api/clusters/demo/jobs/1", 404),
        ("/api/clusters/demo/jobs/abc", 404),
        ("/api/clusters/demo/bogus", 404),
        ("/api/clusters/dead/nodes", 503),
        ("/api/clusters/dead/nodes/x", 503),
        ("/api/nothing", 404),
    ],
)
def test_errors(client, path, status):
    response = client.get(path)
    assert response.status_code == status
    assert "detail" in response.json()


def test_etag_and_gzip(client):
    first = client.get("/api/clusters/demo/nodes")
    etag = first.headers["etag"]
    assert first.headers["content-encoding"] == "gzip"  # httpx asks for gzip by default
    again = client.get("/api/clusters/demo/nodes", headers={"If-None-Match": etag})
    assert again.status_code == 304 and again.content == b""
    weak = client.get("/api/clusters/demo/nodes", headers={"If-None-Match": f'"x", W/{etag}'})
    assert weak.status_code == 304
    other = client.get("/api/clusters/demo/nodes", headers={"If-None-Match": '"other"'})
    assert other.status_code == 200
    plain = client.get("/api/clusters/demo/nodes", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in plain.headers
    assert plain.headers["etag"] == etag
    assert first.json() == plain.json()


def test_no_frontend(client):
    response = client.get("/")
    assert response.status_code == 200
    assert "frontend is not installed" in response.text
    assert client.get("/some/page").status_code == 404


def test_static_frontend(tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<html>app</html>")
    (tmp_path / "assets" / "app-123.js").write_text("console.log(1)")
    (tmp_path / "favicon.svg").write_text("<svg/>")
    app = create_app(parse_config({"clusters": [CONFIG["clusters"][0]]}), static_dir=str(tmp_path))
    with TestClient(app) as client:
        assert client.get("/").text == "<html>app</html>"
        assert client.get("/clusters/demo/nodes").text == "<html>app</html>"
        asset = client.get("/assets/app-123.js")
        assert asset.text == "console.log(1)"
        assert "immutable" in asset.headers["cache-control"]
        assert client.get("/favicon.svg").headers["cache-control"] == "no-cache"
        assert client.get("/assets/missing.js").status_code == 404
        assert client.get("/../../etc/passwd").text == "<html>app</html>"
        assert client.get("/api/clusters").status_code == 200
        assert client.get("/api/unknown").status_code == 404


def test_accounts_match_cluster_summary(client):
    accounts = client.get("/api/clusters/demo/accounts").json()
    summary = client.get("/api/clusters").json()[0]
    assert accounts["updated_at"] == summary["updated_at"]
    jobs = summary["summary"]["jobs"]
    assert sum(a["live"]["running_jobs"] for a in accounts["accounts"]) == jobs["running"]
    assert sum(a["live"]["pending_jobs"] for a in accounts["accounts"]) == jobs["pending"]


def test_security_headers(client, tmp_path):
    api = client.get("/api/clusters")
    for response in (api, client.get("/")):
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["referrer-policy"] == "no-referrer"
        assert response.headers["x-frame-options"] == "DENY"
    assert "content-security-policy" not in api.headers
    (tmp_path / "index.html").write_text("<html></html>")
    app = create_app(parse_config({"clusters": [CONFIG["clusters"][0]]}), static_dir=str(tmp_path))
    with TestClient(app) as static:
        csp = static.get("/").headers["content-security-policy"]
    assert "script-src 'self'" in csp and "frame-ancestors 'none'" in csp
    assert "img-src 'self' data:" in csp


def test_head_requests(client):
    for path in ("/api/health", "/api/clusters/demo/nodes", "/"):
        response = client.head(path)
        assert response.status_code == 200, path
        assert response.content == b""


@pytest.mark.parametrize(
    ("path", "status"),
    [
        ("/api/clusters/demo/jobs/%C2%B2", 404),  # "²" is a digit, but not a job id
        ("/api/clusters/dead/bogus", 404),  # unknown resource wins over "not polled yet"
    ],
)
def test_more_errors(client, path, status):
    assert client.get(path).status_code == status


def test_docs_disabled_by_default(client):
    assert client.get("/api/docs").status_code == 404
    assert client.get("/api/openapi.json").status_code == 404


def test_docs_and_version_from_environment(monkeypatch):
    monkeypatch.setenv("SWN_API_DOCS", "1")
    monkeypatch.setenv("SWN_VERSION", "1.2.3")
    app = create_app(parse_config({"clusters": [CONFIG["clusters"][0]]}), static_dir="/x")
    with TestClient(app) as client:
        assert client.get("/api/version").json() == {"version": "1.2.3"}
        assert client.get("/api/docs").status_code == 200
        assert client.get("/api/openapi.json").json()["info"]["version"] == "1.2.3"


def _first_job_detail(client):
    job = client.get("/api/clusters/demo/jobs").json()["jobs"][0]
    return client.get(f"/api/clusters/demo/jobs/{job['id']}").json()["job"]


def test_job_commands_hidden_by_default(client):
    assert _first_job_detail(client)["command"] is None


def test_job_commands_shown_when_enabled():
    config = parse_config(
        {"server": {"show_job_commands": True}, "clusters": [CONFIG["clusters"][0]]}
    )
    with TestClient(create_app(config, static_dir="/x")) as client:
        assert _first_job_detail(client)["command"].endswith(".sbatch")
