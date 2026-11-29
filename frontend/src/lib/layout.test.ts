import { describe, expect, it } from "vitest";
import type { TopologyGroup } from "../api/types";
import {
  UNPLACED,
  buildGroups,
  computeLayout,
  gridCols,
  hitTest,
  slotPosition,
  tipPosition,
  type Group,
  type Layout,
  type LayoutBlock,
} from "./layout";

function leaf(name: string, nodes: string[], kind = "rack"): TopologyGroup {
  return { name, kind, children: [], nodes };
}

function group(name: string, kind: string, children: TopologyGroup[]): TopologyGroup {
  return { name, kind, children };
}

function names(prefix: string, from: number, to: number): string[] {
  const out: string[] = [];
  for (let i = from; i <= to; i++) out.push(`${prefix}${String(i).padStart(3, "0")}`);
  return out;
}

/** Strips a built group to names and node indices, for compact assertions. */
function shape(gs: Group[]): unknown[] {
  return gs.map((g) => ({ name: g.name, nodes: g.nodes, children: shape(g.children) }));
}

// Two rows of two racks each, four nodes per rack: n001..n016.
const ALL = names("n", 1, 16);
const TREE: TopologyGroup[] = [
  group("row1", "row", [leaf("r1", names("n", 1, 4)), leaf("r2", names("n", 5, 8))]),
  group("row2", "row", [leaf("r3", names("n", 9, 12)), leaf("r4", names("n", 13, 16))]),
];

describe("buildGroups", () => {
  it("resolves names to indices keeping the tree shape", () => {
    expect(shape(buildGroups(TREE, ALL))).toEqual([
      {
        name: "row1",
        nodes: [],
        children: [
          { name: "r1", nodes: [0, 1, 2, 3], children: [] },
          { name: "r2", nodes: [4, 5, 6, 7], children: [] },
        ],
      },
      {
        name: "row2",
        nodes: [],
        children: [
          { name: "r3", nodes: [8, 9, 10, 11], children: [] },
          { name: "r4", nodes: [12, 13, 14, 15], children: [] },
        ],
      },
    ]);
  });

  it("collapsing a level moves its nodes to the parent", () => {
    expect(shape(buildGroups(TREE, ALL, new Set(["rack"])))).toEqual([
      { name: "row1", nodes: [0, 1, 2, 3, 4, 5, 6, 7], children: [] },
      { name: "row2", nodes: [8, 9, 10, 11, 12, 13, 14, 15], children: [] },
    ]);
  });

  it("collapsing the top level promotes its children", () => {
    const gs = buildGroups(TREE, ALL, new Set(["row"]));
    expect(gs.map((g) => g.name)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(gs[2]!.nodes).toEqual([8, 9, 10, 11]);
  });

  it("collapsing every level sends all nodes to one group", () => {
    const gs = buildGroups(TREE, ALL, new Set(["row", "rack"]));
    expect(gs).toHaveLength(1);
    expect(gs[0]!.nodes).toHaveLength(16);
  });

  it("puts nodes missing from the topology in a trailing unplaced group", () => {
    const gs = buildGroups(TREE, [...ALL, "login01", "login02"]);
    expect(gs.map((g) => g.name)).toEqual(["row1", "row2", UNPLACED]);
    expect(gs[2]!.kind).toBe(UNPLACED);
    expect(gs[2]!.nodes).toEqual([16, 17]);
  });

  it("uses an all nodes group when there is no topology", () => {
    const gs = buildGroups([], ["a", "b", "c"]);
    expect(gs).toEqual([{ name: "all nodes", kind: UNPLACED, children: [], nodes: [0, 1, 2] }]);
  });

  it("ignores unknown names and duplicates", () => {
    const tree = [leaf("r1", ["n001", "ghost", "n002"]), leaf("r2", ["n002", "n003"])];
    expect(shape(buildGroups(tree, ["n001", "n002", "n003"]))).toEqual([
      { name: "r1", nodes: [0, 1], children: [] },
      { name: "r2", nodes: [2], children: [] },
    ]);
  });

  it("prunes groups left empty by the visible filter", () => {
    const visible = (i: number) => i < 2 || i === 14;
    expect(shape(buildGroups(TREE, [...ALL, "login01"], new Set(), visible))).toEqual([
      { name: "row1", nodes: [], children: [{ name: "r1", nodes: [0, 1], children: [] }] },
      { name: "row2", nodes: [], children: [{ name: "r4", nodes: [14], children: [] }] },
    ]);
  });
});

describe("gridCols", () => {
  it("is squarish for small groups", () => {
    expect(gridCols(1, 1000, 10, 2)).toBe(1);
    expect(gridCols(4, 1000, 10, 2)).toBe(2);
    expect(gridCols(10, 1000, 10, 2)).toBe(4);
    expect(gridCols(256, 1000, 10, 2)).toBe(16);
  });

  it("fills the width for big groups", () => {
    // (1000 + 2) / 12 = 83 columns fit.
    expect(gridCols(1000, 1000, 10, 2)).toBe(83);
  });

  it("never exceeds what fits, nor the node count, and is at least 1", () => {
    expect(gridCols(100, 50, 10, 2)).toBe(4);
    expect(gridCols(3, 1000, 10, 2)).toBe(2);
    expect(gridCols(0, 1000, 10, 2)).toBe(1);
    expect(gridCols(50, 1, 10, 2)).toBe(1);
  });
});

// ---- layout invariants ----

function blockRect(l: Layout, b: LayoutBlock) {
  const step = l.cell + l.gap;
  return { x: b.x, y: b.y, w: b.cols * step - l.gap, h: b.rows * step - l.gap };
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function checkInvariants(l: Layout, nodeCount: number) {
  // Every node index appears exactly once.
  expect(l.order.length).toBe(nodeCount);
  expect(new Set(l.order).size).toBe(nodeCount);
  for (const i of l.order) expect(i >= 0 && i < nodeCount).toBe(true);

  expect(l.height).toBeGreaterThan(0);

  // Blocks cover `order` contiguously.
  let next = 0;
  for (const b of l.blocks) {
    expect(b.start).toBe(next);
    expect(b.cols * b.rows).toBeGreaterThanOrEqual(b.count);
    next += b.count;
  }
  expect(next).toBe(nodeCount);

  // Blocks do not overlap.
  const rects = l.blocks.map((b) => blockRect(l, b));
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++) expect(overlaps(rects[i]!, rects[j]!), `blocks ${i} and ${j}`).toBe(false);

  // Groups fit the width and the height.
  for (const g of l.groups) {
    expect(g.x).toBeGreaterThanOrEqual(0);
    expect(g.y).toBeGreaterThanOrEqual(0);
    expect(g.x + g.w).toBeLessThanOrEqual(l.width);
    expect(g.y + g.h).toBeLessThanOrEqual(l.height);
  }

  // Each block lies inside every group whose range covers it.
  l.blocks.forEach((b, bi) => {
    const r = rects[bi]!;
    for (const g of l.groups) {
      if (!(g.start <= b.start && b.start + b.count <= g.end)) continue;
      expect(r.x, `block ${bi} in ${g.name}`).toBeGreaterThanOrEqual(g.x);
      expect(r.y).toBeGreaterThanOrEqual(g.y + g.header);
      expect(r.x + r.w).toBeLessThanOrEqual(g.x + g.w);
      expect(r.y + r.h).toBeLessThanOrEqual(g.y + g.h);
    }
  });
}

describe("computeLayout", () => {
  it("lays out a two level topology", () => {
    const l = computeLayout(buildGroups(TREE, ALL), { width: 300, cell: 11 });
    checkInvariants(l, 16);
    expect(l.groups.map((g) => g.name)).toEqual(["row1", "r1", "r2", "row2", "r3", "r4"]);
    expect(l.groups.filter((g) => g.leaf).map((g) => g.name)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(l.groups[0]!.count).toBe(8);
    expect(l.groups[0]!.depth).toBe(0);
    expect(l.groups[1]!.depth).toBe(1);
  });

  it("keeps invariants for narrow widths, small cells and mixed groups", () => {
    const tree: TopologyGroup[] = [
      { name: "row1", kind: "row", nodes: names("m", 1, 7), children: [leaf("r1", names("n", 1, 40)), leaf("r2", names("n", 41, 45))] },
      group("row2", "row", [leaf("r3", names("n", 46, 300))]),
    ];
    const nodeNames = [...names("m", 1, 7), ...names("n", 1, 300), "login01"];
    for (const width of [60, 200, 640, 1600]) {
      for (const cell of [4, 7, 11, 28]) {
        checkInvariants(computeLayout(buildGroups(tree, nodeNames), { width, cell }), nodeNames.length);
      }
    }
  });

  it("is deterministic", () => {
    const gs = buildGroups(TREE, ALL);
    const a = computeLayout(gs, { width: 500, cell: 9 });
    const b = computeLayout(gs, { width: 500, cell: 9 });
    expect(b).toEqual(a);
  });

  it("handles no groups", () => {
    const l = computeLayout([], { width: 500, cell: 11 });
    expect(l.order.length).toBe(0);
    expect(l.blocks).toEqual([]);
    expect(l.height).toBe(0);
  });

  it("lays out 10,000 nodes in a 3 level topology quickly", () => {
    const nodeNames: string[] = [];
    const tree: TopologyGroup[] = [];
    for (let r = 0; r < 10; r++) {
      const cabinets: TopologyGroup[] = [];
      for (let c = 0; c < 10; c++) {
        const chassis: TopologyGroup[] = [];
        for (let s = 0; s < 4; s++) {
          const ns: string[] = [];
          for (let k = 0; k < 25; k++) ns.push(`x${r}c${c}s${s}n${k}`);
          nodeNames.push(...ns);
          chassis.push(leaf(`x${r}c${c}s${s}`, ns, "chassis"));
        }
        cabinets.push(group(`x${r}c${c}`, "cabinet", chassis));
      }
      tree.push(group(`x${r}`, "row", cabinets));
    }
    expect(nodeNames).toHaveLength(10_000);

    const t0 = performance.now();
    const l = computeLayout(buildGroups(tree, nodeNames), { width: 1400, cell: 8 });
    const elapsed = performance.now() - t0;

    expect(l.order.length).toBe(10_000);
    expect(new Set(l.order).size).toBe(10_000);
    expect(l.groups).toHaveLength(10 + 100 + 400);
    expect(elapsed).toBeLessThan(500);
  });
});

describe("hitTest / slotPosition", () => {
  const l = computeLayout(buildGroups(TREE, [...ALL, "login01"]), { width: 400, cell: 11 });
  const half = l.cell / 2;

  it("returns the node at the centre of each cell", () => {
    for (let slot = 0; slot < l.order.length; slot++) {
      const p = slotPosition(l, slot);
      expect(p, `slot ${slot}`).not.toBeNull();
      const hit = hitTest(l, p!.x + half, p!.y + half);
      expect(hit).toEqual({ type: "node", index: l.order[slot], slot, x: p!.x, y: p!.y });
    }
  });

  it("returns null in the gap between cells", () => {
    const b = l.blocks.find((x) => x.cols >= 2 && x.rows >= 2)!;
    expect(b).toBeDefined();
    const step = l.cell + l.gap;
    const midGap = l.cell + l.gap / 2;
    expect(hitTest(l, b.x + midGap, b.y + half)).toBeNull();
    expect(hitTest(l, b.x + half, b.y + midGap)).toBeNull();
    // And just past the gap is the next cell again.
    expect(hitTest(l, b.x + step + half, b.y + half)).toMatchObject({ type: "node", slot: b.start + 1 });
  });

  it("returns null for empty slots at the end of a block and outside the map", () => {
    const b = l.blocks.find((x) => x.cols * x.rows > x.count);
    if (b) {
      const step = l.cell + l.gap;
      const k = b.count;
      expect(hitTest(l, b.x + (k % b.cols) * step + half, b.y + Math.floor(k / b.cols) * step + half)).toBeNull();
    }
    expect(hitTest(l, -5, -5)).toBeNull();
    expect(hitTest(l, l.width + 100, l.height + 100)).toBeNull();
  });

  it("returns the deepest group under a header", () => {
    for (const g of l.groups) {
      const hit = hitTest(l, g.x + 2, g.y + 2);
      expect(hit?.type).toBe("group");
      if (hit?.type === "group") expect(hit.group.name).toBe(g.name);
    }
  });

  it("returns null for slots out of range", () => {
    expect(slotPosition(l, -1)).toBeNull();
    expect(slotPosition(l, l.order.length)).toBeNull();
  });
});

describe("regressions", () => {
  it("hitTest treats the first gap pixel as a gap, also with 1 px gaps", () => {
    const l = computeLayout(buildGroups([], ["a", "b", "c", "d"]), { width: 400, cell: 6 });
    const b = l.blocks[0]!;
    expect(l.gap).toBe(1);
    expect(hitTest(l, b.x + 5, b.y + 1)).toMatchObject({ type: "node", index: 0 });
    expect(hitTest(l, b.x + 6, b.y + 1)).toBeNull();
    expect(hitTest(l, b.x + 1, b.y + 6)).toBeNull();
    expect(hitTest(l, b.x + 7, b.y + 1)).toMatchObject({ type: "node", index: 1 });
  });

  it("keeps child boxes inside their parent in deep, narrow layouts", () => {
    const tree: TopologyGroup[] = [group("a", "l1", [group("b", "l2", [group("c", "l3", [leaf("d", ["n1"], "l4")])])])];
    const l = computeLayout(buildGroups(tree, ["n1"]), { width: 60, cell: 28 });
    checkInvariants(l, 1);
    for (let i = 1; i < l.groups.length; i++) {
      const parent = l.groups[i - 1]!;
      const child = l.groups[i]!;
      expect(child.x, `${child.name} in ${parent.name}`).toBeGreaterThanOrEqual(parent.x);
      expect(child.x + child.w).toBeLessThanOrEqual(parent.x + parent.w);
    }
  });
});

describe("tipPosition", () => {
  it("places after the pointer when it fits", () => expect(tipPosition(100, 200, 1000, 16, 12)).toBe(116));
  it("flips before the pointer near the far edge", () => expect(tipPosition(900, 200, 1000, 16, 12)).toBe(688));
  it("stays inside the viewport", () => {
    expect(tipPosition(50, 200, 240, 16, 12)).toBe(4);
    expect(tipPosition(150, 100, 240, 16, 12)).toBe(38);
    expect(tipPosition(5, 300, 200, 16, 12)).toBe(4);
  });
});
