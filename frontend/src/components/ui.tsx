// Small presentational building blocks shared across views.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DASH, fmtPct, ratio } from "../lib/format";
import { jobTone } from "../lib/jobs";

const WIDE_KEY = "swn.drawer.wide";

function readWide(): boolean {
  try {
    return localStorage.getItem(WIDE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeWide(v: boolean) {
  try {
    if (v) localStorage.setItem(WIDE_KEY, "1");
    else localStorage.removeItem(WIDE_KEY);
  } catch {
    // storage unavailable
  }
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Modal side panel. Rendered into <body> so the app root can be made inert while it is open:
 * the background is neither clickable nor reachable with Tab or a screen reader, focus stays
 * inside the panel (Tab wraps), Escape closes it, and focus returns to where it was.
 */
export function Drawer(props: {
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  label: string;
  /** Offers a widen/narrow toggle (remembered in this browser). */
  expandable?: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(readWide);
  // Callers pass a new closure on every render; keep the latest without re-running the focus effect.
  const closeRef = useRef(props.onClose);
  useEffect(() => {
    closeRef.current = props.onClose;
  });
  const { onClose } = props;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const root = document.getElementById("root");
    const wasInert = root?.inert ?? false;
    if (root) root.inert = true;
    ref.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab" || !ref.current) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) {
        e.preventDefault();
        ref.current.focus();
        return;
      }
      const first = items[0] as HTMLElement;
      const last = items[items.length - 1] as HTMLElement;
      const active = document.activeElement;
      const inside = ref.current.contains(active);
      if (e.shiftKey && (active === first || active === ref.current || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (root) root.inert = wasInert;
      if (prev && document.contains(prev)) prev.focus();
    };
  }, []);
  return createPortal(
    <>
      <div className="drawer-scrim" onClick={() => onClose()} aria-hidden="true" />
      <aside
        className={`drawer${props.expandable ? " roomy" : ""}${props.expandable && wide ? " wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.label}
        tabIndex={-1}
        ref={ref}
      >
        <header className="drawer-head">
          <div className="drawer-titles">
            <h2>{props.title}</h2>
            {props.subtitle ? <div className="drawer-sub">{props.subtitle}</div> : null}
          </div>
          {props.expandable ? (
            <button
              type="button"
              className="icon-btn drawer-widen"
              aria-pressed={wide}
              aria-label={wide ? "Make the panel narrower" : "Make the panel wider"}
              title={wide ? "Narrower" : "Wider"}
              onClick={() => {
                setWide(!wide);
                writeWide(!wide);
              }}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                {wide ? (
                  <path d="M10 3l-4 5 4 5M14 8H6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                ) : (
                  <path d="M6 3l4 5-4 5M2 8h8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                )}
              </svg>
            </button>
          ) : null}
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close details">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="drawer-body">{props.children}</div>
      </aside>
    </>,
    document.body,
  );
}

/** Definition list of label/value pairs. */
export function Facts(props: { items: [string, ReactNode][]; cols?: 1 | 2 }) {
  return (
    <dl className={`facts${props.cols === 1 ? " one" : ""}`}>
      {props.items.map(([k, v]) => (
        <div key={k} className="fact">
          <dt>{k}</dt>
          <dd>{v === null || v === undefined || v === "" ? DASH : v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Section(props: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="dsec">
      <h3>
        <span>{props.title}</span>
        {props.aside ? <span className="dsec-aside">{props.aside}</span> : null}
      </h3>
      {props.children}
    </section>
  );
}

/** Thin horizontal meter. `tone` picks the fill colour. */
export function Meter(props: { value: number; tone?: "cpu" | "mem" | "gpu" | "run" | "neutral"; label: string; thin?: boolean }) {
  const pct = Math.max(0, Math.min(1, props.value || 0));
  return (
    <div
      className={`meter t-${props.tone ?? "neutral"}${props.thin ? " thin" : ""}`}
      role="meter"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct * 100)}
    >
      <div className="meter-fill" style={{ width: `${pct * 100}%` }} />
    </div>
  );
}

/** A labelled usage bar: "CPU  72%  [=====    ]  1.2M / 1.6M". */
export function UsageRow(props: {
  label: string;
  /** null = unknown; shown as n/a, never as 0. */
  alloc: number | null;
  total: number;
  tone: "cpu" | "mem" | "gpu";
  fmt: (n: number) => string;
}) {
  const known = props.alloc !== null;
  const r = known ? ratio(props.alloc, props.total) : 0;
  return (
    <div className="usage-row">
      <div className="usage-label" title={props.label}>
        {props.label}
      </div>
      <div className="usage-pct num">{!known ? NA : props.total ? fmtPct(r) : DASH}</div>
      <Meter value={r} tone={props.tone} label={`${props.label} allocated`} />
      <div className="usage-abs num">
        {props.alloc === null ? NA : props.fmt(props.alloc)} <span className="dim">/ {props.fmt(props.total)}</span>
      </div>
    </div>
  );
}

/** Text for a value the server reports as unknown. */
export const NA = "n/a";

export function JobState(props: { state: string }) {
  return <span className={`jstate tone-${jobTone(props.state)}`}>{props.state.toLowerCase()}</span>;
}

export function Chip(props: { label: string; value: string; onRemove: () => void }) {
  return (
    <span className="chip">
      <span className="chip-k">{props.label}</span>
      <span className="chip-v">{props.value}</span>
      <button type="button" className="chip-x" onClick={props.onRemove} aria-label={`Remove filter ${props.label} ${props.value}`}>
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
    </span>
  );
}

export function Empty(props: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-title">{props.title}</div>
      {props.children ? <div className="empty-body">{props.children}</div> : null}
    </div>
  );
}

export function Loading(props: { what: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      Loading {props.what}…
    </div>
  );
}

/** Error that replaces content: only when there is nothing to show at all. */
export function LoadError(props: { what: string; error: string }) {
  return (
    <Empty title={`Could not load ${props.what}`}>
      <code>{props.error}</code>
    </Empty>
  );
}

export function Segmented<T extends string>(props: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={props.value === o.value}
          className={props.value === o.value ? "on" : ""}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Pre(props: { children: ReactNode }) {
  return <pre className="pre">{props.children}</pre>;
}
