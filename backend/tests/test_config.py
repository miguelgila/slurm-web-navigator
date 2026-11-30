import pytest

from swn.config import ConfigError, load_config, parse_config

FULL = """
server:
  poll_interval: 20
  accounting_interval: 900
  jobs_interval: 60
clusters:
  - id: daint
    name: Daint
    description: optional text
    slurmrestd:
      url: http://slurmrestd.example:6820/
      api_version: auto
      user: swn
      token_file: /etc/swn/secrets/daint.token
      jwt_key_file: null
      verify_tls: true
      ca_file: null
      timeout: 30
    poll_interval: 10
    accounting_interval: 300
    jobs_interval: null
    topology:
      source: auto
      file: null
      layout_file: null
    gpu_models:
      gh: gh200
      a100: a100
  - id: demo
    name: Demo
    demo: { nodes: 5000 }
"""


def test_full_example(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text(FULL)
    config = load_config({"SWN_CONFIG": str(path)})
    daint, demo = config.clusters
    assert daint.id == "daint" and daint.name == "Daint"
    assert daint.description == "optional text"
    assert daint.poll_interval == 10
    assert daint.accounting_interval == 300
    assert daint.jobs_interval is None
    assert daint.slurmrestd.url == "http://slurmrestd.example:6820"
    assert daint.slurmrestd.token_file == "/etc/swn/secrets/daint.token"
    assert daint.slurmrestd.verify_tls is True
    assert daint.topology.source == "auto"
    assert daint.gpu_models == (("gh", "gh200"), ("a100", "a100"))
    assert daint.demo is None
    assert demo.demo.nodes == 5000
    assert demo.demo.job_resources is False
    assert demo.poll_interval == 20
    assert demo.accounting_interval == 900
    assert demo.jobs_interval == 60
    assert demo.slurmrestd is None


def test_defaults():
    config = parse_config({"clusters": [{"id": "c1", "slurmrestd": {"url": "https://x"}}]})
    (cluster,) = config.clusters
    assert cluster.name == "c1"
    assert cluster.poll_interval == 20
    assert cluster.accounting_interval == 600
    assert cluster.jobs_interval is None
    assert cluster.slurmrestd.api_version == "auto"
    assert cluster.slurmrestd.timeout == 30
    assert cluster.gpu_models == ()


@pytest.mark.parametrize(
    ("data", "message"),
    [
        ([], "expected a mapping"),
        (None, "non-empty list"),
        ({"clusters": []}, "non-empty list"),
        ({"clusters": [{"slurmrestd": {"url": "http://x"}}]}, r"clusters\[0\]\.id"),
        ({"clusters": [{"id": "a b", "demo": True}]}, "letters, digits"),
        ({"clusters": [{"id": "a"}]}, "exactly one of"),
        ({"clusters": [{"id": "a", "demo": True, "slurmrestd": {"url": "http://x"}}]}, "exactly"),
        ({"clusters": [{"id": "a", "demo": True}, {"id": "a", "demo": True}]}, "duplicate id"),
        ({"clusters": [{"id": "a", "slurmrestd": {"url": "x"}}]}, "url"),
        (
            {"clusters": [{"id": "a", "slurmrestd": {"url": "http://x", "api_version": "42"}}]},
            "api",
        ),
        (
            {
                "clusters": [
                    {"id": "a", "slurmrestd": {"url": "http://x", "token": "t", "token_env": "E"}}
                ]
            },
            "only one of token, token_env",
        ),
        (
            {"clusters": [{"id": "a", "slurmrestd": {"url": "http://x", "jwt_key_file": "/k"}}]},
            "user",
        ),
        (
            {"clusters": [{"id": "a", "slurmrestd": {"url": "http://x", "verify_tls": "no"}}]},
            "bool",
        ),
        ({"clusters": [{"id": "a", "slurmrestd": {"url": "http://x", "timeout": 0}}]}, "positive"),
        (
            {"clusters": [{"id": "a", "slurmrestd": {"url": "http://x", "tokn": "t"}}]},
            "unknown key",
        ),
        ({"clusters": [{"id": "a", "demo": {"nodes": 0}}]}, "nodes"),
        ({"clusters": [{"id": "a", "demo": True, "topology": {"source": "magic"}}]}, "source"),
        ({"clusters": [{"id": "a", "demo": True, "topology": {"source": "file"}}]}, "file"),
        (
            {"clusters": [{"id": "a", "demo": True, "topology": {"source": "layout"}}]},
            "layout_file",
        ),
        ({"clusters": [{"id": "a", "demo": True, "gpu_models": ["gh"]}]}, "gpu_models: expected"),
        ({"clusters": [{"id": "a", "demo": True, "gpu_models": {"gh": ""}}]}, r"gpu_models\.gh"),
        ({"clusters": [{"id": "a", "demo": True, "gpu_models": {"gh": 200}}]}, "non-empty"),
        ({"clusters": [{"id": "a", "demo": True, "gpu_models": {1: "x"}}]}, "feature names"),
        ({"clusters": [{"id": "a", "demo": True, "gpu_models": {"": "x"}}]}, "feature names"),
        ({"server": {"poll_interval": -1}, "clusters": [{"id": "a", "demo": True}]}, "positive"),
        (
            {"server": {"accounting_interval": 0}, "clusters": [{"id": "a", "demo": True}]},
            r"server\.accounting_interval",
        ),
        (
            {"clusters": [{"id": "a", "demo": True, "accounting_interval": "1h"}]},
            r"'a'\.accounting_interval",
        ),
        (
            {"clusters": [{"id": "a", "demo": True, "accounting_interval": None}]},
            r"'a'\.accounting_interval",
        ),
        (
            {"server": {"jobs_interval": -5}, "clusters": [{"id": "a", "demo": True}]},
            r"server\.jobs_interval",
        ),
        (
            {"clusters": [{"id": "a", "demo": True, "jobs_interval": True}]},
            r"'a'\.jobs_interval",
        ),
        ({"clusters": [{"id": "a", "demo": True}], "extra": 1}, "unknown key"),
    ],
)
def test_validation_errors(data, message):
    with pytest.raises(ConfigError, match=message):
        parse_config(data)


def test_demo_fallback_without_anything(tmp_path, monkeypatch):
    monkeypatch.setattr("swn.config.DEFAULT_CONFIG_PATH", str(tmp_path / "absent.yaml"))
    (cluster,) = load_config({}).clusters
    assert cluster.id == "demo" and cluster.demo.nodes == 5000


def test_swn_demo_wins(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text(FULL)
    (cluster,) = load_config({"SWN_DEMO": "1", "SWN_CONFIG": str(path)}).clusters
    assert cluster.demo is not None


def test_env_shortcut(tmp_path, monkeypatch):
    monkeypatch.setattr("swn.config.DEFAULT_CONFIG_PATH", str(tmp_path / "absent.yaml"))
    env = {
        "SWN_SLURMRESTD_URL": "http://ctl:6820",
        "SWN_SLURMRESTD_TOKEN": "abc",
        "SWN_SLURMRESTD_USER": "swn",
        "SWN_CLUSTER_NAME": "My Cluster",
    }
    (cluster,) = load_config(env).clusters
    assert cluster.id == "my-cluster" and cluster.name == "My Cluster"
    assert cluster.slurmrestd.url == "http://ctl:6820"
    assert cluster.slurmrestd.token == "abc"
    assert cluster.slurmrestd.user == "swn"


def test_explicit_config_errors(tmp_path):
    with pytest.raises(ConfigError, match="cannot read"):
        load_config({"SWN_CONFIG": str(tmp_path / "missing.yaml")})
    bad = tmp_path / "bad.yaml"
    bad.write_text("clusters: [\n")
    with pytest.raises(ConfigError, match="invalid YAML"):
        load_config({"SWN_CONFIG": str(bad)})
    invalid = tmp_path / "invalid.yaml"
    invalid.write_text("clusters: []\n")
    with pytest.raises(ConfigError, match=f"{invalid}: clusters"):
        load_config({"SWN_CONFIG": str(invalid)})


def test_show_job_commands_and_scripts():
    base = {"clusters": [{"id": "a", "demo": True}]}
    config = parse_config(base)
    assert config.show_job_commands is True and config.show_job_scripts is True
    off = parse_config({**base, "server": {"show_job_commands": False, "show_job_scripts": False}})
    assert off.show_job_commands is False and off.show_job_scripts is False
    for key in ("show_job_commands", "show_job_scripts"):
        with pytest.raises(ConfigError, match="bool"):
            parse_config({**base, "server": {key: "yes"}})


def test_token_value_is_not_echoed():
    data = {"clusters": [{"id": "a", "slurmrestd": {"url": "http://x", "token": 12345678}}]}
    with pytest.raises(ConfigError) as err:
        parse_config(data)
    assert "12345678" not in str(err.value)


def test_demo_job_resources_option():
    config = parse_config({"clusters": [{"id": "d", "demo": {"job_resources": True}}]})
    assert config.clusters[0].demo.job_resources is True
    with pytest.raises(ConfigError, match="job_resources"):
        parse_config({"clusters": [{"id": "d", "demo": {"job_resources": 1}}]})


def test_gpu_models_keep_config_order():
    cluster = {"id": "a", "demo": True, "gpu_models": {"z": "first", "a": "second"}}
    (parsed,) = parse_config({"clusters": [cluster]}).clusters
    assert parsed.gpu_models == (("z", "first"), ("a", "second"))
    (empty,) = parse_config({"clusters": [{**cluster, "gpu_models": None}]}).clusters
    assert empty.gpu_models == ()
