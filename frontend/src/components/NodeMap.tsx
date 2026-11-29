// Canvas node map. The canvas stays the size of the viewport (sticky) and is redrawn for the
// scrolled region only, so the cost depends on what is visible, not on the cluster size.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import type { Node } from "../api/types";
import { catColor, seqColor, statePalette, type StateStyle, type Theme } from "../lib/colors";
import { computeLayout, hitTest, slotPosition, type Group, type Layout, type LayoutGroup } from "../lib/layout";
import { cpuFraction, gpuFraction, gpuTotals, isUnavailable, memFraction, type ColorMode } from "../lib/nodes";
import { NodeTooltip } from "./NodeTooltip";

interface Props {
  nodes: readonly Node[];
  groups: readonly Group[];
  /** 1 = matches the current filter. null = no filter. */
  match: Uint8Array | null;
  mode: ColorMode;
  cell: number;
  partitionIndex: ReadonlyMap<string, number>;
  selected: string | null;
  theme: Theme;
  onSelect: (name: string) => void;
  onGroupClick: (group: LayoutGroup, names: string[]) => void;
  onCellChange: (cell: number) => void;
}

const PAD = 12;

interface UiColors {
  text: string;
  muted: string;
  frame: string;
  frameFill: string;
  bg: string;
  focus: string;
  gpu: string;
  gpuFree: string;
  na: string;
  none: string;
}

function readUiColors(el: HTMLElement): UiColors {
  const cs = getComputedStyle(el);
  const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
  return {
    text: v("--text", "#1b1f24"),
    muted: v("--text-2", "#5c636b"),
    frame: v("--line", "#d9dcdf"),
    frameFill: v("--surface-2", "#f3f4f5"),
    bg: v("--surface", "#ffffff"),
    focus: v("--accent", "#2563eb"),
    gpu: v("--gpu", "#d98c00"),
    gpuFree: v("--gpu-free", "#ffffff"),
    na: v("--na", "#a3a8ae"),
    none: v("--none", "#e7e9eb"),
  };
}

export function NodeMap(props: Props) {
  const { nodes, groups, match, mode, cell, partitionIndex, selected, theme, onSelect, onGroupClick, onCellChange } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [scroll, setScroll] = useState({ x: 0, y: 0 });
  // mx/my: pointer in canvas coordinates (hit testing); cx/cy: pointer in viewport coordinates (tooltip).
  const [hover, setHover] = useState<{ slot: number; index: number; mx: number; my: number; cx: number; cy: number } | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [colors, setColors] = useState<UiColors | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (wrap.current) setColors(readUiColors(wrap.current));
  }, [theme]);

  const layout: Layout = useMemo(() => computeLayout(groups, { width: Math.max(200, size.w - 2 * PAD), cell }), [groups, size.w, cell]);

  // Slot of every node index, for selection and keyboard navigation.
  const slotOf = useMemo(() => {
    const s = new Int32Array(nodes.length).fill(-1);
    layout.order.forEach((idx, slot) => {
      s[idx] = slot;
    });
    return s;
  }, [layout, nodes.length]);

  const selectedSlot = useMemo(() => {
    if (!selected) return -1;
    const i = nodes.findIndex((n) => n.name === selected);
    return i >= 0 ? (slotOf[i] ?? -1) : -1;
  }, [selected, nodes, slotOf]);

  const draw = useCallback(() => {
    const cv = canvas.current;
    if (!cv || !colors) return;
    const dpr = window.devicePixelRatio || 1;
    const W = size.w;
    const H = size.h;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // Layout coordinates -> canvas: subtract scroll, add padding.
    const ox = PAD - scroll.x;
    const oy = PAD - scroll.y;
    const top = scroll.y - PAD;
    const bottom = scroll.y + H;
    const palette = statePalette(theme);

    // Group frames and labels.
    ctx.textBaseline = "middle";
    for (const g of layout.groups) {
      if (g.y > bottom || g.y + g.h < top) continue;
      const x = ox + g.x;
      const y = oy + g.y;
      if (!g.leaf) {
        ctx.fillStyle = colors.frameFill;
        roundRect(ctx, x, y, g.w, g.h, 6);
        ctx.fill();
        ctx.strokeStyle = colors.frame;
        ctx.lineWidth = 1;
        roundRect(ctx, x + 0.5, y + 0.5, g.w - 1, g.h - 1, 6);
        ctx.stroke();
      }
      const fs = g.leaf ? 10.5 : g.depth === 0 ? 12.5 : 11.5;
      ctx.fillStyle = g.leaf ? colors.muted : colors.text;
      const lx = x + (g.leaf ? 0 : 8);
      const ly = y + g.header / 2 + (g.leaf ? -1 : 1);
      const maxW = g.w - (g.leaf ? 0 : 16);
      const countText = String(g.count);
      ctx.font = `${g.leaf ? 500 : 600} ${fs}px system-ui, sans-serif`;
      const cw = ctx.measureText(countText).width;
      const name = fitText(ctx, g.name, maxW - cw - 6);
      ctx.fillText(name, lx, ly);
      if (maxW - ctx.measureText(name).width - cw > 8) {
        ctx.fillStyle = colors.muted;
        ctx.font = `400 ${fs - 1}px system-ui, sans-serif`;
        ctx.fillText(countText, lx + maxW - ctx.measureText(countText).width, ly);
      }
    }

    // Cells.
    const c = layout.cell;
    const step = c + layout.gap;
    const gpuH = c >= 12 ? 3 : c >= 6 ? 2 : 0;
    const glyphs = c >= 7;
    for (const b of layout.blocks) {
      const bTop = b.y;
      const bBottom = b.y + b.rows * step;
      if (bTop > bottom || bBottom < top) continue;
      const r0 = Math.max(0, Math.floor((top - b.y) / step));
      const r1 = Math.min(b.rows, Math.ceil((bottom - b.y) / step) + 1);
      for (let r = r0; r < r1; r++) {
        for (let col = 0; col < b.cols; col++) {
          const k = r * b.cols + col;
          if (k >= b.count) break;
          const slot = b.start + k;
          const idx = layout.order[slot] as number;
          const n = nodes[idx];
          if (!n) continue;
          const x = ox + b.x + col * step;
          const y = oy + b.y + r * step;
          const dim = match !== null && !match[idx];
          ctx.globalAlpha = dim ? 0.16 : 1;
          drawCell(ctx, n, x, y, c, mode, theme, palette[n.state] ?? palette.unknown, partitionIndex, colors, gpuH, glyphs);
        }
      }
    }
    ctx.globalAlpha = 1;

    // Hover, keyboard cursor and selection outlines.
    const outline = (slot: number, color: string, w: number) => {
      const p = slotPosition(layout, slot);
      if (!p) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.strokeRect(ox + p.x - w / 2 - 0.5, oy + p.y - w / 2 - 0.5, c + w + 1, c + w + 1);
    };
    if (hover) outline(hover.slot, colors.text, 1.5);
    if (cursor !== null && cursor !== hover?.slot) outline(cursor, colors.focus, 2);
    if (selectedSlot >= 0) outline(selectedSlot, colors.focus, 2.5);
  }, [colors, size, scroll, layout, nodes, match, mode, theme, partitionIndex, hover, cursor, selectedSlot]);

  useEffect(() => {
    const id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, [draw]);

  const toLayout = (e: MouseEvent) => {
    const rect = (canvas.current as HTMLCanvasElement).getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    return { mx, my, lx: mx + scroll.x - PAD, ly: my + scroll.y - PAD };
  };

  const onMove = (e: MouseEvent) => {
    const { mx, my, lx, ly } = toLayout(e);
    const h = hitTest(layout, lx, ly);
    if (h?.type === "node") {
      if (hover?.slot !== h.slot || Math.abs(hover.mx - mx) + Math.abs(hover.my - my) > 2) {
        setHover({ slot: h.slot, index: h.index, mx, my, cx: e.clientX, cy: e.clientY });
      }
      (canvas.current as HTMLCanvasElement).style.cursor = "pointer";
    } else {
      if (hover) setHover(null);
      (canvas.current as HTMLCanvasElement).style.cursor = h?.type === "group" ? "pointer" : "default";
    }
  };

  const onClick = (e: MouseEvent) => {
    const { lx, ly } = toLayout(e);
    const h = hitTest(layout, lx, ly);
    if (h?.type === "node") {
      const n = nodes[h.index];
      if (n) onSelect(n.name);
      setCursor(h.slot);
    } else if (h?.type === "group") {
      const names: string[] = [];
      for (let s = h.group.start; s < h.group.end; s++) {
        const n = nodes[layout.order[s] as number];
        if (n) names.push(n.name);
      }
      onGroupClick(h.group, names);
    }
  };

  const onWheel = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    onCellChange(Math.round(cell + (e.deltaY < 0 ? 1 : -1)));
  };

  // Ctrl+wheel must be cancelable: React's wheel listener is passive, so attach natively.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const stop = (e: globalThis.WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    el.addEventListener("wheel", stop, { passive: false });
    return () => el.removeEventListener("wheel", stop);
  }, []);

  const scrollToSlot = (slot: number) => {
    const p = slotPosition(layout, slot);
    const el = wrap.current;
    if (!p || !el) return;
    const y = p.y + PAD;
    if (y < el.scrollTop) el.scrollTop = y - 20;
    else if (y + cell > el.scrollTop + el.clientHeight) el.scrollTop = y + cell - el.clientHeight + 20;
  };

  const blockCols = (slot: number) => {
    for (const b of layout.blocks) if (slot >= b.start && slot < b.start + b.count) return b.cols;
    return 1;
  };

  const onKey = (e: KeyboardEvent) => {
    const total = layout.order.length;
    if (!total) return;
    let cur = cursor ?? (selectedSlot >= 0 ? selectedSlot : -1);
    const moves: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: blockCols(Math.max(0, cur)),
      ArrowUp: -blockCols(Math.max(0, cur)),
    };
    if (e.key in moves) {
      e.preventDefault();
      cur = cur < 0 ? 0 : Math.max(0, Math.min(total - 1, cur + (moves[e.key] as number)));
      setCursor(cur);
      scrollToSlot(cur);
    } else if ((e.key === "Enter" || e.key === " ") && cur >= 0) {
      e.preventDefault();
      const n = nodes[layout.order[cur] as number];
      if (n) onSelect(n.name);
    } else if (e.key === "+" || e.key === "=") {
      onCellChange(cell + 1);
    } else if (e.key === "-") {
      onCellChange(cell - 1);
    }
  };

  const cursorNode = cursor !== null ? nodes[layout.order[cursor] as number] : undefined;
  const hoverNode = hover ? nodes[hover.index] : undefined;

  return (
    <div
      className="nodemap"
      ref={wrap}
      onScroll={(e) => {
        setScroll({ x: e.currentTarget.scrollLeft, y: e.currentTarget.scrollTop });
        // The cell under a still pointer changes while scrolling: drop the stale tooltip.
        setHover(null);
      }}
    >
      <div className="nodemap-spacer" style={{ height: layout.height + 2 * PAD }}>
        <canvas
          ref={canvas}
          className="nodemap-canvas"
          style={{ width: size.w, height: size.h }}
          tabIndex={0}
          role="img"
          aria-label={`Node map with ${layout.order.length} nodes. Use arrow keys to move between nodes, Enter to open details, plus and minus to change density.`}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
          onClick={onClick}
          onWheel={onWheel}
          onKeyDown={onKey}
          onBlur={() => setCursor(null)}
        />
      </div>
      {hoverNode && hover ? <NodeTooltip node={hoverNode} x={hover.cx} y={hover.cy} /> : null}
      <div className="sr-only" aria-live="polite">
        {cursorNode ? `${cursorNode.name}, ${cursorNode.state}, ${cursorNode.cpus.alloc} of ${cursorNode.cpus.total} CPUs allocated` : ""}
      </div>
    </div>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (maxW <= 0) return "";
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : "";
}

function drawCell(
  ctx: CanvasRenderingContext2D,
  n: Node,
  x: number,
  y: number,
  c: number,
  mode: ColorMode,
  theme: Theme,
  st: StateStyle,
  partitionIndex: ReadonlyMap<string, number>,
  ui: UiColors,
  gpuH: number,
  glyphs: boolean,
) {
  const unavailable = isUnavailable(n);
  if (mode === "state") {
    if (st.solid) {
      ctx.fillStyle = st.strong;
      ctx.fillRect(x, y, c, c);
    } else {
      ctx.fillStyle = st.tint;
      ctx.fillRect(x, y, c, c);
      const f = cpuFraction(n);
      if (f > 0) {
        const h = Math.max(1, Math.round(c * f));
        ctx.fillStyle = st.strong;
        ctx.fillRect(x, y + c - h, c, h);
      }
    }
  } else if (mode === "partition") {
    const p = n.partitions[0];
    ctx.fillStyle = p === undefined ? ui.none : catColor(partitionIndex.get(p) ?? 0, theme);
    ctx.fillRect(x, y, c, c);
  } else {
    if (mode === "gpu" && n.gpus.length === 0) {
      ctx.fillStyle = ui.none;
    } else if (unavailable) {
      ctx.fillStyle = ui.na;
    } else {
      const f = mode === "cpu" ? cpuFraction(n) : mode === "mem" ? memFraction(n) : gpuFraction(n);
      ctx.fillStyle = f === null ? ui.na : seqColor(f, theme);
    }
    ctx.fillRect(x, y, c, c);
  }

  // GPU strip along the top edge: one pip per GPU when there is room, a proportional bar otherwise.
  if (gpuH && n.gpus.length && mode !== "gpu") {
    const g = gpuTotals(n);
    if (g.total > 0) {
      ctx.fillStyle = ui.gpuFree;
      ctx.fillRect(x, y, c, gpuH);
      // Unknown allocation: leave the strip neutral rather than claiming 0 in use.
      ctx.fillStyle = g.alloc === null ? ui.na : ui.gpu;
      const used = g.alloc === null ? g.total : g.alloc;
      const pipGap = 1;
      const pipW = (c - (g.total - 1) * pipGap) / g.total;
      if (pipW >= 1.5) {
        for (let i = 0; i < used && i < g.total; i++) {
          ctx.fillRect(x + i * (pipW + pipGap), y, pipW, gpuH);
        }
      } else {
        ctx.fillRect(x, y, Math.round((c * used) / g.total), gpuH);
      }
    }
  }

  // Glyphs mark problem states (in every colour mode) without relying on hue.
  if (glyphs && st.glyph !== "none" && (mode === "state" || unavailable || n.state === "draining")) {
    const fg = theme === "dark" ? "rgba(0,0,0,0.7)" : "rgba(255,255,255,0.92)";
    ctx.strokeStyle = st.solid || mode !== "state" ? fg : st.strong;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = c >= 14 ? 1.6 : 1.2;
    const m = Math.max(2, c * 0.24);
    const top = y + (gpuH ? gpuH : 0);
    ctx.beginPath();
    switch (st.glyph) {
      case "cross":
        ctx.moveTo(x + m, top + m);
        ctx.lineTo(x + c - m, y + c - m);
        ctx.moveTo(x + c - m, top + m);
        ctx.lineTo(x + m, y + c - m);
        ctx.stroke();
        break;
      case "slash":
        ctx.moveTo(x + c - m, top + m);
        ctx.lineTo(x + m, y + c - m);
        ctx.stroke();
        break;
      case "dot":
        ctx.arc(x + c / 2, y + c / 2, Math.max(1, c * 0.14), 0, Math.PI * 2);
        ctx.fill();
        break;
      case "ring":
        ctx.arc(x + c / 2, y + c / 2 + (gpuH ? gpuH / 2 : 0), Math.max(1.5, c * 0.22), 0, Math.PI * 2);
        ctx.stroke();
        break;
    }
  }
}
