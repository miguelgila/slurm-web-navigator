"""Physical or network layout of a cluster, shaped as the ``/topology`` payload.

Sources: a custom layout YAML, a Slurm topology.conf (tree or block plugin), or groups
inferred from node names. Nodes not placed anywhere end up in an ``unassigned`` group.
"""

import logging
import re
import shlex
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from swn import hostlist
from swn.config import TopologyConfig

log = logging.getLogger(__name__)

Group = dict[str, Any]
INFERRED_GROUP_SIZE = 64
_NAME_NUMBER = re.compile(r"^(.*?)(\d+)$")


class TopologyError(ValueError):
    pass


@dataclass(frozen=True)
class Layout:
    """A tree of groups whose leaves carry hostlist expressions."""

    source: str
    levels: list[str]
    tree: list[dict[str, Any]]


# Custom layout YAML


def parse_layout(data: Any, where: str = "layout") -> Layout:
    if not isinstance(data, dict):
        raise TopologyError(f"{where}: expected a mapping with 'levels' and 'tree'")
    levels = data.get("levels") or []
    if not isinstance(levels, list) or not all(isinstance(level, str) for level in levels):
        raise TopologyError(f"{where}.levels: expected a list of names")

    def group(raw: Any, path: str, depth: int) -> dict[str, Any]:
        if not isinstance(raw, dict) or not isinstance(raw.get("name"), str):
            raise TopologyError(f"{path}: each entry needs a 'name'")
        children = raw.get("children") or []
        if not isinstance(children, list):
            raise TopologyError(f"{path}.children: expected a list")
        nodes = raw.get("nodes")
        if nodes is not None and not isinstance(nodes, str):
            raise TopologyError(f"{path}.nodes: expected a hostlist string")
        try:
            hostlist.expand(nodes)
        except ValueError as err:
            raise TopologyError(f"{path}.nodes: {err}") from err
        return {
            "name": raw["name"],
            "kind": levels[depth] if depth < len(levels) else "group",
            "children": [group(c, f"{path}.{raw['name']}", depth + 1) for c in children],
            "nodes": nodes,
        }

    tree = data.get("tree")
    if not isinstance(tree, list):
        raise TopologyError(f"{where}.tree: expected a list")
    groups = [group(g, f"{where}.tree", 0) for g in tree]
    _warn_duplicates(groups, where)
    return Layout("layout", levels, groups)


# topology.conf


def parse_topology_conf(text: str) -> Layout:
    """Parse a tree (``SwitchName=``) or block (``BlockName=``) topology.conf."""
    switches: dict[str, dict[str, str]] = {}
    blocks: dict[str, str] = {}
    for lineno, line in enumerate(text.replace("\\\n", " ").splitlines(), 1):
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        try:
            pairs = dict(item.split("=", 1) for item in shlex.split(line) if "=" in item)
        except ValueError as err:
            raise TopologyError(f"topology.conf line {lineno}: {err}") from err
        pairs = {k.lower(): v for k, v in pairs.items()}
        if "switchname" in pairs:
            switches[pairs["switchname"]] = pairs
        elif "blockname" in pairs:
            blocks[pairs["blockname"]] = pairs.get("nodes", "")
        elif "blocksizes" not in pairs:
            raise TopologyError(f"topology.conf line {lineno}: unsupported line {line!r}")
    if blocks:
        return Layout(
            "file",
            ["block"],
            [{"name": n, "kind": "block", "children": [], "nodes": v} for n, v in blocks.items()],
        )
    return _switch_tree(switches)


def _switch_tree(switches: dict[str, dict[str, str]]) -> Layout:
    """Nested switch groups, each switch and node appearing exactly once.

    In a fat tree several upper switches connect the same lower switches. Such parents
    are merged into one group named by their hostlist (``core[1-2]``), repeatedly, so
    every group ends up with at most one parent. Levels follow Slurm's numbering, with
    leaf switches at level 0.
    """
    order = list(switches)
    group_of = {name: name for name in order}

    def find(name: str) -> str:
        while group_of[name] != name:
            name = group_of[name]
        return name

    links = [(p, c) for p in order for c in hostlist.expand(switches[p].get("switches"))]
    links = [(p, c) for p, c in links if c in switches]
    merged = True
    while merged:
        merged = False
        parents: dict[str, list[str]] = {}
        for p, c in links:
            gp, gc = find(p), find(c)
            if gp != gc and gp not in parents.setdefault(gc, []):
                parents[gc].append(gp)
        for ps in parents.values():
            for other in ps[1:]:
                if find(other) != find(ps[0]):
                    group_of[find(other)] = find(ps[0])
                    merged = True

    members: dict[str, list[str]] = {}
    for name in order:
        members.setdefault(find(name), []).append(name)
    children: dict[str, list[str]] = {g: [] for g in members}
    has_parent: set[str] = set()
    for p, c in links:
        gp, gc = find(p), find(c)
        if gp != gc and gc not in children[gp]:
            children[gp].append(gc)
            has_parent.add(gc)

    # Spanning forest: roots first; a cycle (no root reaches it) is broken at its first
    # switch in file order, which becomes an extra root.
    roots = [g for g in members if g not in has_parent]
    tree_children: dict[str, list[str]] = {}

    def walk(group: str) -> None:
        tree_children[group] = []
        for child in children[group]:
            if child not in tree_children:
                tree_children[group].append(child)
                walk(child)

    tops = []
    for group in [*roots, *members]:
        if group not in tree_children:
            if group not in roots:
                log.warning("topology.conf: switch cycle through %s, broken there", group)
            tops.append(group)
            walk(group)

    # Levels as in `scontrol show topology`: leaf switches are level 0, a parent is one
    # above its highest child.
    height: dict[str, int] = {}

    def measure(group: str) -> int:
        height[group] = 1 + max((measure(c) for c in tree_children[group]), default=-1)
        return height[group]

    top_level = max((measure(g) for g in tops), default=-1)
    levels = [f"switch L{n}" for n in range(top_level, -1, -1)]

    def build(group: str) -> dict[str, Any]:
        names = members[group]
        nodes = [switches[n].get("nodes") for n in names if switches[n].get("nodes")]
        return {
            "name": names[0] if len(names) == 1 else hostlist.compress(names),
            "kind": f"switch L{height[group]}",
            "children": [build(c) for c in tree_children[group]],
            "nodes": ",".join(nodes) or None,
        }

    tree = [build(g) for g in tops]
    _warn_duplicates(tree, "topology.conf")
    return Layout("file", levels, tree)


def _warn_duplicates(tree: list[dict[str, Any]], source: str) -> None:
    """Log nodes listed in more than one place; they are shown at the first one."""
    seen: set[str] = set()
    duplicates: list[str] = []

    def visit(group: dict[str, Any]) -> None:
        for name in hostlist.expand(group.get("nodes")):
            if name in seen:
                duplicates.append(name)
            seen.add(name)
        for child in group["children"]:
            visit(child)

    for group in tree:
        visit(group)
    if duplicates:
        log.warning(
            "%s: %d node(s) listed more than once, shown at the first place only: %s",
            source,
            len(set(duplicates)),
            hostlist.compress(duplicates),
        )


# Inferred from names


def infer_layout(names: Iterable[str]) -> Layout:
    """Group nodes by name prefix, then into aligned numeric ranges of 64."""
    buckets: dict[str, dict[int, list[str]]] = {}
    for name in names:
        match = _NAME_NUMBER.match(name)
        if match:
            prefix, bucket = match.group(1), int(match.group(2)) // INFERRED_GROUP_SIZE
        else:
            prefix, bucket = name, 0
        buckets.setdefault(prefix, {}).setdefault(bucket, []).append(name)
    tree = []
    for prefix in sorted(buckets):
        groups = [
            {"name": compressed, "kind": "group", "children": [], "nodes": compressed}
            for _, members in sorted(buckets[prefix].items())
            if (compressed := hostlist.compress(members))
        ]
        tree.append({"name": prefix, "kind": "prefix", "children": groups, "nodes": None})
    return Layout("inferred", ["prefix", "group"], tree)


# Resolution against the current node list


def resolve(layout: Layout | None, names: list[str]) -> dict[str, Any]:
    """Build the ``/topology`` payload for the given node names.

    Hostlists are expanded and filtered to known nodes; anything left over goes to
    ``unassigned``. An inferred layout is rebuilt from the names on every call.
    """
    if layout is None:
        return {"source": "none", "levels": [], "tree": []}
    if layout.source == "inferred":
        layout = infer_layout(names)
    known = set(names)
    placed: set[str] = set()

    def place(group: dict[str, Any]) -> Group:
        # A node listed twice (two switches, or twice in a layout) is shown once.
        expanded = dict.fromkeys(hostlist.expand(group.get("nodes")))
        members = [n for n in expanded if n in known and n not in placed]
        placed.update(members)
        result: Group = {
            "name": group["name"],
            "kind": group["kind"],
            "children": [place(c) for c in group["children"]],
        }
        if members or not group["children"]:
            result["nodes"] = members
        return result

    tree = [place(g) for g in layout.tree]
    leftover = [n for n in names if n not in placed]
    if leftover:
        tree.append({"name": "unassigned", "kind": "unassigned", "children": [], "nodes": leftover})
    return {"source": layout.source, "levels": layout.levels, "tree": tree}


def load_layout(cfg: TopologyConfig) -> Layout | None:
    """Load the configured topology source. ``None`` means no topology at all."""
    source = cfg.source
    if source == "auto":
        source = "layout" if cfg.layout_file else "file" if cfg.file else "inferred"
    if source == "none":
        return None
    if source == "inferred":
        return Layout("inferred", ["prefix", "group"], [])
    path = cfg.layout_file if source == "layout" else cfg.file
    try:
        text = Path(str(path)).read_text()
    except OSError as err:
        raise TopologyError(f"cannot read topology source {path}: {err.strerror}") from err
    if source == "file":
        return parse_topology_conf(text)
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as err:
        raise TopologyError(f"{path}: invalid YAML: {err}") from err
    return parse_layout(data, str(path))
