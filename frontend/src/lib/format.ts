// Small, pure formatting helpers. All inputs may be null: null renders as an em dash.

export const DASH = "—";

const intFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return DASH;
  return intFmt.format(n);
}

/** Compact count: 950, 12.3k, 4.1M. */
export function fmtCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return DASH;
  const a = Math.abs(n);
  if (a < 10_000) return intFmt.format(n);
  // Decide the unit after rounding so 999,999 prints as 1M, not 1000k.
  const k = trim(n / 1000, a < 100_000 ? 1 : 0);
  if (Math.abs(Number(k)) < 1000) return `${k}k`;
  return `${trim(n / 1_000_000, a < 99_950_000 ? 1 : 0)}M`;
}

function trim(n: number, digits: number): string {
  return n.toFixed(digits).replace(/\.0$/, "");
}

/** Memory given in MiB, printed with binary units. */
export function fmtMem(mib: number | null | undefined): string {
  if (mib === null || mib === undefined || !Number.isFinite(mib)) return DASH;
  const units = ["MiB", "GiB", "TiB", "PiB"];
  let v = mib;
  let i = 0;
  const digitsFor = (x: number, unit: number) => (unit === 0 || Math.abs(x) >= 100 ? 0 : 1);
  // Move up a unit when the value, once rounded for display, would reach 1024.
  while (i < units.length - 1 && Math.abs(Number(trim(v, digitsFor(v, i)))) >= 1024) {
    v /= 1024;
    i++;
  }
  return `${trim(v, digitsFor(v, i))} ${units[i]}`;
}

export function fmtPct(fraction: number | null | undefined, digits = 0): string {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return DASH;
  return `${(fraction * 100).toFixed(digits)}%`;
}

/** Fraction alloc/total, 0 when total is 0 or unknown. */
export function ratio(alloc: number | null | undefined, total: number | null | undefined): number {
  if (!alloc || !total || total <= 0) return 0;
  return Math.max(0, Math.min(1, alloc / total));
}

/** Duration in seconds as Slurm-like text: 45s, 12m, 3h05m, 2d04h. */
export function fmtDuration(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s) || s < 0) return DASH;
  s = Math.floor(s);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, "0");
  if (h < 24) return `${h}h${mm}m`;
  const d = Math.floor(h / 24);
  const hh = String(h % 24).padStart(2, "0");
  return `${d}d${hh}h`;
}

/** Slurm style limit D-HH:MM:SS, used where precision matters. */
export function fmtClock(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s) || s < 0) return DASH;
  s = Math.floor(s);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const hms = [h, m, sec].map((x) => String(x).padStart(2, "0")).join(":");
  return d > 0 ? `${d}-${hms}` : hms;
}

/** Age relative to now (both unix seconds): "just now", "40s ago", "3m ago". */
export function fmtAge(ts: number | null | undefined, now: number): string {
  if (ts === null || ts === undefined) return "never";
  const d = Math.max(0, Math.floor(now - ts));
  if (d < 5) return "just now";
  return `${fmtDuration(d)} ago`;
}

/** How often a cluster is refreshed: "every 20s", or "every 20s, jobs every 120s". */
export function fmtRefresh(pollInterval: number, jobsInterval: number): string {
  const every = `every ${pollInterval}s`;
  return jobsInterval > pollInterval ? `${every}, jobs every ${jobsInterval}s` : every;
}

/** Relative time either side of now: "in 2h05m" or "3d04h ago". */
export function fmtRelative(ts: number | null | undefined, now: number): string {
  if (ts === null || ts === undefined) return DASH;
  if (Math.abs(ts - now) < 5) return "now";
  const d = Math.trunc(ts - now);
  return d > 0 ? `in ${fmtDuration(d)}` : `${fmtDuration(-d)} ago`;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Local date-time, compact. With `now`: "14:05" today, "Nov 28 14:05" this year,
 * otherwise (or without `now`) "2026-11-29 14:05".
 */
export function fmtTime(ts: number | null | undefined, now?: number): string {
  if (ts === null || ts === undefined || ts <= 0) return DASH;
  const d = new Date(ts * 1000);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (now !== undefined) {
    const n = new Date(now * 1000);
    if (n.getFullYear() === d.getFullYear()) {
      if (n.getMonth() === d.getMonth() && n.getDate() === d.getDate()) return hm;
      return `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`;
    }
  }
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
}

export function fmtList(v: string[] | string | null | undefined): string {
  if (v === null || v === undefined) return DASH;
  if (typeof v === "string") return v || DASH;
  return v.length ? v.join(", ") : DASH;
}

export function asList(v: string[] | string | null | undefined): string[] {
  if (v === null || v === undefined) return [];
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
  return v;
}

/** Renders a free-form limits value: numbers get separators, objects become k=v. */
export function fmtLimitValue(v: unknown): string {
  if (v === null || v === undefined) return DASH;
  if (typeof v === "number") return fmtInt(v);
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.map(fmtLimitValue).join(", ");
  if (typeof v === "object") {
    return Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => `${k}=${fmtLimitValue(x)}`)
      .join(", ");
  }
  return String(v);
}

/** Turns snake_case keys into readable labels: max_jobs_per_user -> max jobs per user. */
export function humanKey(k: string): string {
  return k.replace(/_/g, " ");
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

/**
 * Label and display value for one entry of a free-form limits map.
 * Keys ending in `_s` hold seconds (shown as a duration, suffix dropped);
 * keys ending in `_mins` hold TRES-minutes; anything else is a count or TRES string.
 */
export function fmtLimit(key: string, value: unknown): { label: string; value: string } {
  if (key.endsWith("_s")) {
    const v = typeof value === "number" ? fmtDuration(value) : fmtLimitValue(value);
    return { label: humanKey(key.slice(0, -2)), value: v };
  }
  if (key.endsWith("_mins")) {
    return { label: `${humanKey(key.slice(0, -5))} (TRES-minutes)`, value: fmtLimitValue(value) };
  }
  return { label: humanKey(key), value: fmtLimitValue(value) };
}
