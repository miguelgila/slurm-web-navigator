import logging
import re
from pathlib import Path

import pytest

from swn import hostlist
from swn.config import TopologyConfig
from swn.topology import (
    TopologyError,
    infer_layout,
    load_layout,
    parse_layout,
    parse_topology_conf,
    resolve,
)

NAMES = [f"nid{i:06d}" for i in range(1000, 1010)]

TREE_CONF = """
# fat tree
SwitchName=s1 Nodes=nid[001000-001003] LinkSpeed=100
SwitchName=s2 Nodes=nid[001004-001007]
SwitchName=s3 Nodes=nid001008 \\
  LinkSpeed=100
SwitchName=spine Switches=s[1-2]
SwitchName=top Switches=spine,s3
"""

BLOCK_CONF = """
BlockName=b1 Nodes=nid[001000-001003]
BlockName=b2 Nodes=nid[001004-001007]
BlockSizes=4,8
"""


def test_tree_topology():
    topo = resolve(parse_topology_conf(TREE_CONF), NAMES)
    assert topo["source"] == "file"
    assert topo["levels"] == ["switch L2", "switch L1", "switch L0"]
    (top, unassigned) = topo["tree"]
    assert top["name"] == "top" and top["kind"] == "switch L2"
    spine, s3 = top["children"]
    assert spine["kind"] == "switch L1"
    assert [c["name"] for c in spine["children"]] == ["s1", "s2"]
    assert spine["children"][0]["nodes"] == NAMES[:4]
    assert "nodes" not in spine
    assert s3["nodes"] == ["nid001008"]
    assert unassigned == {
        "name": "unassigned",
        "kind": "unassigned",
        "children": [],
        "nodes": ["nid001009"],
    }


def _all(groups):
    for group in groups:
        yield group
        yield from _all(group["children"])


def _node_count(topo):
    nodes = [n for g in _all(topo["tree"]) for n in g.get("nodes", [])]
    assert len(nodes) == len(set(nodes)), "a node appears twice"
    return len(nodes)


FAT_TREE = """
SwitchName=leaf1 Nodes=n[01-04]
SwitchName=leaf2 Nodes=n[05-08]
SwitchName=leaf3 Nodes=n[09-12]
SwitchName=leaf4 Nodes=n[13-16]
SwitchName=core1 Switches=leaf[1-4]
SwitchName=core2 Switches=leaf[1-4]
"""


def test_fat_tree_merges_shared_parents():
    names = [f"n{i:02d}" for i in range(1, 17)]
    topo = resolve(parse_topology_conf(FAT_TREE), names)
    assert topo["levels"] == ["switch L1", "switch L0"]
    (core,) = topo["tree"]
    assert core["name"] == "core[1-2]" and core["kind"] == "switch L1"
    assert [leaf["name"] for leaf in core["children"]] == ["leaf1", "leaf2", "leaf3", "leaf4"]
    assert core["children"][0]["nodes"] == names[:4]
    assert _node_count(topo) == 16
    assert [g["name"] for g in _all(topo["tree"])].count("leaf1") == 1


def test_partially_shared_parents_and_three_levels():
    conf = """
SwitchName=l1 Nodes=a[1-2]
SwitchName=l2 Nodes=a[3-4]
SwitchName=l3 Nodes=a[5-6]
SwitchName=s1 Switches=l[1-2]
SwitchName=s2 Switches=l[2-3]
SwitchName=s3 Switches=l3
SwitchName=top1 Switches=s1
SwitchName=top2 Switches=s3
"""
    names = [f"a{i}" for i in range(1, 7)]
    topo = resolve(parse_topology_conf(conf), names)
    assert topo["levels"] == ["switch L2", "switch L1", "switch L0"]
    (top,) = topo["tree"]
    assert top["name"] == "top[1-2]"
    (spines,) = top["children"]
    assert spines["name"] == "s[1-3]"
    assert [c["name"] for c in spines["children"]] == ["l1", "l2", "l3"]
    assert _node_count(topo) == 6 and "unassigned" not in {g["name"] for g in topo["tree"]}


def test_switch_cycle_and_duplicate_nodes(caplog):
    conf = """
SwitchName=a Switches=b Nodes=n[1-2]
SwitchName=b Switches=a Nodes=n[2-3]
SwitchName=c Nodes=n[3-4]
"""
    names = ["n1", "n2", "n3", "n4", "n5"]
    with caplog.at_level(logging.WARNING):
        topo = resolve(parse_topology_conf(conf), names)
    assert "switch cycle through a" in caplog.text
    assert "2 node(s) listed more than once" in caplog.text and "n[2-3]" in caplog.text
    tree = topo["tree"]
    assert [g["name"] for g in tree] == ["c", "a", "unassigned"]
    assert tree[1]["children"][0]["name"] == "b"
    assert _node_count(topo) == 5
    assert tree[-1]["nodes"] == ["n5"]


def test_dev_topology_conf():
    path = Path(__file__).resolve().parents[2] / "dev" / "slurm" / "etc" / "topology.conf"
    if not path.is_file():
        pytest.skip(f"{path} not found")
    layout = parse_topology_conf(path.read_text())
    names = [n for g in layout.tree for c in g["children"] for n in hostlist.expand(c["nodes"])]
    topo = resolve(layout, names)
    assert topo["levels"] == ["switch L1", "switch L0"]
    assert [g["name"] for g in topo["tree"]] == ["spine-cpu", "spine-gpu"]
    assert sum(len(g["children"]) for g in topo["tree"]) == 9
    assert _node_count(topo) == len(names) == len(set(names))


def test_layout_lists_node_twice(caplog):
    with caplog.at_level(logging.WARNING):
        layout = parse_layout(
            {
                "levels": ["rack"],
                "tree": [{"name": "r1", "nodes": "n[1-2]"}, {"name": "r2", "nodes": "n[2-3]"}],
            }
        )
    assert "1 node(s) listed more than once" in caplog.text
    topo = resolve(layout, ["n1", "n2", "n3"])
    assert [g["nodes"] for g in topo["tree"]] == [["n1", "n2"], ["n3"]]


def test_levels_match_scontrol_show_topology():
    capture = Path(__file__).resolve().parents[2] / "fixtures" / "slurmrestd" / "25.11.9"
    conf, shown = capture / "topology.conf", capture / "scontrol-show-topology.txt"
    if not (conf.is_file() and shown.is_file()):
        pytest.skip("no topology capture")
    expected = dict(re.findall(r"SwitchName=(\S+) Level=(\d+)", shown.read_text()))
    topo = resolve(parse_topology_conf(conf.read_text()), [])
    kinds = {g["name"]: g["kind"] for g in _all(topo["tree"])}
    assert kinds == {name: f"switch L{level}" for name, level in expected.items()}


def test_unbalanced_tree_levels_follow_height():
    conf = """
SwitchName=leaf1 Nodes=a1
SwitchName=leaf2 Nodes=a2
SwitchName=agg Switches=leaf1
SwitchName=top Switches=agg,leaf2
"""
    topo = resolve(parse_topology_conf(conf), ["a1", "a2"])
    assert topo["levels"] == ["switch L2", "switch L1", "switch L0"]
    kinds = {g["name"]: g["kind"] for g in _all(topo["tree"])}
    assert kinds == {
        "top": "switch L2",
        "agg": "switch L1",
        "leaf1": "switch L0",
        "leaf2": "switch L0",
    }


def test_block_topology():
    topo = resolve(parse_topology_conf(BLOCK_CONF), NAMES)
    assert topo["levels"] == ["block"]
    assert [g["name"] for g in topo["tree"]] == ["b1", "b2", "unassigned"]
    assert topo["tree"][1]["nodes"] == NAMES[4:8]
    assert topo["tree"][2]["nodes"] == NAMES[8:]


def test_topology_conf_rejects_unknown_lines():
    with pytest.raises(TopologyError, match="line 1"):
        parse_topology_conf("NodeName=foo\n")


def test_layout_file():
    layout = parse_layout(
        {
            "levels": ["datacenter", "island", "rack"],
            "tree": [
                {
                    "name": "Lugano",
                    "children": [
                        {
                            "name": "island-a",
                            "children": [
                                {"name": "rack-01", "nodes": "nid[001000-001004]"},
                                {"name": "rack-02", "nodes": "nid[001005-001006,009999]"},
                            ],
                        }
                    ],
                }
            ],
        }
    )
    topo = resolve(layout, NAMES)
    assert topo["source"] == "layout"
    assert topo["levels"] == ["datacenter", "island", "rack"]
    dc = topo["tree"][0]
    assert dc["kind"] == "datacenter"
    racks = dc["children"][0]["children"]
    assert [r["kind"] for r in racks] == ["rack", "rack"]
    assert racks[1]["nodes"] == ["nid001005", "nid001006"]  # unknown nodes dropped
    assert topo["tree"][-1]["nodes"] == NAMES[7:]


@pytest.mark.parametrize(
    "data",
    [
        [],
        {"levels": "rack", "tree": []},
        {"levels": [], "tree": [{"nodes": "n1"}]},
        {"levels": [], "tree": [{"name": "r", "nodes": "n[1-"}]},
        {"levels": [], "tree": [{"name": "r", "children": "x"}]},
        {"levels": []},
    ],
)
def test_layout_validation(data):
    with pytest.raises(TopologyError):
        parse_layout(data)


def test_inferred_layout():
    names = [f"nid{i:06d}" for i in range(60, 140)] + ["login1", "login2", "mgmt"]
    topo = resolve(infer_layout(names), names)
    assert topo["source"] == "inferred"
    assert topo["levels"] == ["prefix", "group"]
    by_prefix = {g["name"]: g for g in topo["tree"]}
    assert set(by_prefix) == {"nid", "login", "mgmt"}
    groups = by_prefix["nid"]["children"]
    assert [g["name"] for g in groups] == [
        "nid[000060-000063]",
        "nid[000064-000127]",
        "nid[000128-000139]",
    ]
    assert len(groups[1]["nodes"]) == 64
    assert by_prefix["login"]["children"][0]["nodes"] == ["login1", "login2"]
    assert all(g["name"] != "unassigned" for g in topo["tree"])


def test_resolve_none():
    assert resolve(None, NAMES) == {"source": "none", "levels": [], "tree": []}


def test_load_layout_sources(tmp_path):
    conf = tmp_path / "topology.conf"
    conf.write_text(BLOCK_CONF)
    layout_file = tmp_path / "layout.yaml"
    layout_file.write_text("levels: [rack]\ntree:\n  - {name: r1, nodes: 'nid[001000-001001]'}\n")
    assert load_layout(TopologyConfig()).source == "inferred"
    assert load_layout(TopologyConfig(source="none")) is None
    assert load_layout(TopologyConfig(file=str(conf))).source == "file"
    both = TopologyConfig(file=str(conf), layout_file=str(layout_file))
    assert load_layout(both).source == "layout"
    assert load_layout(TopologyConfig(source="file", file=str(conf))).levels == ["block"]
    with pytest.raises(TopologyError, match="cannot read"):
        load_layout(TopologyConfig(source="file", file=str(tmp_path / "missing")))
    layout_file.write_text("levels: [\n")
    with pytest.raises(TopologyError, match="invalid YAML"):
        load_layout(TopologyConfig(layout_file=str(layout_file)))
