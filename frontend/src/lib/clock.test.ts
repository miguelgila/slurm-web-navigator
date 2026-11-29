import { describe, expect, it } from "vitest";
import { median, offsetFromDate } from "./clock";

describe("offsetFromDate", () => {
  it("returns null without a usable header", () => {
    expect(offsetFromDate(null, 0, 0)).toBeNull();
    expect(offsetFromDate("not a date", 0, 0)).toBeNull();
  });
  it("is server time (mid-second) minus the request midpoint", () => {
    const server = Date.parse("Sun, 29 Nov 2026 12:00:00 GMT");
    // Client clock 60 s behind; request took 200 ms.
    const sent = server - 60_000;
    expect(offsetFromDate("Sun, 29 Nov 2026 12:00:00 GMT", sent, sent + 200)).toBe(60_000 + 500 - 100);
  });
});

describe("median", () => {
  it("handles empty, odd and even inputs", () => {
    expect(median([])).toBe(0);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});
