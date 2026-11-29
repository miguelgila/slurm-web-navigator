// Node filtering, colour-mode classification and URL state for the nodes view.

import type { Node, NodeState } from "../api/types";
import { NODE_STATES } from "../api/types";
import { hostSetMatcher, nameMatcher } from "./hostlist";
import { ratio } from "./format";
import { usageBucket, USAGE_BUCKETS } from "./colors";

export const COLOR_MODES = ["state", "cpu", "mem", "gpu", "partition"] as const;
export type ColorMode = (typeof COLOR_MODES)[number];

export const COLOR_MODE_LABELS: Record<ColorMode, string> = {
  state: "State",
  cpu: "CPU use",
  mem: "Memory use",
  gpu: "GPU use",
  partition: "Partition",
};

/** States where the node cannot run new work; usage modes show them as "unavailable". */
const UNAVAILABLE: ReadonlySet<NodeState> = new Set<NodeState>(["down", "drained", "maint", "unknown"]);

export function isUnavailable(n: Node): boolean {
  return UNAVAILABLE.has(n.state);
}

/** Sum over GPU models. `alloc` is null when any model's allocation is unknown. */
export function gpuTotals(n: Node): { total: number; alloc: number | null } {
  let total = 0;
  let alloc: number | null = 0;
  for (const g of n.gpus) {
    total += g.total;
    alloc = alloc === null || g.alloc === null ? null : alloc + g.alloc;
  }
  return { total, alloc };
}

export function cpuFraction(n: Node): number {
  return ratio(n.cpus.alloc, n.cpus.total);
}

export function memFraction(n: Node): number {
  return ratio(n.memory_mb.alloc, n.memory_mb.total);
}

/** null when the node has GPUs but their allocation is unknown. */
export function gpuFraction(n: Node): number | null {
  const g = gpuTotals(n);
  if (g.total > 0 && g.alloc === null) return null;
  return ratio(g.alloc, g.total);
}

export function hasFreeGpu(n: Node): boolean {
  if (isUnavailable(n) || n.state === "draining") return false;
  return n.gpus.some((g) => g.alloc !== null && g.total > g.alloc);
}

/** Legend key of a node in a colour mode. */
export function legendKey(n: Node, mode: ColorMode): string {
  switch (mode) {
    case "state":
      return n.state;
    case "partition":
      return n.partitions[0] ?? "none";
    case "gpu":
      if (n.gpus.length === 0) return "none";
      if (isUnavailable(n)) return "na";
      {
        const f = gpuFraction(n);
        return f === null ? "unknown" : usageBucket(f);
      }
    case "cpu":
      if (isUnavailable(n)) return "na";
      return usageBucket(cpuFraction(n));
    case "mem":
      if (isUnavailable(n)) return "na";
      return usageBucket(memFraction(n));
  }
}

export interface LegendEntry {
  key: string;
  label: string;
  count: number;
}

/** Legend entries in display order with counts over the given nodes. */
export function legendEntries(nodes: readonly Node[], mode: ColorMode, partitions: readonly string[]): LegendEntry[] {
  const counts = new Map<string, number>();
  for (const n of nodes) {
    const k = legendKey(n, mode);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let keys: { key: string; label: string }[];
  if (mode === "state") {
    keys = NODE_STATES.map((s) => ({ key: s, label: s }));
  } else if (mode === "partition") {
    keys = [...partitions.map((p) => ({ key: p, label: p })), { key: "none", label: "no partition" }];
  } else {
    keys = USAGE_BUCKETS.map((b) => ({ key: b.key, label: b.label }));
    keys.push({ key: "na", label: "unavailable" });
    if (mode === "gpu") {
      keys.push({ key: "unknown", label: "use unknown" });
      keys.push({ key: "none", label: "no GPUs" });
    }
  }
  return keys.map((k) => ({ ...k, count: counts.get(k.key) ?? 0 })).filter((e) => e.count > 0 || mode === "state");
}

export interface NodeFilter {
  q: string;
  /** Exact node set as a hostlist expression (from "show on map" links and group clicks). */
  hosts: string;
  partition: string;
  feature: string;
  gpuModel: string;
  freeGpu: boolean;
  /** Legend selection for the current colour mode; empty means all. */
  legend: string[];
}

export const EMPTY_NODE_FILTER: NodeFilter = {
  q: "",
  hosts: "",
  partition: "",
  feature: "",
  gpuModel: "",
  freeGpu: false,
  legend: [],
};

export function isFilterActive(f: NodeFilter): boolean {
  return Boolean(f.q.trim() || f.hosts || f.partition || f.feature || f.gpuModel || f.freeGpu || f.legend.length);
}

/**
 * Returns a predicate for a filter. The text query is split on whitespace and every word
 * must match (AND). A word matches when it hits the node name (substring, glob, or hostlist;
 * commas inside a word are alternatives) or, case-insensitively and exactly, the state,
 * a partition, a feature, a GPU model or a flag. So "gh200 idle" means idle GH200 nodes.
 */
export function nodePredicate(f: NodeFilter, mode: ColorMode): (n: Node) => boolean {
  const words = f.q.trim().split(/\s+/).filter(Boolean);
  const terms = words.map((w) => ({ lower: w.toLowerCase(), byName: nameMatcher(w) }));
  const hosts = f.hosts ? hostSetMatcher(f.hosts) : null;
  const legend = f.legend.length ? new Set(f.legend) : null;
  const eq = (a: string, b: string) => a.toLowerCase() === b;
  return (n: Node) => {
    if (hosts && !hosts(n.name)) return false;
    if (f.partition && !n.partitions.includes(f.partition)) return false;
    if (f.feature && !n.features.includes(f.feature)) return false;
    if (f.gpuModel && !n.gpus.some((g) => g.model === f.gpuModel)) return false;
    if (f.freeGpu && !hasFreeGpu(n)) return false;
    if (legend && !legend.has(legendKey(n, mode))) return false;
    for (const t of terms) {
      const w = t.lower;
      const hit =
        t.byName(n.name) ||
        n.state === w ||
        n.partitions.some((x) => eq(x, w)) ||
        n.features.some((x) => eq(x, w)) ||
        n.gpus.some((g) => eq(g.model, w)) ||
        n.flags.some((x) => eq(x, w));
      if (!hit) return false;
    }
    return true;
  };
}

export function filterNodes(nodes: readonly Node[], f: NodeFilter, mode: ColorMode): Node[] {
  if (!isFilterActive(f)) return nodes.slice();
  const p = nodePredicate(f, mode);
  return nodes.filter(p);
}

export interface NodeFacets {
  partitions: string[];
  features: string[];
  gpuModels: string[];
}

export function nodeFacets(nodes: readonly Node[]): NodeFacets {
  const parts = new Set<string>();
  const feats = new Set<string>();
  const models = new Set<string>();
  for (const n of nodes) {
    for (const p of n.partitions) parts.add(p);
    for (const x of n.features) feats.add(x);
    for (const g of n.gpus) models.add(g.model);
  }
  const s = (x: Set<string>) => [...x].sort((a, b) => a.localeCompare(b));
  return { partitions: s(parts), features: s(feats), gpuModels: s(models) };
}

// ---- URL state ----

export interface NodesViewState {
  filter: NodeFilter;
  mode: ColorMode;
  layout: "grid" | "table";
  /** Cell size in CSS pixels. */
  cell: number;
  /** Topology levels folded into their parent. */
  collapse: string[];
  /** Remove non-matching nodes instead of dimming them. */
  hide: boolean;
  /** Node open in the drawer. */
  node: string | null;
  sort: string;
}

export const DEFAULT_CELL = 11;
export const MIN_CELL = 4;
export const MAX_CELL = 28;

function csv(v: string | null): string[] {
  return v ? v.split(",").filter(Boolean) : [];
}

export function readNodesState(p: URLSearchParams): NodesViewState {
  const mode = p.get("color") as ColorMode | null;
  const cell = Number(p.get("cell"));
  return {
    filter: {
      q: p.get("q") ?? "",
      hosts: p.get("hosts") ?? "",
      partition: p.get("partition") ?? "",
      feature: p.get("feature") ?? "",
      gpuModel: p.get("gpu") ?? "",
      freeGpu: p.get("freegpu") === "1",
      legend: csv(p.get("show")),
    },
    mode: mode && (COLOR_MODES as readonly string[]).includes(mode) ? mode : "state",
    layout: p.get("layout") === "table" ? "table" : "grid",
    cell: Number.isFinite(cell) && cell >= MIN_CELL && cell <= MAX_CELL ? Math.round(cell) : DEFAULT_CELL,
    collapse: csv(p.get("collapse")),
    hide: p.get("hide") === "1",
    node: p.get("node") || null,
    sort: p.get("sort") ?? "",
  };
}

/** Parameters to merge into the URL for a partial state update (defaults are dropped). */
export type NodesStateUpdate = Partial<Omit<NodesViewState, "filter">> & { filter?: Partial<NodeFilter> };

export function nodesStateParams(s: NodesStateUpdate): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const f = s.filter;
  if (f) {
    if (f.q !== undefined) out.q = f.q || null;
    if (f.hosts !== undefined) out.hosts = f.hosts || null;
    if (f.partition !== undefined) out.partition = f.partition || null;
    if (f.feature !== undefined) out.feature = f.feature || null;
    if (f.gpuModel !== undefined) out.gpu = f.gpuModel || null;
    if (f.freeGpu !== undefined) out.freegpu = f.freeGpu ? "1" : null;
    if (f.legend !== undefined) out.show = f.legend.length ? f.legend.join(",") : null;
  }
  if (s.mode !== undefined) out.color = s.mode === "state" ? null : s.mode;
  if (s.layout !== undefined) out.layout = s.layout === "grid" ? null : s.layout;
  if (s.cell !== undefined) out.cell = s.cell === DEFAULT_CELL ? null : String(s.cell);
  if (s.collapse !== undefined) out.collapse = s.collapse.length ? s.collapse.join(",") : null;
  if (s.hide !== undefined) out.hide = s.hide ? "1" : null;
  if (s.node !== undefined) out.node = s.node;
  if (s.sort !== undefined) out.sort = s.sort || null;
  return out;
}
