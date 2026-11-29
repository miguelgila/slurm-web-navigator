// Colour system shared by the canvas and the DOM legends.
// State hues follow the Okabe-Ito idea (distinguishable with common colour-vision deficiencies),
// and problem states also get a glyph on the canvas so colour is never the only cue.

import type { NodeState } from "../api/types";

export type Theme = "light" | "dark";

export interface StateStyle {
  /** Colour of the used (allocated CPU) part of the cell, or the whole cell for solid states. */
  strong: string;
  /** Background of the free part of the cell. */
  tint: string;
  /** Solid states fill the whole cell regardless of CPU allocation. */
  solid: boolean;
  /** Glyph drawn on top so the state does not rely on colour alone. */
  glyph: "none" | "cross" | "slash" | "dot" | "ring";
  label: string;
}

type Palette = Record<NodeState, StateStyle>;

const LIGHT: Palette = {
  idle: { strong: "#2a9d74", tint: "#a9dcc5", solid: false, glyph: "none", label: "Idle" },
  mixed: { strong: "#3a7fd0", tint: "#c9ddf4", solid: false, glyph: "none", label: "Mixed" },
  allocated: { strong: "#1f4e8c", tint: "#c9ddf4", solid: false, glyph: "none", label: "Allocated" },
  down: { strong: "#d4521c", tint: "#d4521c", solid: true, glyph: "cross", label: "Down" },
  drained: { strong: "#b05fa0", tint: "#b05fa0", solid: true, glyph: "slash", label: "Drained" },
  draining: { strong: "#b05fa0", tint: "#ecd2e6", solid: false, glyph: "slash", label: "Draining" },
  reserved: { strong: "#b8930a", tint: "#f0e09a", solid: false, glyph: "ring", label: "Reserved" },
  maint: { strong: "#8a6a3d", tint: "#8a6a3d", solid: true, glyph: "dot", label: "Maint" },
  planned: { strong: "#7466c0", tint: "#d8d3f1", solid: false, glyph: "ring", label: "Planned" },
  unknown: { strong: "#8e949b", tint: "#8e949b", solid: true, glyph: "dot", label: "Unknown" },
};

const DARK: Palette = {
  idle: { strong: "#3fbf8f", tint: "#21604a", solid: false, glyph: "none", label: "Idle" },
  mixed: { strong: "#62a8f0", tint: "#1f3a58", solid: false, glyph: "none", label: "Mixed" },
  allocated: { strong: "#3f80db", tint: "#1f3a58", solid: false, glyph: "none", label: "Allocated" },
  down: { strong: "#f06a32", tint: "#f06a32", solid: true, glyph: "cross", label: "Down" },
  drained: { strong: "#d27dc2", tint: "#d27dc2", solid: true, glyph: "slash", label: "Drained" },
  draining: { strong: "#d27dc2", tint: "#4a2a45", solid: false, glyph: "slash", label: "Draining" },
  reserved: { strong: "#e3c33a", tint: "#54481a", solid: false, glyph: "ring", label: "Reserved" },
  maint: { strong: "#b48b52", tint: "#b48b52", solid: true, glyph: "dot", label: "Maint" },
  planned: { strong: "#9d90e6", tint: "#342e5c", solid: false, glyph: "ring", label: "Planned" },
  unknown: { strong: "#868c94", tint: "#868c94", solid: true, glyph: "dot", label: "Unknown" },
};

export function statePalette(theme: Theme): Palette {
  return theme === "dark" ? DARK : LIGHT;
}

export function stateStyle(state: NodeState, theme: Theme): StateStyle {
  return statePalette(theme)[state] ?? statePalette(theme).unknown;
}

/** Sequential scale for usage colour modes, low to high. */
const SEQ_LIGHT = ["#e4ebe7", "#b4d9bf", "#6cbf9a", "#2f9488", "#2b6a8e", "#35407c"];
const SEQ_DARK = ["#1f2b33", "#24485a", "#2a7480", "#48a585", "#9ccd6b", "#f0e35c"];

function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${((1 << 24) | (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)).toString(16).slice(1)}`;
}

/** Interpolates the sequential scale at t in [0,1]. */
export function seqColor(t: number, theme: Theme): string {
  const stops = theme === "dark" ? SEQ_DARK : SEQ_LIGHT;
  const x = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = hexToRgb(stops[i] as string);
  const b = hexToRgb(stops[i + 1] as string);
  return rgbToHex(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f);
}

const CAT_LIGHT = ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#8c7a00", "#6a5acd", "#4d4d4d"];
const CAT_DARK = ["#56a8e0", "#f0b33a", "#2fc095", "#e08fbd", "#8fd0f2", "#f07a33", "#d8c64a", "#9d8ff0", "#b0b0b0"];

/** Categorical colour for the i-th category (wraps around). */
export function catColor(i: number, theme: Theme): string {
  const c = theme === "dark" ? CAT_DARK : CAT_LIGHT;
  return c[((i % c.length) + c.length) % c.length] as string;
}

/** Usage buckets used by the legend in usage colour modes. */
export const USAGE_BUCKETS: readonly { key: string; label: string; lo: number; hi: number }[] = [
  { key: "u0", label: "0%", lo: 0, hi: 0 },
  { key: "u1", label: "1–25%", lo: 0, hi: 0.25 },
  { key: "u2", label: "25–50%", lo: 0.25, hi: 0.5 },
  { key: "u3", label: "50–75%", lo: 0.5, hi: 0.75 },
  { key: "u4", label: "75–100%", lo: 0.75, hi: 1 },
];

export function usageBucket(f: number): string {
  if (f <= 0) return "u0";
  if (f <= 0.25) return "u1";
  if (f <= 0.5) return "u2";
  if (f <= 0.75) return "u3";
  return "u4";
}

/** Mid-point colour of a bucket for its legend swatch. */
export function bucketColor(key: string, theme: Theme): string {
  const b = USAGE_BUCKETS.find((x) => x.key === key);
  if (!b) return seqColor(0, theme);
  return seqColor(b.hi === 0 ? 0 : (b.lo + b.hi) / 2, theme);
}
