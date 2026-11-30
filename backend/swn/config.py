"""Configuration loading: YAML file, env-only shortcut, or demo fallback."""

import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

DEFAULT_CONFIG_PATH = "/etc/swn/config.yaml"
DEFAULT_POLL_INTERVAL = 20
DEFAULT_ACCOUNTING_INTERVAL = 600
# Interval settings, server-wide defaults that each cluster can override. None means unset.
INTERVALS: dict[str, float | None] = {
    "poll_interval": DEFAULT_POLL_INTERVAL,
    "accounting_interval": DEFAULT_ACCOUNTING_INTERVAL,
    "jobs_interval": None,
}
TOPOLOGY_SOURCES = ("auto", "file", "layout", "inferred", "none")
_CLUSTER_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
_API_VERSION = re.compile(r"^v0\.0\.\d+$")


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class SlurmrestdConfig:
    url: str
    api_version: str = "auto"
    user: str | None = None
    token: str | None = None
    token_env: str | None = None
    token_file: str | None = None
    jwt_key_file: str | None = None
    verify_tls: bool = True
    ca_file: str | None = None
    timeout: float = 30


@dataclass(frozen=True)
class TopologyConfig:
    source: str = "auto"
    file: str | None = None
    layout_file: str | None = None


@dataclass(frozen=True)
class DemoConfig:
    nodes: int = 5000
    seed: int = 1
    # Realistic (heavy) slurmrestd job records, for load testing.
    job_resources: bool = False


@dataclass(frozen=True)
class ClusterConfig:
    id: str
    name: str
    poll_interval: float
    # slurmdb answers (QOS, accounts, associations) are reused for this long.
    accounting_interval: float = DEFAULT_ACCOUNTING_INTERVAL
    # The job list is reused for this long; None means every poll.
    jobs_interval: float | None = None
    description: str = ""
    slurmrestd: SlurmrestdConfig | None = None
    demo: DemoConfig | None = None
    topology: TopologyConfig = field(default_factory=TopologyConfig)
    # (node feature, GPU model) pairs in config order, for GPUs Slurm reports untyped.
    gpu_models: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class Config:
    clusters: list[ClusterConfig]
    # Job command lines and batch scripts can contain secrets; both can be turned off.
    show_job_commands: bool = True
    show_job_scripts: bool = True


def _mapping(value: Any, where: str) -> dict[str, Any]:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise ConfigError(f"{where}: expected a mapping, got {type(value).__name__}")
    return value


def _reject_unknown(data: dict[str, Any], allowed: set[str], where: str) -> None:
    unknown = sorted(set(data) - allowed)
    if unknown:
        raise ConfigError(f"{where}: unknown key(s): {', '.join(unknown)}")


def _typed(data: dict[str, Any], key: str, kind: type[str] | type[bool], where: str) -> Any:
    value = data.get(key)
    if value is not None and not isinstance(value, kind):
        shown = "a value" if key == "token" else repr(value)  # never echo a secret
        raise ConfigError(f"{where}.{key}: expected {kind.__name__}, got {shown}")
    return value


def _positive(value: Any, where: str) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float) or value <= 0:
        raise ConfigError(f"{where}: expected a positive number, got {value!r}")
    return value


def _slurmrestd(value: Any, where: str) -> SlurmrestdConfig:
    data = _mapping(value, where)
    _reject_unknown(data, set(SlurmrestdConfig.__dataclass_fields__), where)
    url = _typed(data, "url", str, where)
    if not url or not url.startswith(("http://", "https://")):
        raise ConfigError(f"{where}.url: required, must start with http:// or https://")
    api_version = data.get("api_version") or "auto"
    if api_version != "auto" and not _API_VERSION.match(str(api_version)):
        raise ConfigError(f"{where}.api_version: expected 'auto' or e.g. 'v0.0.42'")
    auth = [k for k in ("token", "token_env", "token_file", "jwt_key_file") if data.get(k)]
    if len(auth) > 1:
        raise ConfigError(f"{where}: set only one of {', '.join(auth)}")
    if data.get("jwt_key_file") and not data.get("user"):
        raise ConfigError(f"{where}.user: required when jwt_key_file is set")
    for key in ("user", "token", "token_env", "token_file", "jwt_key_file", "ca_file"):
        _typed(data, key, str, where)
    verify_tls = _typed(data, "verify_tls", bool, where)
    timeout = data.get("timeout", 30)
    return SlurmrestdConfig(
        url=url.rstrip("/"),
        api_version=str(api_version),
        user=data.get("user"),
        token=data.get("token"),
        token_env=data.get("token_env"),
        token_file=data.get("token_file"),
        jwt_key_file=data.get("jwt_key_file"),
        verify_tls=True if verify_tls is None else verify_tls,
        ca_file=data.get("ca_file"),
        timeout=_positive(timeout, f"{where}.timeout"),
    )


def _topology(value: Any, where: str) -> TopologyConfig:
    data = _mapping(value, where)
    _reject_unknown(data, {"source", "file", "layout_file"}, where)
    source = data.get("source") or "auto"
    if source not in TOPOLOGY_SOURCES:
        raise ConfigError(f"{where}.source: expected one of {', '.join(TOPOLOGY_SOURCES)}")
    file = _typed(data, "file", str, where)
    layout_file = _typed(data, "layout_file", str, where)
    if source == "file" and not file:
        raise ConfigError(f"{where}.file: required when source is 'file'")
    if source == "layout" and not layout_file:
        raise ConfigError(f"{where}.layout_file: required when source is 'layout'")
    return TopologyConfig(source=source, file=file, layout_file=layout_file)


def _demo(value: Any, where: str) -> DemoConfig:
    if value is True:
        return DemoConfig()
    data = _mapping(value, where)
    _reject_unknown(data, {"nodes", "seed", "job_resources"}, where)
    job_resources = _typed(data, "job_resources", bool, where)
    nodes = data.get("nodes", 5000)
    seed = data.get("seed", 1)
    if isinstance(nodes, bool) or not isinstance(nodes, int) or not 1 <= nodes <= 100_000:
        raise ConfigError(f"{where}.nodes: expected an integer between 1 and 100000")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ConfigError(f"{where}.seed: expected an integer")
    return DemoConfig(nodes=nodes, seed=seed, job_resources=bool(job_resources))


def _intervals(data: dict[str, Any], defaults: dict[str, Any], where: str) -> dict[str, Any]:
    """The interval settings in ``data``, falling back to ``defaults``."""
    values = {}
    for key, default in defaults.items():
        value = data.get(key, default)
        unset = value is None and INTERVALS[key] is None
        values[key] = None if unset else _positive(value, f"{where}.{key}")
    return values


def _gpu_models(value: Any, where: str) -> tuple[tuple[str, str], ...]:
    data = _mapping(value, where)
    for feature, model in data.items():
        if not isinstance(feature, str) or not feature:
            raise ConfigError(f"{where}: feature names must be non-empty strings, got {feature!r}")
        if not isinstance(model, str) or not model:
            raise ConfigError(f"{where}.{feature}: expected a non-empty string, got {model!r}")
    return tuple(data.items())


def _cluster(data: dict[str, Any], where: str, defaults: dict[str, Any]) -> ClusterConfig:
    _reject_unknown(data, set(ClusterConfig.__dataclass_fields__), where)
    cluster_id = data.get("id")
    if not isinstance(cluster_id, str) or not _CLUSTER_ID.match(cluster_id):
        raise ConfigError(f"{where}.id: required, letters, digits, '-' and '_' only")
    where = f"cluster {cluster_id!r}"
    has_demo = data.get("demo") not in (None, False)
    if has_demo == ("slurmrestd" in data):
        raise ConfigError(f"{where}: set exactly one of 'slurmrestd' or 'demo'")
    return ClusterConfig(
        id=cluster_id,
        name=_typed(data, "name", str, where) or cluster_id,
        description=_typed(data, "description", str, where) or "",
        **_intervals(data, defaults, where),
        slurmrestd=None if has_demo else _slurmrestd(data["slurmrestd"], f"{where}.slurmrestd"),
        demo=_demo(data["demo"], f"{where}.demo") if has_demo else None,
        topology=_topology(data.get("topology"), f"{where}.topology"),
        gpu_models=_gpu_models(data.get("gpu_models"), f"{where}.gpu_models"),
    )


def parse_config(data: Any) -> Config:
    """Validate a parsed YAML document."""
    data = _mapping(data, "config")
    _reject_unknown(data, {"server", "clusters"}, "config")
    server = _mapping(data.get("server"), "server")
    _reject_unknown(server, {*INTERVALS, "show_job_commands", "show_job_scripts"}, "server")
    show_commands = _typed(server, "show_job_commands", bool, "server")
    show_scripts = _typed(server, "show_job_scripts", bool, "server")
    intervals = _intervals(server, INTERVALS, "server")
    raw_clusters = data.get("clusters")
    if not isinstance(raw_clusters, list) or not raw_clusters:
        raise ConfigError("clusters: expected a non-empty list")
    clusters = [
        _cluster(_mapping(c, f"clusters[{i}]"), f"clusters[{i}]", intervals)
        for i, c in enumerate(raw_clusters)
    ]
    ids = [c.id for c in clusters]
    duplicates = sorted({i for i in ids if ids.count(i) > 1})
    if duplicates:
        raise ConfigError(f"clusters: duplicate id(s): {', '.join(duplicates)}")
    return Config(
        clusters=clusters,
        show_job_commands=show_commands is not False,
        show_job_scripts=show_scripts is not False,
    )


def demo_config() -> Config:
    return Config(
        clusters=[
            ClusterConfig(
                id="demo",
                name="Demo",
                description="Synthetic cluster, no Slurm involved",
                poll_interval=DEFAULT_POLL_INTERVAL,
                demo=DemoConfig(),
            )
        ]
    )


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9_-]+", "-", text.lower()).strip("-_") or "cluster"


def env_config(env: dict[str, str]) -> Config:
    """Single cluster from SWN_SLURMRESTD_* environment variables."""
    name = env.get("SWN_CLUSTER_NAME") or "Slurm"
    cluster = {
        "id": _slug(name),
        "name": name,
        "slurmrestd": {
            "url": env["SWN_SLURMRESTD_URL"],
            "user": env.get("SWN_SLURMRESTD_USER") or None,
            "token": env.get("SWN_SLURMRESTD_TOKEN") or None,
        },
    }
    return parse_config({"clusters": [cluster]})


def load_config(env: dict[str, str] | None = None) -> Config:
    """Resolve the configuration.

    Order: SWN_DEMO=1, then the YAML file (SWN_CONFIG, or the default path if it exists),
    then the SWN_SLURMRESTD_URL shortcut, then demo mode.
    """
    env = dict(os.environ) if env is None else env
    if env.get("SWN_DEMO", "").lower() in ("1", "true", "yes"):
        return demo_config()
    explicit = env.get("SWN_CONFIG")
    path = Path(explicit or DEFAULT_CONFIG_PATH)
    if explicit or path.exists():
        try:
            text = path.read_text()
        except OSError as err:
            raise ConfigError(f"cannot read config file {path}: {err.strerror}") from err
        try:
            data = yaml.safe_load(text)
        except yaml.YAMLError as err:
            raise ConfigError(f"{path}: invalid YAML: {err}") from err
        try:
            return parse_config(data)
        except ConfigError as err:
            raise ConfigError(f"{path}: {err}") from err
    if env.get("SWN_SLURMRESTD_URL"):
        return env_config(env)
    return demo_config()
