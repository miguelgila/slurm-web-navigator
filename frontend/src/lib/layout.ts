// Layout of the node map: turns the topology tree into nested boxes and cell grids.
// Pure and deterministic so it can be unit-tested and recomputed cheaply on resize.

import type { TopologyGroup } from "../api/types";

/** A topology group after collapsing levels and resolving node names to indices. */
export interface Group {
  name: string;
  kind: string;
  children: Group[];
  /** Node indices placed directly in this group. */
  nodes: number[];
}

export const UNPLACED = "unplaced";

/**
 * Normalises the topology for display:
 * - groups whose kind is in `collapse` are removed and their content moves to the parent,
 * - names are resolved to indices in the node array (unknown names are dropped),
 * - nodes missing from the topology go to a trailing "unplaced" group,
 * - when `visible` is given, other nodes are removed and empty groups pruned.
 */
export function buildGroups(
  tree: readonly TopologyGroup[],
  nodeNames: readonly string[],
  collapse: ReadonlySet<string> = new Set(),
  visible: ((index: number) => boolean) | null = null,
): Group[] {
  const index = new Map<string, number>();
  nodeNames.forEach((n, i) => index.set(n, i));
  const placed = new Uint8Array(nodeNames.length);

  function resolve(names: readonly string[] | undefined): number[] {
    const out: number[] = [];
    if (!names) return out;
    for (const n of names) {
      const i = index.get(n);
      if (i === undefined || placed[i]) continue;
      placed[i] = 1;
      if (!visible || visible(i)) out.push(i);
    }
    return out;
  }

  // Returns the groups that replace `g` in its parent (itself, or its content when collapsed).
  function walk(g: TopologyGroup): { groups: Group[]; nodes: number[] } {
    const own = resolve(g.nodes);
    const kids: Group[] = [];
    for (const c of g.children ?? []) {
      const r = walk(c);
      kids.push(...r.groups);
      own.push(...r.nodes);
    }
    if (collapse.has(g.kind)) return { groups: kids, nodes: own };
    if (!own.length && !kids.length) return { groups: [], nodes: [] };
    return { groups: [{ name: g.name, kind: g.kind, children: kids, nodes: own }], nodes: [] };
  }

  const top: Group[] = [];
  const loose: number[] = [];
  for (const g of tree) {
    const r = walk(g);
    top.push(...r.groups);
    loose.push(...r.nodes);
  }
  for (let i = 0; i < nodeNames.length; i++) {
    if (!placed[i] && (!visible || visible(i))) loose.push(i);
  }
  if (loose.length) {
    const existing = top.find((g) => g.name === UNPLACED && !g.children.length);
    if (existing) existing.nodes.push(...loose);
    else top.push({ name: top.length ? UNPLACED : "all nodes", kind: UNPLACED, children: [], nodes: loose });
  }
  return top;
}

export interface LayoutGroup {
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  name: string;
  kind: string;
  /** Number of nodes in the subtree. */
  count: number;
  leaf: boolean;
  /** Height of the label strip at the top of the box. */
  header: number;
  /** Range in `order` covered by this subtree. */
  start: number;
  end: number;
}

export interface LayoutBlock {
  x: number;
  y: number;
  cols: number;
  rows: number;
  /** Offset into `order`. */
  start: number;
  count: number;
}

export interface Layout {
  width: number;
  height: number;
  cell: number;
  gap: number;
  groups: LayoutGroup[];
  blocks: LayoutBlock[];
  /** Node indices in drawing order. */
  order: Int32Array;
}

export interface LayoutOptions {
  width: number;
  cell: number;
}

/** Spacing constants, scaled a little with the cell size. */
export function metrics(cell: number) {
  return {
    gap: cell >= 8 ? 2 : 1,
    leafHeader: 15,
    groupHeader: 20,
    pad: 8,
    leafSpacing: Math.max(8, Math.round(cell * 0.9)),
    groupSpacing: 12,
  };
}

interface Measured {
  g: Group;
  w: number;
  h: number;
  count: number;
  // Leaf grid dims (for own nodes).
  cols: number;
  rows: number;
  gridW: number;
  gridH: number;
  kids: Measured[];
  // Child positions relative to the content origin.
  kidPos: { x: number; y: number }[];
  contentY: number;
  pad: number;
}

/** Columns for a grid of n cells within maxW pixels. Small groups are squarish, big ones fill the width. */
export function gridCols(n: number, maxW: number, cell: number, gap: number): number {
  const fit = Math.max(1, Math.floor((maxW + gap) / (cell + gap)));
  if (n <= 0) return 1;
  const square = n <= 256 ? Math.ceil(Math.sqrt(n)) : fit;
  return Math.max(1, Math.min(n, square, fit));
}

export function computeLayout(groups: readonly Group[], opts: LayoutOptions): Layout {
  const cell = Math.max(1, opts.cell);
  const m = metrics(cell);
  const gap = m.gap;
  const width = Math.max(cell + 2 * m.pad, opts.width);

  function measure(g: Group, maxW: number, depth: number): Measured {
    const isLeaf = g.children.length === 0;
    // Padding shrinks when space is tight so the content area never gets narrower than one
    // cell, which would make children stick out of this box.
    const pad = isLeaf ? 0 : Math.max(0, Math.min(m.pad, Math.floor((maxW - cell) / 2)));
    const header = isLeaf ? m.leafHeader : m.groupHeader;
    const inner = Math.max(cell, maxW - 2 * pad);
    let cols = 0;
    let rows = 0;
    let gridW = 0;
    let gridH = 0;
    if (g.nodes.length) {
      cols = gridCols(g.nodes.length, inner, cell, gap);
      rows = Math.ceil(g.nodes.length / cols);
      gridW = cols * (cell + gap) - gap;
      gridH = rows * (cell + gap) - gap;
    }
    // Flow children left to right, wrapping at the inner width.
    const kids = g.children.map((c) => measure(c, inner, depth + 1));
    const kidPos: { x: number; y: number }[] = [];
    let x = 0;
    let y = gridH ? gridH + m.leafSpacing : 0;
    let rowH = 0;
    let contentW = gridW;
    for (const k of kids) {
      const spacing = k.g.children.length ? m.groupSpacing : m.leafSpacing;
      if (x > 0 && x + k.w > inner) {
        x = 0;
        y += rowH + spacing;
        rowH = 0;
      }
      kidPos.push({ x, y });
      x += k.w + spacing;
      rowH = Math.max(rowH, k.h);
      contentW = Math.max(contentW, x - spacing);
    }
    const contentH = kids.length ? y + rowH : gridH;
    let count = g.nodes.length;
    for (const k of kids) count += k.count;
    // Labels need a minimum width to stay legible.
    const w = Math.min(maxW, Math.max(contentW + 2 * pad, isLeaf ? Math.min(maxW, 64) : 80));
    const h = header + contentH + pad;
    return { g, w, h, count, cols, rows, gridW, gridH, kids, kidPos, contentY: header, pad };
  }

  const out: Layout = { width, height: 0, cell, gap, groups: [], blocks: [], order: new Int32Array(0) };
  const order: number[] = [];

  function place(mm: Measured, ox: number, oy: number, depth: number) {
    const isLeaf = mm.g.children.length === 0;
    const pad = mm.pad;
    const start = order.length;
    const lg: LayoutGroup = {
      x: ox,
      y: oy,
      w: mm.w,
      h: mm.h,
      depth,
      name: mm.g.name,
      kind: mm.g.kind,
      count: mm.count,
      leaf: isLeaf,
      header: mm.contentY,
      start,
      end: start,
    };
    out.groups.push(lg);
    const cx = ox + pad;
    const cy = oy + mm.contentY;
    if (mm.g.nodes.length) {
      out.blocks.push({ x: cx, y: cy, cols: mm.cols, rows: mm.rows, start: order.length, count: mm.g.nodes.length });
      for (const i of mm.g.nodes) order.push(i);
    }
    mm.kids.forEach((k, i) => {
      const p = mm.kidPos[i] as { x: number; y: number };
      place(k, cx + p.x, cy + p.y, depth + 1);
    });
    lg.end = order.length;
  }

  // Top level groups flow like children of an invisible root.
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const g of groups) {
    const mm = measure(g, width, 0);
    if (x > 0 && x + mm.w > width) {
      x = 0;
      y += rowH + m.groupSpacing;
      rowH = 0;
    }
    place(mm, x, y, 0);
    x += mm.w + m.groupSpacing;
    rowH = Math.max(rowH, mm.h);
  }
  out.height = Math.ceil(y + rowH);
  out.order = Int32Array.from(order);
  return out;
}

export type Hit =
  | { type: "node"; index: number; slot: number; x: number; y: number }
  | { type: "group"; group: LayoutGroup }
  | null;

/** Finds the node cell or group label under a point in layout coordinates. */
export function hitTest(layout: Layout, px: number, py: number): Hit {
  const step = layout.cell + layout.gap;
  for (const b of layout.blocks) {
    const w = b.cols * step;
    const h = b.rows * step;
    if (px < b.x || py < b.y || px >= b.x + w || py >= b.y + h) continue;
    const col = Math.floor((px - b.x) / step);
    const row = Math.floor((py - b.y) / step);
    // Ignore the gap between cells.
    if (px - b.x - col * step >= layout.cell || py - b.y - row * step >= layout.cell) return null;
    const k = row * b.cols + col;
    if (k >= b.count) return null;
    const slot = b.start + k;
    return { type: "node", index: layout.order[slot] as number, slot, x: b.x + col * step, y: b.y + row * step };
  }
  // Group labels, deepest first.
  for (let i = layout.groups.length - 1; i >= 0; i--) {
    const g = layout.groups[i] as LayoutGroup;
    if (px >= g.x && px < g.x + g.w && py >= g.y && py < g.y + g.header) return { type: "group", group: g };
  }
  return null;
}

/** Position of a slot (index into `order`), for highlighting a selected node. */
export function slotPosition(layout: Layout, slot: number): { x: number; y: number } | null {
  const step = layout.cell + layout.gap;
  // Blocks are in increasing `start` order: binary search.
  let lo = 0;
  let hi = layout.blocks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = layout.blocks[mid] as LayoutBlock;
    if (slot < b.start) hi = mid - 1;
    else if (slot >= b.start + b.count) lo = mid + 1;
    else {
      const k = slot - b.start;
      return { x: b.x + (k % b.cols) * step, y: b.y + Math.floor(k / b.cols) * step };
    }
  }
  return null;
}

/** Pure: place a box of size `size` after the pointer, or before it when it would overflow, inside [4, view-4]. */
export function tipPosition(pointer: number, size: number, view: number, after: number, before: number): number {
  const pos = pointer + after + size > view - 4 ? pointer - size - before : pointer + after;
  return Math.max(4, Math.min(pos, view - size - 4));
}
