import type { Node } from "../api/types";
import { fmtInt, fmtMem, fmtPct, ratio } from "../lib/format";
import { useTheme } from "../lib/theme";
import { stateStyle } from "../lib/colors";
import { tipPosition } from "../lib/layout";

/** Floating summary of a node at viewport coordinates (position: fixed), kept inside the window. */
export function NodeTooltip(props: { node: Node; x: number; y: number }) {
  const { node: n } = props;
  const { theme } = useTheme();
  const st = stateStyle(n.state, theme);
  const W = 280;
  const H = 210;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = tipPosition(props.x, W, vw, 16, 12);
  const top = tipPosition(props.y, H, vh, 16, 8);
  return (
    <div className="tip" style={{ left, top, width: W }} role="tooltip">
      <div className="tip-head">
        <span className="tip-name">{n.name}</span>
        <span className="tip-state">
          <span className={`sw g-${st.glyph}`} style={{ background: st.strong }} aria-hidden="true" />
          {st.label}
        </span>
      </div>
      {n.flags.length ? <div className="tip-flags">{n.flags.join(" · ")}</div> : null}
      {n.reason ? <div className="tip-reason">{n.reason}</div> : null}
      <dl className="tip-grid">
        <dt>CPUs</dt>
        <dd className="num">
          {fmtInt(n.cpus.alloc)} / {fmtInt(n.cpus.total)} <span className="dim">{fmtPct(ratio(n.cpus.alloc, n.cpus.total))}</span>
        </dd>
        <dt>Memory</dt>
        <dd className="num">
          {fmtMem(n.memory_mb.alloc)} / {fmtMem(n.memory_mb.total)}{" "}
          <span className="dim">{fmtPct(ratio(n.memory_mb.alloc, n.memory_mb.total))}</span>
        </dd>
        {n.gpus.map((g) => (
          <GpuLine key={g.model} model={g.model} alloc={g.alloc} total={g.total} />
        ))}
        <dt>Load</dt>
        <dd className="num">{n.cpu_load === null ? "—" : n.cpu_load.toFixed(1)}</dd>
        <dt>Partitions</dt>
        <dd>{n.partitions.join(", ") || "—"}</dd>
        <dt>Jobs</dt>
        <dd className="num">{fmtInt(n.jobs.length)}</dd>
      </dl>
    </div>
  );
}

function GpuLine(props: { model: string; alloc: number | null; total: number }) {
  const alloc = props.alloc ?? 0;
  return (
    <>
      <dt>GPU {props.model}</dt>
      <dd className="num">
        <span className="pips" aria-hidden="true">
          {Array.from({ length: Math.min(props.total, 16) }, (_, i) => (
            <span key={i} className={props.alloc === null ? "pip unk" : i < alloc ? "pip on" : "pip"} />
          ))}
        </span>
        {props.alloc === null ? "n/a" : props.alloc} / {props.total}
      </dd>
    </>
  );
}

