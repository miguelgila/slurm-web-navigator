import { describe, expect, it } from "vitest";
import { compareValues, formatSort, parseSort, sortBy, toggleSort, type SortValue } from "./sort";

describe("parseSort / formatSort", () => {
  const fallback = { key: "name", desc: false };

  it("parses ascending and descending specs", () => {
    expect(parseSort("cpus", fallback)).toEqual({ key: "cpus", desc: false });
    expect(parseSort("-cpus", fallback)).toEqual({ key: "cpus", desc: true });
  });

  it("uses the fallback for empty input", () => {
    expect(parseSort("", fallback)).toBe(fallback);
    expect(parseSort(null, fallback)).toBe(fallback);
    expect(parseSort(undefined, fallback)).toBe(fallback);
  });

  it("round trips", () => {
    for (const s of ["cpus", "-cpus", "state"]) expect(formatSort(parseSort(s, fallback))).toBe(s);
    expect(formatSort({ key: "mem", desc: true })).toBe("-mem");
  });
});

describe("toggleSort", () => {
  it("flips the direction on the same column", () => {
    expect(toggleSort({ key: "a", desc: false }, "a")).toEqual({ key: "a", desc: true });
    expect(toggleSort({ key: "a", desc: true }, "a")).toEqual({ key: "a", desc: false });
  });

  it("starts a new column with firstDesc", () => {
    expect(toggleSort({ key: "a", desc: true }, "b")).toEqual({ key: "b", desc: false });
    expect(toggleSort({ key: "a", desc: false }, "b", true)).toEqual({ key: "b", desc: true });
  });
});

describe("compareValues", () => {
  const sorted = (vals: SortValue[], desc: boolean) => [...vals].sort((a, b) => compareValues(a, b, desc));

  it("orders numbers in both directions", () => {
    expect(sorted([3, 1, 2], false)).toEqual([1, 2, 3]);
    expect(sorted([3, 1, 2], true)).toEqual([3, 2, 1]);
  });

  it("puts null, undefined, empty and NaN last in both directions", () => {
    const vals: SortValue[] = [null, 2, undefined, 1, "", Number.NaN, 3];
    expect(sorted(vals, false).slice(0, 3)).toEqual([1, 2, 3]);
    expect(sorted(vals, true).slice(0, 3)).toEqual([3, 2, 1]);
    expect(compareValues(null, undefined, false)).toBe(0);
    expect(compareValues(null, 1, true)).toBeGreaterThan(0);
    expect(compareValues(1, null, true)).toBeLessThan(0);
  });

  it("compares strings numerically and case-insensitively", () => {
    expect(sorted(["nid10", "nid9", "nid100"], false)).toEqual(["nid9", "nid10", "nid100"]);
    expect(compareValues("abc", "ABC", false)).toBe(0);
    expect(sorted(["b", "A", "c"], true)).toEqual(["c", "b", "A"]);
  });

  it("orders booleans false before true", () => {
    expect(sorted([true, false], false)).toEqual([false, true]);
    expect(sorted([false, true], true)).toEqual([true, false]);
  });
});

describe("sortBy", () => {
  interface Row {
    id: number;
    v: number | null;
    name: string;
  }
  const rows: Row[] = [
    { id: 1, v: 2, name: "b" },
    { id: 2, v: 1, name: "z" },
    { id: 3, v: 2, name: "a" },
    { id: 4, v: null, name: "c" },
    { id: 5, v: 1, name: "y" },
  ];

  it("does not mutate the input", () => {
    const copy = rows.slice();
    sortBy(rows, (r) => r.v, false);
    expect(rows).toEqual(copy);
  });

  it("is stable for equal keys", () => {
    expect(sortBy(rows, (r) => r.v, false).map((r) => r.id)).toEqual([2, 5, 1, 3, 4]);
    expect(sortBy(rows, (r) => r.v, true).map((r) => r.id)).toEqual([1, 3, 2, 5, 4]);
  });

  it("uses the tie breaker ascending regardless of direction", () => {
    expect(sortBy(rows, (r) => r.v, false, (r) => r.name).map((r) => r.id)).toEqual([5, 2, 3, 1, 4]);
    expect(sortBy(rows, (r) => r.v, true, (r) => r.name).map((r) => r.id)).toEqual([3, 1, 5, 2, 4]);
  });
});
