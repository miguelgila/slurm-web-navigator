import { describe, expect, it } from "vitest";
import type { Node } from "../api/types";
import {
  DEFAULT_CELL,
  EMPTY_NODE_FILTER,
  filterNodes,
  legendEntries,
  legendKey,
  nodeFacets,
  nodePredicate,
  nodesStateParams,
  readNodesState,
  type NodeFilter,
  type NodesViewState,
} from "./nodes";

function node(name: string, over: Partial<Node> = {}): Node {
  return {
    name,
    state: "idle",
    flags: [],
    reason: null,
    partitions: ["normal"],
    features: [],
    cpus: { total: 64, alloc: 0 },
    memory_mb: { total: 256_000, alloc: 0, free: null },
    gpus: [],
    cpu_load: null,
    jobs: [],
    ...over,
  };
}

function filter(over: Partial<NodeFilter> = {}): NodeFilter {
  return { ...EMPTY_NODE_FILTER, ...over };
}

const gpu = (total: number, alloc: number, model = "gh200") => [{ model, total, alloc }];

describe("legendKey", () => {
  it("uses the state in state mode", () => {
    expect(legendKey(node("a", { state: "mixed" }), "state")).toBe("mixed");
  });

  it("uses the first partition or none in partition mode", () => {
    expect(legendKey(node("a", { partitions: ["debug", "normal"] }), "partition")).toBe("debug");
    expect(legendKey(node("a", { partitions: [] }), "partition")).toBe("none");
  });

  it("buckets cpu use", () => {
    expect(legendKey(node("a", { cpus: { total: 64, alloc: 0 } }), "cpu")).toBe("u0");
    expect(legendKey(node("a", { cpus: { total: 64, alloc: 16 } }), "cpu")).toBe("u1");
    expect(legendKey(node("a", { cpus: { total: 64, alloc: 32 } }), "cpu")).toBe("u2");
    expect(legendKey(node("a", { cpus: { total: 64, alloc: 64 } }), "cpu")).toBe("u4");
  });

  it("buckets memory use", () => {
    expect(legendKey(node("a", { memory_mb: { total: 1000, alloc: 600, free: null } }), "mem")).toBe("u3");
  });

  it("marks unavailable nodes as na in usage modes", () => {
    for (const state of ["down", "drained", "maint", "unknown"] as const) {
      const n = node("a", { state, cpus: { total: 64, alloc: 64 }, gpus: gpu(4, 0) });
      expect(legendKey(n, "cpu")).toBe("na");
      expect(legendKey(n, "mem")).toBe("na");
      expect(legendKey(n, "gpu")).toBe("na");
    }
    // Draining nodes still run work, so they are bucketed.
    expect(legendKey(node("a", { state: "draining", cpus: { total: 64, alloc: 64 } }), "cpu")).toBe("u4");
  });

  it("buckets gpu use and reports none for nodes without GPUs", () => {
    expect(legendKey(node("a", { gpus: gpu(4, 4) }), "gpu")).toBe("u4");
    expect(legendKey(node("a", { gpus: gpu(4, 1) }), "gpu")).toBe("u1");
    expect(legendKey(node("a", { gpus: [] }), "gpu")).toBe("none");
    expect(legendKey(node("a", { state: "down", gpus: [] }), "gpu")).toBe("none");
  });

  it("sums several GPU models", () => {
    const n = node("a", {
      gpus: [
        { model: "a100", total: 2, alloc: 2 },
        { model: "h100", total: 2, alloc: 0 },
      ],
    });
    expect(legendKey(n, "gpu")).toBe("u2");
  });
});

describe("legendEntries", () => {
  const nodes = [
    node("a", { state: "idle" }),
    node("b", { state: "idle" }),
    node("c", { state: "down", partitions: ["debug"] }),
    node("d", { state: "mixed", partitions: [], cpus: { total: 10, alloc: 10 } }),
  ];

  it("lists every state in state mode, including empty ones", () => {
    const e = legendEntries(nodes, "state", []);
    expect(e).toHaveLength(10);
    expect(e.find((x) => x.key === "idle")?.count).toBe(2);
    expect(e.find((x) => x.key === "down")?.count).toBe(1);
    expect(e.find((x) => x.key === "planned")?.count).toBe(0);
  });

  it("lists partitions in the given order plus none, without empty entries", () => {
    const e = legendEntries(nodes, "partition", ["normal", "debug", "empty"]);
    expect(e.map((x) => [x.key, x.count])).toEqual([
      ["normal", 2],
      ["debug", 1],
      ["none", 1],
    ]);
    expect(e.at(-1)?.label).toBe("no partition");
  });

  it("lists usage buckets then unavailable", () => {
    const e = legendEntries(nodes, "cpu", []);
    expect(e.map((x) => [x.key, x.count])).toEqual([
      ["u0", 2],
      ["u4", 1],
      ["na", 1],
    ]);
    expect(e.find((x) => x.key === "na")?.label).toBe("unavailable");
  });

  it("adds the no GPUs entry in gpu mode", () => {
    const e = legendEntries([...nodes, node("g", { gpus: gpu(4, 2) })], "gpu", []);
    expect(e.map((x) => [x.key, x.count])).toEqual([
      ["u2", 1],
      ["none", 4],
    ]);
    expect(e.find((x) => x.key === "none")?.label).toBe("no GPUs");
  });
});

describe("nodePredicate / filterNodes", () => {
  const nodes = [
    node("nid001", { state: "idle", partitions: ["normal"], features: ["gh200"], gpus: gpu(4, 0) }),
    node("nid002", { state: "allocated", partitions: ["normal"], features: ["gh200"], gpus: gpu(4, 4) }),
    node("nid003", { state: "draining", partitions: ["normal"], gpus: gpu(4, 1) }),
    node("nid004", { state: "down", partitions: ["debug"], gpus: gpu(4, 0) }),
    node("nid005", { state: "mixed", partitions: ["debug", "normal"], gpus: gpu(2, 1, "a100") }),
    node("login01", { state: "idle", partitions: [], flags: ["maint_soon"] }),
  ];
  const names = (f: Partial<NodeFilter>, mode: Parameters<typeof filterNodes>[2] = "state") =>
    filterNodes(nodes, filter(f), mode).map((n) => n.name);

  it("returns a copy of everything without a filter", () => {
    const out = filterNodes(nodes, EMPTY_NODE_FILTER, "state");
    expect(out).toEqual(nodes);
    expect(out).not.toBe(nodes);
  });

  it("matches names by substring, glob and hostlist", () => {
    expect(names({ q: "login" })).toEqual(["login01"]);
    expect(names({ q: "nid00?" })).toHaveLength(5);
    expect(names({ q: "nid[001-002]" })).toEqual(["nid001", "nid002"]);
  });

  it("matches state, feature, gpu model and flag words", () => {
    expect(names({ q: "down" })).toEqual(["nid004"]);
    expect(names({ q: "DRAINING" })).toEqual(["nid003"]);
    expect(names({ q: "gh200" })).toEqual(["nid001", "nid002", "nid003", "nid004"]);
    expect(names({ q: "a100" })).toEqual(["nid005"]);
    expect(names({ q: "debug" })).toEqual(["nid004", "nid005"]);
    expect(names({ q: "maint_soon" })).toEqual(["login01"]);
  });

  it("requires every word when the query is not a name", () => {
    expect(names({ q: "idle gh200" })).toEqual(["nid001"]);
    expect(names({ q: "nothing-here" })).toEqual([]);
  });

  it("filters by partition, feature and gpu model", () => {
    expect(names({ partition: "debug" })).toEqual(["nid004", "nid005"]);
    expect(names({ feature: "gh200" })).toEqual(["nid001", "nid002"]);
    expect(names({ gpuModel: "a100" })).toEqual(["nid005"]);
  });

  it("only counts free GPUs on nodes that can take work", () => {
    // nid002 is full, nid003 is draining, nid004 is down, login01 has none.
    expect(names({ freeGpu: true })).toEqual(["nid001", "nid005"]);
  });

  it("applies the legend selection of the current colour mode", () => {
    expect(names({ legend: ["idle", "down"] })).toEqual(["nid001", "nid004", "login01"]);
    expect(names({ legend: ["none"] }, "gpu")).toEqual(["login01"]);
    expect(names({ legend: ["na"] }, "cpu")).toEqual(["nid004"]);
  });

  it("ANDs the structured filters together", () => {
    expect(names({ partition: "normal", freeGpu: true })).toEqual(["nid001", "nid005"]);
    expect(names({ partition: "normal", q: "gh200", legend: ["allocated"] })).toEqual(["nid002"]);
  });

  it("is usable directly as a predicate", () => {
    const p = nodePredicate(filter({ q: "down" }), "state");
    expect(p(nodes[3]!)).toBe(true);
    expect(p(nodes[0]!)).toBe(false);
  });
});

describe("nodeFacets", () => {
  it("collects sorted distinct partitions, features and gpu models", () => {
    const f = nodeFacets([
      node("a", { partitions: ["normal", "debug"], features: ["x", "a"], gpus: gpu(1, 0, "h100") }),
      node("b", { partitions: ["debug"], features: ["a"], gpus: gpu(1, 0, "a100") }),
      node("c", { partitions: [], features: [], gpus: [] }),
    ]);
    expect(f).toEqual({ partitions: ["debug", "normal"], features: ["a", "x"], gpuModels: ["a100", "h100"] });
  });
});

describe("readNodesState / nodesStateParams", () => {
  function toParams(rec: Record<string, string | null>): URLSearchParams {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(rec)) if (v !== null) p.set(k, v);
    return p;
  }

  it("returns defaults for empty params", () => {
    expect(readNodesState(new URLSearchParams())).toEqual({
      filter: EMPTY_NODE_FILTER,
      mode: "state",
      layout: "grid",
      cell: DEFAULT_CELL,
      collapse: [],
      hide: false,
      node: null,
      sort: "",
    });
  });

  it("drops defaults from params", () => {
    const def = readNodesState(new URLSearchParams());
    const out = nodesStateParams(def);
    expect(Object.values(out).every((v) => v === null)).toBe(true);
    expect([...toParams(out).keys()]).toEqual([]);
  });

  it("round trips a non-default state", () => {
    const state: NodesViewState = {
      filter: { q: "nid[001-004] down", hosts: "nid[001-002]", partition: "debug", feature: "gh200", gpuModel: "a100", freeGpu: true, legend: ["u1", "u2"] },
      mode: "gpu",
      layout: "table",
      cell: 20,
      collapse: ["rack", "chassis"],
      hide: true,
      node: "nid001",
      sort: "-cpus",
    };
    const p = toParams(nodesStateParams(state));
    expect(p.get("color")).toBe("gpu");
    expect(p.get("freegpu")).toBe("1");
    expect(p.get("show")).toBe("u1,u2");
    expect(readNodesState(new URLSearchParams(p.toString()))).toEqual(state);
  });

  it("only emits keys present in a partial update", () => {
    expect(nodesStateParams({ filter: { q: "x" } })).toEqual({ q: "x" });
    expect(nodesStateParams({ mode: "cpu", cell: DEFAULT_CELL })).toEqual({ color: "cpu", cell: null });
    expect(nodesStateParams({ node: null })).toEqual({ node: null });
  });

  it("falls back to defaults for invalid colour mode and cell size", () => {
    expect(readNodesState(new URLSearchParams("color=rainbow")).mode).toBe("state");
    for (const cell of ["3", "29", "abc", "-5", ""]) {
      expect(readNodesState(new URLSearchParams({ cell })).cell, cell).toBe(DEFAULT_CELL);
    }
    expect(readNodesState(new URLSearchParams("cell=4")).cell).toBe(4);
    expect(readNodesState(new URLSearchParams("cell=28")).cell).toBe(28);
    expect(readNodesState(new URLSearchParams("cell=12.6")).cell).toBe(13);
    expect(readNodesState(new URLSearchParams("layout=weird")).layout).toBe("grid");
  });
});

describe("search words (AND across words, OR across fields)", () => {
  const ns = [
    node("nid001000", { state: "idle" }),
    node("nid001001", { state: "down" }),
    node("nid002000", { state: "down" }),
    node("gpu01", { state: "mixed", partitions: ["gpu"], features: ["GH200"], gpus: gpu(4, 1) }),
  ];
  const names = (q: string) => filterNodes(ns, filter({ q }), "state").map((n) => n.name);

  it("requires every word to match", () => {
    expect(names("nid001 down")).toEqual(["nid001001"]);
  });
  it("matches a word against name, state, partition, feature or GPU model, case-insensitively", () => {
    expect(names("DOWN")).toEqual(["nid001001", "nid002000"]);
    expect(names("gh200 mixed")).toEqual(["gpu01"]);
    expect(names("gpu")).toEqual(["gpu01"]);
  });
  it("treats commas inside a word as alternatives", () => {
    expect(names("nid001000,nid002000")).toEqual(["nid001000", "nid002000"]);
  });
});

describe("hosts filter", () => {
  it("matches exact names from a hostlist, not prefixes", () => {
    const ns = [node("node1"), node("node10"), node("node2")];
    expect(filterNodes(ns, filter({ hosts: "node1" }), "state").map((n) => n.name)).toEqual(["node1"]);
    expect(filterNodes(ns, filter({ hosts: "node[1-2]" }), "state").map((n) => n.name)).toEqual(["node1", "node2"]);
  });
  it("round trips through the URL", () => {
    const s = readNodesState(new URLSearchParams("hosts=nid%5B001-002%5D"));
    expect(s.filter.hosts).toBe("nid[001-002]");
    expect(nodesStateParams({ filter: { hosts: "" } }).hosts).toBeNull();
  });
});
