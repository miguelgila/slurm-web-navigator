// Sorting helpers shared by all tables. A sort spec is a column key, prefixed with "-" for descending.

export type SortValue = string | number | boolean | null | undefined;

export interface SortSpec {
  key: string;
  desc: boolean;
}

export function parseSort(s: string | null | undefined, fallback: SortSpec): SortSpec {
  if (!s) return fallback;
  return s.startsWith("-") ? { key: s.slice(1), desc: true } : { key: s, desc: false };
}

export function formatSort(s: SortSpec): string {
  return `${s.desc ? "-" : ""}${s.key}`;
}

/** Clicking a header: same column toggles direction, a new column starts with `firstDesc`. */
export function toggleSort(current: SortSpec, key: string, firstDesc = false): SortSpec {
  if (current.key === key) return { key, desc: !current.desc };
  return { key, desc: firstDesc };
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Compares two values; null/undefined/"" always sort last regardless of direction. */
export function compareValues(a: SortValue, b: SortValue, desc: boolean): number {
  const an = a === null || a === undefined || a === "" || (typeof a === "number" && Number.isNaN(a));
  const bn = b === null || b === undefined || b === "" || (typeof b === "number" && Number.isNaN(b));
  if (an || bn) return an === bn ? 0 : an ? 1 : -1;
  let r: number;
  if (typeof a === "number" && typeof b === "number") r = a - b;
  else if (typeof a === "boolean" && typeof b === "boolean") r = Number(a) - Number(b);
  else r = collator.compare(String(a), String(b));
  return desc ? -r : r;
}

/**
 * Stable sort by an accessor. Values are extracted once (Schwartzian transform)
 * so sorting 20k rows stays fast.
 */
export function sortBy<T>(rows: readonly T[], get: (row: T) => SortValue, desc: boolean, tie?: (row: T) => SortValue): T[] {
  const keyed = rows.map((row, i) => ({ row, i, v: get(row), t: tie ? tie(row) : null }));
  keyed.sort((x, y) => compareValues(x.v, y.v, desc) || (tie ? compareValues(x.t, y.t, false) : 0) || x.i - y.i);
  return keyed.map((k) => k.row);
}
