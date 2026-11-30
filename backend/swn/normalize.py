"""Turn raw slurmrestd payloads into the API contract shapes.

Everything here is a pure function over parsed JSON. slurmrestd data parsers change
between releases, so every accessor tolerates missing fields, plain numbers versus
``{"set", "infinite", "number"}`` objects and states given as a string or a list.
"""

import posixpath
import re
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from swn import hostlist

STATE_KEYS = (
    "idle",
    "mixed",
    "allocated",
    "down",
    "drained",
    "draining",
    "reserved",
    "maint",
    "planned",
    "unknown",
)
_BASE_STATES = {"IDLE", "MIXED", "ALLOCATED", "DOWN", "ERROR", "FUTURE", "UNKNOWN"}
_STATE_ALIASES = {
    "ALLOC": "ALLOCATED",
    "MIX": "MIXED",
    "MAINT": "MAINTENANCE",
    "DRAINED": "DRAIN",
    "DRAINING": "DRAIN",
    "RESV": "RESERVED",
}
_UNFINISHED_JOB_STATES = {"PENDING", "RUNNING", "SUSPENDED", "CONFIGURING", "REQUEUED"}
_MEMORY_UNITS = {"K": 1 / 1024, "M": 1, "G": 1024, "T": 1024**2, "P": 1024**3}
_COUNT = re.compile(r"^(\d+)([KMGTP]?)$", re.IGNORECASE)
_COUNT_UNITS = {"": 1, "K": 1024, "M": 1024**2, "G": 1024**3, "T": 1024**4, "P": 1024**5}


# Scalar accessors


def number(value: Any) -> int | float | None:
    """A plain number, or the number inside a ``{set, infinite, number}`` object."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return value
    if isinstance(value, dict):
        if value.get("infinite") or not value.get("set", True):
            return None
        return number(value.get("number"))
    return None


def integer(value: Any) -> int | None:
    n = number(value)
    return None if n is None else int(n)


def timestamp(value: Any) -> int | None:
    """Unix seconds; Slurm uses 0 for "not set"."""
    n = number(value)
    return int(n) if n else None


def minutes_to_s(value: Any) -> int | None:
    n = number(value)
    return None if n is None else int(n * 60)


def text(value: Any) -> str | None:
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None


def str_list(value: Any) -> list[str]:
    """A list of strings from a JSON list or a comma separated string."""
    if isinstance(value, list):
        return [str(v) for v in value if v not in (None, "")]
    if isinstance(value, str):
        return [v.strip() for v in value.split(",") if v.strip()]
    return []


def state_tokens(value: Any) -> list[str]:
    """Upper case state names from ``["MIXED", "DRAIN"]`` or ``"mixed+drain"``."""
    if isinstance(value, str):
        value = re.split(r"[+,]", value)
    return [s.strip().upper() for s in str_list(value)]


def _path(data: Any, *keys: str) -> Any:
    for key in keys:
        if not isinstance(data, dict):
            return None
        data = data.get(key)
    return data


# GRES and TRES


def _split_outside_parens(value: str) -> list[str]:
    parts: list[str] = []
    depth = 0
    current = ""
    for ch in value:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth = max(0, depth - 1)
        if ch == "," and depth == 0:
            parts.append(current)
            current = ""
        else:
            current += ch
    parts.append(current)
    return [p.strip() for p in parts if p.strip()]


def _count(value: str) -> int | None:
    match = _COUNT.match(value.strip())
    if not match:
        return None
    return int(match.group(1)) * _COUNT_UNITS[match.group(2).upper()]


def gres_gpus(value: Any) -> dict[str, int]:
    """GPU counts per model from a GRES string.

    Accepts node GRES (``gpu:gh200:4(S:0-1)``), used GRES (``gpu:a100:2(IDX:0-1)``),
    untyped GPUs (``gpu:4`` -> model ``gpu``) and job TRES specs (``gres/gpu:2``,
    ``gres/gpu=2``). Non GPU GRES such as ``shard`` are ignored.
    """
    if isinstance(value, list):
        value = ",".join(v for v in value if isinstance(v, str))
    gpus: dict[str, int] = {}
    if not isinstance(value, str):
        return gpus
    for item in _split_outside_parens(value):
        spec = item.split("(", 1)[0].removeprefix("gres/").replace("=", ":")
        parts = [p for p in spec.split(":") if p and p != "no_consume"]
        if not parts or parts[0] != "gpu":
            continue
        rest = parts[1:]
        count = 1
        if rest and (parsed := _count(rest[-1])) is not None:
            count = parsed
            rest = rest[:-1]
        model = rest[0] if rest and rest[0] != "(null)" else "gpu"
        gpus[model] = gpus.get(model, 0) + count
    return gpus


def parse_tres(value: Any) -> dict[str, str]:
    """``cpu=288,mem=800000M,gres/gpu=4`` -> ``{"cpu": "288", ...}``."""
    tres: dict[str, str] = {}
    for item in str_list(value):
        key, sep, val = item.partition("=")
        if sep:
            tres[key.strip()] = val.strip()
    return tres


def memory_mb(value: Any) -> int | None:
    """MiB from ``800000M``, ``512G``, ``1.50G`` or a plain number of MiB."""
    if isinstance(value, int | float) and not isinstance(value, bool):
        return int(value)
    if not isinstance(value, str):
        return None
    match = re.match(r"^\s*([\d.]+)\s*([KMGTP]?)", value, re.IGNORECASE)
    if not match:
        return None
    try:
        amount = float(match.group(1))
    except ValueError:
        return None
    return round(amount * _MEMORY_UNITS[(match.group(2) or "M").upper()])


def tres_gpus(tres: dict[str, str]) -> dict[str, int]:
    """GPU counts per model from parsed TRES, typed entries preferred."""
    typed = {
        key.removeprefix("gres/gpu:"): count
        for key, val in tres.items()
        if key.startswith("gres/gpu:") and (count := _count(val)) is not None
    }
    if typed:
        return typed
    total = _count(tres.get("gres/gpu", ""))
    return {"gpu": total} if total else {}


# Nodes


def node_state(tokens: list[str], busy: bool) -> tuple[str, list[str]]:
    """Map Slurm state tokens to one display state plus the remaining flags."""
    canonical = [_STATE_ALIASES.get(t, t) for t in tokens]
    base = next((t for t in canonical if t in _BASE_STATES), None)
    flags = [raw for raw, t in zip(tokens, canonical, strict=True) if t != base]
    flag_set = set(canonical) - {base}
    busy = busy or base in ("ALLOCATED", "MIXED") or "COMPLETING" in flag_set
    otherwise_idle = base in ("IDLE", None)
    if base == "DOWN" or ("NOT_RESPONDING" in flag_set and base in ("IDLE", "ALLOCATED", "MIXED")):
        # A node slurmctld cannot reach must not look healthy, whatever its last state.
        state = "down"
    elif "DRAIN" in flag_set:
        state = "draining" if busy else "drained"
    elif "MAINTENANCE" in flag_set:
        state = "maint"
    elif base in ("ALLOCATED", "MIXED"):
        state = base.lower()
    elif "RESERVED" in flag_set and otherwise_idle:
        state = "reserved"
    elif "PLANNED" in flag_set and otherwise_idle:
        state = "planned"
    elif base == "IDLE":
        state = "idle"
    else:
        state = "unknown"
    return state, list(dict.fromkeys(flags))


def _untyped_model(raw: dict[str, Any], gpu_models: Mapping[str, str]) -> str:
    """Model for GPUs Slurm reports without a type: first configured feature the node has."""
    features = set(str_list(raw.get("features")) + str_list(raw.get("active_features")))
    return next((model for feature, model in gpu_models.items() if feature in features), "gpu")


def _rename_untyped(gpus: dict[str, int], model: str) -> dict[str, int]:
    if model == "gpu" or "gpu" not in gpus:
        return gpus
    renamed = {k: v for k, v in gpus.items() if k != "gpu"}
    renamed[model] = renamed.get(model, 0) + gpus["gpu"]
    return renamed


def _node_gpus(raw: dict[str, Any], gpu_models: Mapping[str, str]) -> list[dict[str, Any]]:
    tres = parse_tres(raw.get("tres"))
    total = gres_gpus(raw.get("gres")) or tres_gpus(tres)
    if not total:
        return []
    if text(raw.get("gres_used")):
        used: dict[str, int] | None = gres_gpus(raw.get("gres_used"))
    elif "gres/gpu" in tres:
        used = tres_gpus(parse_tres(raw.get("tres_used")))
    else:
        used = None
    if gpu_models:
        model = _untyped_model(raw, gpu_models)
        total = _rename_untyped(total, model)
        used = None if used is None else _rename_untyped(used, model)
    if used is not None and used and not set(used) <= set(total):
        # Typed totals with untyped usage (or the reverse): only the sum is reliable.
        used = {next(iter(total)): sum(used.values())} if len(total) == 1 else None
    return [
        {"model": model, "total": count, "alloc": None if used is None else used.get(model, 0)}
        for model, count in sorted(total.items())
    ]


def normalize_node(
    raw: dict[str, Any], jobs: list[int], gpu_models: Mapping[str, str] | None = None
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return the list item and the extra fields shown on the node page."""
    alloc_cpus = integer(raw.get("alloc_cpus"))
    tokens = state_tokens(raw.get("state")) + state_tokens(raw.get("state_flags"))
    state, flags = node_state(tokens, bool(jobs) or bool(alloc_cpus))
    load = number(raw.get("cpu_load"))
    item = {
        "name": raw.get("name"),
        "state": state,
        "flags": flags,
        "reason": text(raw.get("reason")),
        "partitions": str_list(raw.get("partitions")),
        "features": str_list(raw.get("features")),
        "cpus": {"total": integer(raw.get("cpus")), "alloc": alloc_cpus},
        "memory_mb": {
            "total": integer(raw.get("real_memory")),
            "alloc": integer(raw.get("alloc_memory")),
            "free": integer(raw.get("free_mem")),
        },
        "gpus": _node_gpus(raw, gpu_models or {}),
        # slurmctld reports the load average multiplied by 100.
        "cpu_load": None if load is None else round(load / 100, 2),
        "jobs": jobs,
    }
    extra = {
        "arch": text(raw.get("architecture")),
        "os": text(raw.get("operating_system")),
        "sockets": integer(raw.get("sockets")),
        "cores": integer(raw.get("cores")),
        "threads": integer(raw.get("threads")),
        "boot_time": timestamp(raw.get("boot_time")),
        "last_busy": timestamp(raw.get("last_busy")),
        "slurmd_version": text(raw.get("version")),
        "address": text(raw.get("address")),
        "weight": integer(raw.get("weight")),
        "tres": text(raw.get("tres")),
        "tres_used": text(raw.get("tres_used")),
        "gres": text(raw.get("gres")),
        "gres_used": text(raw.get("gres_used")),
    }
    return item, extra


# Jobs


def _first_gpu_total(*specs: Any) -> int | None:
    for spec in specs:
        gpus = gres_gpus(spec)
        if gpus:
            return sum(gpus.values())
    return None


def _job_gpus(raw: dict[str, Any], alloc: dict[str, str], req: dict[str, str]) -> int | None:
    if alloc:
        allocated = _first_gpu_total(raw.get("gres_detail"))
        if allocated is None and (gpus := tres_gpus(alloc)):
            allocated = sum(gpus.values())
        if allocated is not None:
            return allocated
    per_job = _first_gpu_total(raw.get("tres_per_job"))
    if per_job is not None:
        return per_job
    for key, multiplier in (("tres_per_node", "node_count"), ("tres_per_task", "tasks")):
        per = _first_gpu_total(raw.get(key))
        if per is not None:
            times = integer(raw.get(multiplier))
            return per * times if times else None
    if gpus := tres_gpus(req):
        return sum(gpus.values())
    if "gpu" in str(raw.get("tres_per_socket") or ""):
        return None
    return 0


def _output_path(
    raw: dict[str, Any], key: str, expanded_key: str, job: dict[str, Any], work_dir: str | None
) -> str | None:
    """Output file of a job. slurmrestd v0.0.44+ expands the pattern itself; that is
    used once the job has started (for pending array records Slurm puts NO_VAL in %a)."""
    path = text(raw.get(key))
    if path is None:
        return None
    if job["state"] != "PENDING" and (expanded := text(raw.get(expanded_key))):
        return expanded
    array_id = job["array_job_id"] or job["id"]
    replacements = {
        "%%": "%",
        "%j": str(job["id"]),
        "%A": str(array_id),
        "%a": "" if job["array_task_id"] is None else str(job["array_task_id"]),
        "%u": job["user"] or "",
        "%x": job["name"] or "",
    }
    path = re.sub(r"%[%jAaux]", lambda m: replacements[m.group(0)], path)
    if work_dir and not path.startswith("/"):
        path = posixpath.join(work_dir, path)
    return path


# Raw job fields read by normalize_job. The slurmrestd parser keeps only these, so the
# bulky per-core ``job_resources`` block is never held in memory for every job.
JOB_FIELDS = (
    "account", "array_job_id", "array_task_id", "command", "comment", "cpus",
    "current_working_directory", "dependency", "end_time", "exit_code", "features",
    "gres_detail", "job_id", "job_state", "name", "node_count", "nodes", "partition",
    "priority", "qos", "resv_name", "standard_error", "standard_output", "start_time",
    "state_reason", "stderr_expanded", "stdout_expanded", "submit_line", "submit_time",
    "tasks", "time_limit", "tres_alloc_str", "tres_per_job", "tres_per_node",
    "tres_per_socket", "tres_per_task", "tres_req_str", "user_name",
)  # fmt: skip


def normalize_job(raw: dict[str, Any], now: int) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return the list item and the extra fields shown on the job page."""
    tokens = state_tokens(raw.get("job_state"))
    state = tokens[0] if tokens else "UNKNOWN"
    start, end = timestamp(raw.get("start_time")), timestamp(raw.get("end_time"))
    limit_s = minutes_to_s(raw.get("time_limit"))
    if state == "RUNNING" and start:
        elapsed: int | None = max(0, now - start)
    elif state not in _UNFINISHED_JOB_STATES and start and end:
        elapsed = max(0, end - start)
    else:
        elapsed = None
    alloc, req = parse_tres(raw.get("tres_alloc_str")), parse_tres(raw.get("tres_req_str"))
    array_job_id = integer(raw.get("array_job_id")) or None
    reason = text(raw.get("state_reason"))
    nodes = text(raw.get("nodes"))
    item = {
        "id": integer(raw.get("job_id")),
        "array_job_id": array_job_id,
        "array_task_id": integer(raw.get("array_task_id")) if array_job_id else None,
        "name": text(raw.get("name")),
        "user": text(raw.get("user_name")),
        "account": text(raw.get("account")),
        "partition": text(raw.get("partition")),
        "qos": text(raw.get("qos")),
        "state": state,
        "state_reason": None if reason == "None" else reason,
        "nodes": nodes,
        "node_count": integer(raw.get("node_count")),
        "cpus": integer(raw.get("cpus")),
        "gpus": _job_gpus(raw, alloc, req),
        "memory_mb": memory_mb(alloc.get("mem") or req.get("mem")),
        "submit_time": timestamp(raw.get("submit_time")),
        "start_time": start,
        "end_time": end,
        "time_limit_s": limit_s,
        "elapsed_s": elapsed,
        "progress": round(elapsed / limit_s, 4)
        if state == "RUNNING" and elapsed is not None and limit_s
        else None,
        "priority": integer(raw.get("priority")),
    }
    exit_code = raw.get("exit_code")
    if isinstance(exit_code, dict):
        exit_code = exit_code.get("return_code")
    work_dir = text(raw.get("current_working_directory"))
    extra = {
        "command": text(raw.get("command")),
        "work_dir": work_dir,
        "stdout": _output_path(raw, "standard_output", "stdout_expanded", item, work_dir),
        "stderr": _output_path(raw, "standard_error", "stderr_expanded", item, work_dir),
        "tres_req": text(raw.get("tres_req_str")),
        "tres_alloc": text(raw.get("tres_alloc_str")),
        "dependency": text(raw.get("dependency")),
        "features": text(raw.get("features")),
        "reservation": text(raw.get("resv_name")),
        "submit_line": text(raw.get("submit_line")),
        "comment": text(raw.get("comment")),
        "exit_code": None if state in _UNFINISHED_JOB_STATES else integer(exit_code),
        "node_list": hostlist.expand(nodes),
    }
    return item, extra


# Partitions, reservations, QOS


def _empty_usage() -> dict[str, Any]:
    return {
        "nodes_by_state": dict.fromkeys(STATE_KEYS, 0),
        "cpus": {"total": 0, "alloc": 0},
        "gpus": {"total": 0, "alloc": 0},
        "jobs": {"running": 0, "pending": 0},
    }


def _partition_usage(
    nodes: list[dict[str, Any]], jobs: list[dict[str, Any]]
) -> dict[str, dict[str, Any]]:
    usage: dict[str, dict[str, Any]] = defaultdict(_empty_usage)
    for node in nodes:
        gpu_total = sum(g["total"] for g in node["gpus"])
        gpu_alloc = sum(g["alloc"] or 0 for g in node["gpus"])
        for name in node["partitions"]:
            u = usage[name]
            u["nodes_by_state"][node["state"]] += 1
            u["cpus"]["total"] += node["cpus"]["total"] or 0
            u["cpus"]["alloc"] += node["cpus"]["alloc"] or 0
            u["gpus"]["total"] += gpu_total
            u["gpus"]["alloc"] += gpu_alloc
    for job in jobs:
        key = {"RUNNING": "running", "PENDING": "pending"}.get(job["state"])
        if key:
            for name in str_list(job["partition"]):
                usage[name]["jobs"][key] += 1
    return usage


def normalize_partition(raw: dict[str, Any], usage: dict[str, Any]) -> dict[str, Any]:
    states = state_tokens(_path(raw, "partition", "state") or raw.get("state"))
    flags = raw.get("flags")
    nodes = raw.get("nodes")
    configured = nodes.get("configured") if isinstance(nodes, dict) else nodes
    return {
        "name": raw.get("name"),
        "state": states[0] if states else None,
        "default": "DEFAULT" in state_tokens(flags) if flags is not None else None,
        "nodes": text(configured),
        "node_count": integer(_path(raw, "nodes", "total")),
        "cpus_total": integer(_path(raw, "cpus", "total")),
        "max_time_s": minutes_to_s(_path(raw, "maximums", "time")),
        "default_time_s": minutes_to_s(_path(raw, "defaults", "time")),
        "qos": text(_path(raw, "qos", "assigned")),
        "allow_accounts": str_list(_path(raw, "accounts", "allowed")),
        "allow_qos": str_list(_path(raw, "qos", "allowed")),
        "tres": text(_path(raw, "tres", "configured")),
        "priority_tier": integer(_path(raw, "priority", "tier")),
        "usage": usage,
    }


def normalize_reservation(raw: dict[str, Any], now: int) -> dict[str, Any]:
    start, end = timestamp(raw.get("start_time")), timestamp(raw.get("end_time"))
    if start is not None and start > now:
        state = "upcoming"
    elif end is not None and end <= now:
        state = "past"
    else:
        state = "active"
    return {
        "name": raw.get("name"),
        "state": state,
        "start_time": start,
        "end_time": end,
        "nodes": text(raw.get("node_list")),
        "node_count": integer(raw.get("node_count")),
        "partition": text(raw.get("partition")),
        "users": str_list(raw.get("users")),
        "accounts": str_list(raw.get("accounts")),
        "flags": state_tokens(raw.get("flags")),
        "tres": text(raw.get("tres")),
    }


def _tres_list(value: list[Any]) -> str:
    items = []
    for tres in value:
        if isinstance(tres, dict) and (count := number(tres.get("count"))) is not None:
            name = tres.get("type", "")
            if tres.get("name"):
                name = f"{name}/{tres['name']}"
            items.append(f"{name}={count}")
    return ",".join(items)


def _limit(path: list[str], value: Any) -> tuple[str, Any] | None:
    """Name and value for one slurmdb limit, with the unit made explicit in the name.

    Wall clock limits are minutes in slurmdb and become seconds (``_s``); TRES-minute
    limits stay TRES-minutes (``_mins``); ``grace_time`` is already seconds.
    """
    if isinstance(value, list):
        tres = _tres_list(value)
        if not tres:
            return None
        if "minutes" in path:
            return "_".join(p for p in path if p != "minutes") + "_mins", tres
        return "_".join(path), tres
    n = number(value)
    if n is None:
        return None
    if "wall_clock" in path:
        return "_".join(path) + "_s", int(n * 60)
    if path[-1] == "grace_time":
        return "_".join(path) + "_s", n
    return "_".join(path), n


def flatten_limits(data: Any, path: tuple[str, ...] = ()) -> dict[str, Any]:
    """Flatten nested slurmdb limits into ``{"max_jobs_per_user": 10, ...}``.

    Unset and infinite values are dropped, TRES lists become ``cpu=10,gres/gpu=2``.
    """
    limits: dict[str, Any] = {}
    if not isinstance(data, dict):
        return limits
    for key, value in data.items():
        if isinstance(value, dict) and "number" not in value:
            limits.update(flatten_limits(value, (*path, key)))
        elif item := _limit([*path, key], value):
            limits[item[0]] = item[1]
    return limits


def normalize_qos(raw: dict[str, Any]) -> dict[str, Any]:
    preempt = raw.get("preempt") if isinstance(raw.get("preempt"), dict) else {}
    modes = state_tokens(preempt.get("mode"))
    limits = flatten_limits(raw.get("limits"))
    return {
        "name": raw.get("name"),
        "description": text(raw.get("description")),
        "priority": integer(raw.get("priority")),
        "flags": str_list(raw.get("flags")),
        "preempt": str_list(preempt.get("list")),
        "preempt_mode": ",".join(modes) or None,
        "max_wall_s": limits.get("max_wall_clock_per_job_s"),
        "limits": limits,
        "usage_factor": number(raw.get("usage_factor")),
    }


# Accounts


UNKNOWN_ACCOUNT = "(unknown)"


def _empty_live() -> dict[str, int]:
    return {"running_jobs": 0, "pending_jobs": 0, "cpus": 0, "gpus": 0}


def account_tree(
    accounts: list[dict[str, Any]],
    associations: list[dict[str, Any]],
    jobs: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Account hierarchy from slurmdb associations, rooted at ``root``.

    ``live`` counts running/pending jobs, CPUs and GPUs of running jobs over each subtree.
    Jobs whose account is not in slurmdb are counted under an extra top-level
    ``(unknown)`` node (one child per missing account), so the totals of all top-level
    nodes always add up to the cluster's job counts.
    """
    info = {a.get("name"): a for a in accounts if a.get("name")}
    parent: dict[str, str | None] = {}
    limits: dict[str, dict[str, Any]] = {}
    users: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)
    for assoc in associations:
        account = assoc.get("account")
        if not account:
            continue
        user = text(assoc.get("user"))
        if user:
            users[account].setdefault(
                user,
                {
                    "name": user,
                    "default_qos": text(_path(assoc, "default", "qos")),
                    "limits": flatten_limits(assoc.get("max")),
                },
            )
        elif account not in parent or parent[account] is None:
            parent[account] = text(assoc.get("parent_account"))
            limits[account] = flatten_limits(assoc.get("max"))
    names = set(info) | set(parent)
    if not names:
        return []
    names.add("root")

    # Keyed by account name, or (UNKNOWN_ACCOUNT, name) for accounts missing from slurmdb.
    live: dict[str | tuple[str, str | None], dict[str, int]] = defaultdict(_empty_live)
    for job in jobs:
        own = live[job["account"] if job["account"] in names else (UNKNOWN_ACCOUNT, job["account"])]
        if job["state"] == "RUNNING":
            own["running_jobs"] += 1
            own["cpus"] += job["cpus"] or 0
            own["gpus"] += job["gpus"] or 0
        elif job["state"] == "PENDING":
            own["pending_jobs"] += 1

    # Accounts whose parent is unknown, or that sit in a parent cycle, hang off root.
    effective_parent: dict[str, str | None] = {"root": None}
    for name in names - {"root"}:
        chain, up = {name}, parent.get(name)
        while up in names and up != "root" and up not in chain:
            chain.add(up)
            up = parent.get(up)
        up = parent.get(name) if up not in chain else None
        effective_parent[name] = up if up in names else "root"
    children: dict[str, list[str]] = defaultdict(list)
    for name in sorted(names - {"root"}):
        children[str(effective_parent[name])].append(name)

    def node(
        name: str, parent_name: str | None, kids: list[dict[str, Any]], own: dict[str, int]
    ) -> dict[str, Any]:
        total = dict(own)
        for kid in kids:
            for key in total:
                total[key] += kid["live"][key]
        acct = info.get(name, {})
        return {
            "name": name,
            "description": text(acct.get("description")),
            "organization": text(acct.get("organization")),
            "parent": parent_name,
            "children": kids,
            "users": sorted(users[name].values(), key=lambda u: u["name"]),
            "limits": limits.get(name, {}),
            "live": total,
        }

    def build(name: str) -> dict[str, Any]:
        kids = [build(c) for c in children[name]]
        return node(name, effective_parent[name], kids, live[name])

    tree = [build("root")]
    # Jobs charged to accounts missing from slurmdb are kept under a synthetic top-level node.
    missing = sorted((k for k in live if isinstance(k, tuple)), key=lambda k: str(k[1] or ""))
    if missing:
        kids = [node(str(k[1]), UNKNOWN_ACCOUNT, [], live[k]) for k in missing if k[1]]
        own = live.get((UNKNOWN_ACCOUNT, None), _empty_live())
        tree.append(node(UNKNOWN_ACCOUNT, None, kids, own))
    return tree


# Whole cluster


def _running_jobs_by_node(raw_jobs: list[dict[str, Any]]) -> dict[str, list[int]]:
    by_node: dict[str, list[int]] = defaultdict(list)
    for job in raw_jobs:
        if "RUNNING" not in state_tokens(job.get("job_state")):
            continue
        job_id = integer(job.get("job_id"))
        if job_id is None:
            continue
        try:
            names = hostlist.expand(text(job.get("nodes")))
        except ValueError:
            continue
        for name in names:
            by_node[name].append(job_id)
    return by_node


def cluster_summary(nodes: list[dict[str, Any]], jobs: list[dict[str, Any]]) -> dict[str, Any]:
    by_state = dict.fromkeys(STATE_KEYS, 0)
    cpus = {"total": 0, "alloc": 0}
    memory = {"total": 0, "alloc": 0}
    gpus: dict[str, Any] = {"total": 0, "alloc": 0, "by_model": {}}
    for node in nodes:
        by_state[node["state"]] += 1
        cpus["total"] += node["cpus"]["total"] or 0
        cpus["alloc"] += node["cpus"]["alloc"] or 0
        memory["total"] += node["memory_mb"]["total"] or 0
        memory["alloc"] += node["memory_mb"]["alloc"] or 0
        for gpu in node["gpus"]:
            model = gpus["by_model"].setdefault(gpu["model"], {"total": 0, "alloc": 0})
            for target in (gpus, model):
                target["total"] += gpu["total"]
                target["alloc"] += gpu["alloc"] or 0
    job_counts = {"running": 0, "pending": 0, "other": 0}
    for job in jobs:
        job_counts[{"RUNNING": "running", "PENDING": "pending"}.get(job["state"], "other")] += 1
    return {
        "nodes": {"total": len(nodes), "by_state": by_state},
        "cpus": cpus,
        "memory_mb": memory,
        "gpus": gpus,
        "jobs": job_counts,
    }


@dataclass(frozen=True)
class ClusterData:
    nodes: list[dict[str, Any]]
    node_extra: dict[str, dict[str, Any]]
    jobs: list[dict[str, Any]]
    job_extra: dict[int, dict[str, Any]]
    partitions: list[dict[str, Any]]
    reservations: list[dict[str, Any]]
    qos: list[dict[str, Any]]
    accounts: list[dict[str, Any]]
    summary: dict[str, Any]


def _items(payload: dict[str, Any] | None, key: str) -> list[dict[str, Any]]:
    items = (payload or {}).get(key)
    return [i for i in items if isinstance(i, dict)] if isinstance(items, list) else []


def normalize_cluster(
    raw: dict[str, dict[str, Any] | None],
    now: int,
    gpu_models: Mapping[str, str] | None = None,
) -> ClusterData:
    """Normalise one poll worth of slurmrestd responses, keyed by endpoint name.

    ``gpu_models`` maps node features to model names for GPUs Slurm reports untyped.
    """
    raw_jobs = _items(raw.get("jobs"), "jobs")
    running = _running_jobs_by_node(raw_jobs)

    nodes, node_extra = [], {}
    for raw_node in _items(raw.get("nodes"), "nodes"):
        jobs_on_node = running.get(raw_node.get("name", ""), [])
        item, extra = normalize_node(raw_node, jobs_on_node, gpu_models)
        nodes.append(item)
        node_extra[item["name"]] = extra

    jobs, job_extra = [], {}
    for raw_job in raw_jobs:
        item, extra = normalize_job(raw_job, now)
        jobs.append(item)
        job_extra[item["id"]] = extra

    usage = _partition_usage(nodes, jobs)
    return ClusterData(
        nodes=nodes,
        node_extra=node_extra,
        jobs=jobs,
        job_extra=job_extra,
        partitions=[
            normalize_partition(p, usage.get(p.get("name", ""), _empty_usage()))
            for p in _items(raw.get("partitions"), "partitions")
        ],
        reservations=[
            normalize_reservation(r, now) for r in _items(raw.get("reservations"), "reservations")
        ],
        qos=[normalize_qos(q) for q in _items(raw.get("qos"), "qos")],
        accounts=account_tree(
            _items(raw.get("accounts"), "accounts"),
            _items(raw.get("associations"), "associations"),
            jobs,
        ),
        summary=cluster_summary(nodes, jobs),
    )
