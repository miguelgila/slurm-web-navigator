import { describe, expect, it } from "vitest";
import {
  DASH,
  asList,
  fmtAge,
  fmtClock,
  fmtCompact,
  fmtDuration,
  fmtInt,
  fmtLimit,
  fmtLimitValue,
  fmtList,
  fmtMem,
  fmtRefresh,
  fmtPct,
  fmtRelative,
  fmtTime,
  humanKey,
  ratio,
} from "./format";

/** Local-time unix seconds, so assertions do not depend on the machine timezone. */
function ts(y: number, m: number, d: number, h = 0, mi = 0): number {
  return new Date(y, m, d, h, mi).getTime() / 1000;
}

describe("null handling", () => {
  it("renders the em dash for null, undefined and non-finite numbers", () => {
    for (const f of [fmtInt, fmtCompact, fmtMem, fmtPct, fmtDuration, fmtClock]) {
      expect(f(null)).toBe(DASH);
      expect(f(undefined)).toBe(DASH);
      expect(f(Number.NaN)).toBe(DASH);
      expect(f(Number.POSITIVE_INFINITY)).toBe(DASH);
    }
    expect(DASH).toBe("—");
  });
});

describe("fmtInt", () => {
  it("adds thousands separators and rounds", () => {
    expect(fmtInt(0)).toBe("0");
    expect(fmtInt(1234567)).toBe("1,234,567");
    expect(fmtInt(-4200)).toBe("-4,200");
    expect(fmtInt(12.6)).toBe("13");
  });
});

describe("fmtCompact", () => {
  it("keeps small numbers exact", () => {
    expect(fmtCompact(950)).toBe("950");
    expect(fmtCompact(9999)).toBe("9,999");
  });

  it("uses k with one decimal below 100k and none above", () => {
    expect(fmtCompact(10_000)).toBe("10k");
    expect(fmtCompact(12_345)).toBe("12.3k");
    expect(fmtCompact(123_456)).toBe("123k");
  });

  it("uses M for millions", () => {
    expect(fmtCompact(4_100_000)).toBe("4.1M");
    expect(fmtCompact(2_000_000)).toBe("2M");
    expect(fmtCompact(250_000_000)).toBe("250M");
  });

  it("handles negatives by magnitude", () => {
    expect(fmtCompact(-12_345)).toBe("-12.3k");
  });
});

describe("fmtMem", () => {
  it("keeps MiB as integers", () => {
    expect(fmtMem(0)).toBe("0 MiB");
    expect(fmtMem(512)).toBe("512 MiB");
  });

  it("switches to binary units at 1024", () => {
    expect(fmtMem(1024)).toBe("1 GiB");
    expect(fmtMem(1536)).toBe("1.5 GiB");
    expect(fmtMem(1024 * 1024)).toBe("1 TiB");
    expect(fmtMem(1024 * 1024 * 1024 * 2)).toBe("2 PiB");
  });

  it("drops the decimal from 100 upwards", () => {
    expect(fmtMem(100 * 1024)).toBe("100 GiB");
    expect(fmtMem(256_000)).toBe("250 GiB");
  });

  it("does not go beyond PiB", () => {
    expect(fmtMem(1024 ** 4 * 3)).toBe("3072 PiB");
  });
});

describe("fmtPct", () => {
  it("formats fractions as percentages", () => {
    expect(fmtPct(0)).toBe("0%");
    expect(fmtPct(0.5)).toBe("50%");
    expect(fmtPct(1)).toBe("100%");
    expect(fmtPct(0.1234, 1)).toBe("12.3%");
  });
});

describe("ratio", () => {
  it("returns alloc/total", () => {
    expect(ratio(5, 10)).toBe(0.5);
  });

  it("returns 0 for unknown or zero totals", () => {
    expect(ratio(5, 0)).toBe(0);
    expect(ratio(5, null)).toBe(0);
    expect(ratio(null, 10)).toBe(0);
    expect(ratio(0, 10)).toBe(0);
  });

  it("clamps to [0, 1]", () => {
    expect(ratio(20, 10)).toBe(1);
    expect(ratio(-5, 10)).toBe(0);
  });
});

describe("fmtDuration", () => {
  it("formats seconds, minutes, hours and days", () => {
    expect(fmtDuration(0)).toBe("0s");
    expect(fmtDuration(45)).toBe("45s");
    expect(fmtDuration(59.9)).toBe("59s");
    expect(fmtDuration(12 * 60)).toBe("12m");
    expect(fmtDuration(3 * 3600 + 5 * 60)).toBe("3h05m");
    expect(fmtDuration(2 * 86400 + 4 * 3600 + 59 * 60)).toBe("2d04h");
  });

  it("rejects negatives", () => {
    expect(fmtDuration(-1)).toBe(DASH);
  });
});

describe("fmtClock", () => {
  it("formats HH:MM:SS with an optional day prefix", () => {
    expect(fmtClock(0)).toBe("00:00:00");
    expect(fmtClock(3661)).toBe("01:01:01");
    expect(fmtClock(86400 + 3661)).toBe("1-01:01:01");
    expect(fmtClock(10 * 86400)).toBe("10-00:00:00");
  });

  it("rejects negatives", () => {
    expect(fmtClock(-5)).toBe(DASH);
  });
});

describe("fmtAge", () => {
  const now = 1_000_000;

  it("says never for null", () => {
    expect(fmtAge(null, now)).toBe("never");
    expect(fmtAge(undefined, now)).toBe("never");
  });

  it("says just now for the last few seconds and for the future", () => {
    expect(fmtAge(now - 3, now)).toBe("just now");
    expect(fmtAge(now + 60, now)).toBe("just now");
  });

  it("formats older timestamps as durations", () => {
    expect(fmtAge(now - 40, now)).toBe("40s ago");
    expect(fmtAge(now - 180, now)).toBe("3m ago");
  });
});

describe("fmtRelative", () => {
  const now = 1_000_000;

  it("returns the dash for null", () => {
    expect(fmtRelative(null, now)).toBe(DASH);
  });

  it("says now close to now", () => {
    expect(fmtRelative(now, now)).toBe("now");
    expect(fmtRelative(now + 4, now)).toBe("now");
    expect(fmtRelative(now - 4, now)).toBe("now");
  });

  it("formats future and past", () => {
    expect(fmtRelative(now + 2 * 3600 + 5 * 60, now)).toBe("in 2h05m");
    expect(fmtRelative(now - (3 * 86400 + 4 * 3600), now)).toBe("3d04h ago");
  });
});

describe("fmtTime", () => {
  it("returns the dash for missing or non-positive timestamps", () => {
    expect(fmtTime(null)).toBe(DASH);
    expect(fmtTime(0)).toBe(DASH);
  });

  it("prints the full date without now", () => {
    expect(fmtTime(ts(2026, 10, 29, 14, 5))).toBe("2026-11-29 14:05");
    expect(fmtTime(ts(2026, 0, 3, 9, 7))).toBe("2026-01-03 09:07");
  });

  it("prints only the time for today", () => {
    expect(fmtTime(ts(2026, 10, 29, 14, 5), ts(2026, 10, 29, 23, 0))).toBe("14:05");
  });

  it("prints month and day for this year", () => {
    expect(fmtTime(ts(2026, 10, 28, 14, 5), ts(2026, 10, 29, 10, 0))).toBe("Nov 28 14:05");
    expect(fmtTime(ts(2026, 9, 29, 8, 0), ts(2026, 10, 29, 8, 0))).toBe("Oct 29 08:00");
  });

  it("prints the full date for another year", () => {
    expect(fmtTime(ts(2025, 11, 31, 23, 59), ts(2026, 0, 1, 0, 1))).toBe("2025-12-31 23:59");
  });
});

describe("fmtList", () => {
  it("joins arrays and passes strings through", () => {
    expect(fmtList(["a", "b"])).toBe("a, b");
    expect(fmtList("x,y")).toBe("x,y");
  });

  it("returns the dash for empty values", () => {
    expect(fmtList(null)).toBe(DASH);
    expect(fmtList(undefined)).toBe(DASH);
    expect(fmtList("")).toBe(DASH);
    expect(fmtList([])).toBe(DASH);
  });
});

describe("asList", () => {
  it("splits comma separated strings, trimming and dropping blanks", () => {
    expect(asList(" a, b ,,c ")).toEqual(["a", "b", "c"]);
  });

  it("passes arrays through and maps null to []", () => {
    expect(asList(["x"])).toEqual(["x"]);
    expect(asList(null)).toEqual([]);
    expect(asList(undefined)).toEqual([]);
    expect(asList("")).toEqual([]);
  });
});

describe("fmtLimitValue", () => {
  it("formats scalars", () => {
    expect(fmtLimitValue(null)).toBe(DASH);
    expect(fmtLimitValue(undefined)).toBe(DASH);
    expect(fmtLimitValue(1234)).toBe("1,234");
    expect(fmtLimitValue("1G")).toBe("1G");
    expect(fmtLimitValue(true)).toBe("yes");
    expect(fmtLimitValue(false)).toBe("no");
  });

  it("formats arrays and objects recursively", () => {
    expect(fmtLimitValue([1, 2000])).toBe("1, 2,000");
    expect(fmtLimitValue({ cpu: 10, mem: "1G" })).toBe("cpu=10, mem=1G");
    expect(fmtLimitValue({ tres: { cpu: 1000 } })).toBe("tres=cpu=1,000");
  });
});

describe("humanKey", () => {
  it("replaces underscores with spaces", () => {
    expect(humanKey("max_jobs_per_user")).toBe("max jobs per user");
    expect(humanKey("grp")).toBe("grp");
  });
});

describe("rounding regressions", () => {
  it("fmtCompact picks the unit after rounding", () => {
    expect(fmtCompact(999_999)).toBe("1M");
    expect(fmtCompact(999_400)).toBe("999k");
    expect(fmtCompact(99_960_000)).toBe("100M");
    expect(fmtCompact(99_940_000)).toBe("99.9M");
  });

  it("fmtMem picks the unit after rounding", () => {
    expect(fmtMem(1023.9)).toBe("1 GiB");
    expect(fmtMem(1048575)).toBe("1 TiB");
    expect(fmtMem(1023)).toBe("1023 MiB");
  });

  it("fmtRelative treats the five seconds either side of now symmetrically", () => {
    expect(fmtRelative(95.5, 100)).toBe("now");
    expect(fmtRelative(104.5, 100)).toBe("now");
    expect(fmtRelative(94, 100)).toBe("6s ago");
    expect(fmtRelative(106, 100)).toBe("in 6s");
  });
});

describe("fmtLimit", () => {
  it("shows _s keys as durations and drops the suffix", () => {
    expect(fmtLimit("max_wall_clock_per_job_s", 86400)).toEqual({ label: "max wall clock per job", value: "1d00h" });
    expect(fmtLimit("grace_time_s", 300)).toEqual({ label: "grace time", value: "5m" });
  });
  it("labels _mins keys as TRES-minutes", () => {
    expect(fmtLimit("max_tres_per_job_mins", "cpu=1000")).toEqual({ label: "max tres per job (TRES-minutes)", value: "cpu=1000" });
  });
  it("leaves other keys as counts or TRES strings", () => {
    expect(fmtLimit("max_jobs_per_user", 1500)).toEqual({ label: "max jobs per user", value: "1,500" });
    expect(fmtLimit("max_tres_per_job", "cpu=256,gres/gpu=4")).toEqual({ label: "max tres per job", value: "cpu=256,gres/gpu=4" });
  });
});

describe("fmtRefresh", () => {
  it("names the poll interval", () => {
    expect(fmtRefresh(20, 20)).toBe("every 20s");
  });

  it("adds a slower job list", () => {
    expect(fmtRefresh(20, 120)).toBe("every 20s, jobs every 120s");
  });
});
