import { describe, expect, it } from "vitest";
import { compressHostlist, expandHostlist, hostSetMatcher, nameMatcher } from "./hostlist";

describe("expandHostlist", () => {
  it("returns [] for empty input", () => {
    expect(expandHostlist("")).toEqual([]);
    expect(expandHostlist(null)).toEqual([]);
    expect(expandHostlist(undefined)).toEqual([]);
  });

  it("expands a range keeping zero padding", () => {
    expect(expandHostlist("nid[001000-001003]")).toEqual(["nid001000", "nid001001", "nid001002", "nid001003"]);
    expect(expandHostlist("n[8-11]")).toEqual(["n8", "n9", "n10", "n11"]);
    expect(expandHostlist("n[08-11]")).toEqual(["n08", "n09", "n10", "n11"]);
  });

  it("expands comma lists inside brackets", () => {
    expect(expandHostlist("nid[001-002,005,010-011]")).toEqual(["nid001", "nid002", "nid005", "nid010", "nid011"]);
  });

  it("expands several bracket groups as a cartesian product", () => {
    expect(expandHostlist("r[1-2]n[01-02]")).toEqual(["r1n01", "r1n02", "r2n01", "r2n02"]);
    expect(expandHostlist("x[1-2]c0s[3-4]b0")).toEqual(["x1c0s3b0", "x1c0s4b0", "x2c0s3b0", "x2c0s4b0"]);
  });

  it("keeps plain names", () => {
    expect(expandHostlist("login01")).toEqual(["login01"]);
  });

  it("handles mixed lists separated by top-level commas", () => {
    expect(expandHostlist("nid[001-002],login01, gpu[1,3]")).toEqual(["nid001", "nid002", "login01", "gpu1", "gpu3"]);
  });

  it("keeps malformed pieces verbatim", () => {
    expect(expandHostlist("nid[a-b]")).toEqual(["nid[a-b]"]);
    expect(expandHostlist("nid[5-3]")).toEqual(["nid[5-3]"]);
    expect(expandHostlist("nid[001-]")).toEqual(["nid[001-]"]);
    expect(expandHostlist("nid[001")).toEqual(["nid[001"]);
    expect(expandHostlist("nid[1-2],bad[x],ok")).toEqual(["nid1", "nid2", "bad[x]", "ok"]);
  });
});

describe("compressHostlist", () => {
  it("returns an empty string for no names", () => {
    expect(compressHostlist([])).toBe("");
  });

  it("compresses consecutive names into a range", () => {
    expect(compressHostlist(["nid001", "nid002", "nid003"])).toBe("nid[001-003]");
  });

  it("keeps gaps as separate ranges and singles", () => {
    expect(compressHostlist(["nid001", "nid002", "nid003", "nid005", "nid007", "nid008"])).toBe("nid[001-003,005,007-008]");
  });

  it("leaves a single numbered name unbracketed", () => {
    expect(compressHostlist(["login01"])).toBe("login01");
  });

  it("groups by prefix and digit width, in first-seen order", () => {
    expect(compressHostlist(["gpu01", "nid001", "gpu02", "nid002", "n1", "n01", "login"])).toBe(
      "gpu[01-02],nid[001-002],n1,n01,login",
    );
  });

  it("sorts numbers within a group and drops duplicates", () => {
    expect(compressHostlist(["nid003", "nid001", "nid002", "nid001"])).toBe("nid[001-003]");
  });

  it("round trips with expandHostlist", () => {
    const names = ["nid001000", "nid001001", "nid001002", "nid001010", "login01", "gpu7", "gpu8", "r1n01"];
    const expr = compressHostlist(names);
    expect(new Set(expandHostlist(expr))).toEqual(new Set(names));
    expect(expandHostlist(expr)).toHaveLength(names.length);

    const big = expandHostlist("nid[000001-000500,000700-000900]");
    expect(compressHostlist(big)).toBe("nid[000001-000500,000700-000900]");
  });
});

describe("nameMatcher", () => {
  const names = ["nid001000", "nid001001", "nid001099", "login01", "gpu-01", "gpu-12", "GH200-a"];
  const run = (q: string) => names.filter(nameMatcher(q));

  it("matches everything for an empty query", () => {
    expect(run("")).toEqual(names);
    expect(run("   ")).toEqual(names);
  });

  it("matches substrings case-insensitively", () => {
    expect(run("LOGIN")).toEqual(["login01"]);
    expect(run("gh200")).toEqual(["GH200-a"]);
    expect(run("0010")).toEqual(["nid001000", "nid001001", "nid001099"]);
  });

  it("supports globs anchored on the whole name", () => {
    expect(run("gpu-??")).toEqual(["gpu-01", "gpu-12"]);
    expect(run("nid*99")).toEqual(["nid001099"]);
    expect(run("gpu-?")).toEqual([]);
    expect(run("gh*")).toEqual(["GH200-a"]);
  });

  it("treats glob metacharacters other than * and ? literally", () => {
    expect(nameMatcher("a.c*")("abcd")).toBe(false);
    expect(nameMatcher("a.c*")("a.cd")).toBe(true);
  });

  it("matches hostlist expressions exactly", () => {
    expect(run("nid[001000-001001]")).toEqual(["nid001000", "nid001001"]);
    expect(run("nid[001099]")).toEqual(["nid001099"]);
  });

  it("ORs multiple tokens separated by spaces or commas", () => {
    expect(run("login gpu-1?")).toEqual(["login01", "gpu-12"]);
    expect(run("login,nid[001099]")).toEqual(["nid001099", "login01"]);
  });
});

describe("compressHostlist matches the backend (swn/hostlist.py)", () => {
  // Vectors produced by running backend/swn/hostlist.py compress().
  const cases: [string[], string][] = [
    [["n1", "n2", "n3", "n5"], "n[1-3,5]"],
    [["n01", "n02", "n1"], "n[01-02],n1"],
    [["a", "b"], "a,b"],
    [["n9", "n10", "n11"], "n[9-11]"],
    [["n009", "n010"], "n[009-010]"],
    [["x1y2", "x1y3"], "x1y[2-3]"],
    [["n1", "n1"], "n1"],
    [["n0", "n00", "n000"], "n0,n00,n000"],
    [["a", "a"], "a"],
  ];
  for (const [names, want] of cases) {
    it(`${JSON.stringify(names)} -> ${want}`, () => expect(compressHostlist(names)).toBe(want));
  }
});

describe("hostSetMatcher", () => {
  it("matches only the exact names of the expression", () => {
    const m = hostSetMatcher("node[1-2],login1");
    expect(m("node1")).toBe(true);
    expect(m("node2")).toBe(true);
    expect(m("login1")).toBe(true);
    expect(m("node10")).toBe(false);
    expect(m("node12")).toBe(false);
  });
  it("matches a single plain name exactly, not as a substring", () => {
    const m = hostSetMatcher("node1");
    expect(m("node1")).toBe(true);
    expect(m("node10")).toBe(false);
  });
});
