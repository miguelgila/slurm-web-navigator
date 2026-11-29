import { describe, expect, it } from "vitest";
import { buildHash, parseHash } from "./router";

describe("parseHash", () => {
  it("parses cluster, view and params", () => {
    const r = parseHash("#/c/alps/nodes?q=nid&color=cpu");
    expect(r.cluster).toBe("alps");
    expect(r.view).toBe("nodes");
    expect(r.params.get("q")).toBe("nid");
    expect(r.params.get("color")).toBe("cpu");
  });

  it("works without the leading #", () => {
    expect(parseHash("/c/alps/jobs").view).toBe("jobs");
  });

  it("defaults to the overview", () => {
    expect(parseHash("#/c/alps")).toMatchObject({ cluster: "alps", view: "overview" });
    expect(parseHash("#/c/alps/").view).toBe("overview");
  });

  it("falls back to the overview for unknown views but keeps the params", () => {
    const r = parseHash("#/c/alps/bogus?x=1");
    expect(r.cluster).toBe("alps");
    expect(r.view).toBe("overview");
    expect(r.params.get("x")).toBe("1");
  });

  it("has no cluster outside /c/{id}", () => {
    for (const h of ["", "#", "#/", "#/c", "#/c/", "#/x/alps/nodes"]) {
      const r = parseHash(h);
      expect(r.cluster, h).toBeNull();
      expect(r.view).toBe("overview");
    }
  });

  it("decodes cluster ids", () => {
    expect(parseHash("#/c/my%20cluster/qos").cluster).toBe("my cluster");
    expect(parseHash("#/c/a%2Fb/qos")).toMatchObject({ cluster: "a/b", view: "qos" });
  });
});

describe("buildHash", () => {
  it("builds a hash without params", () => {
    expect(buildHash("alps", "nodes")).toBe("#/c/alps/nodes");
    expect(buildHash("alps", "overview", {})).toBe("#/c/alps/overview");
  });

  it("encodes the cluster id", () => {
    expect(buildHash("a/b c", "jobs")).toBe("#/c/a%2Fb%20c/jobs");
  });

  it("drops null, undefined and empty params", () => {
    expect(buildHash("alps", "jobs", { q: "a b", user: null, state: "", qos: undefined, x: "1" })).toBe(
      "#/c/alps/jobs?q=a+b&x=1",
    );
  });

  it("accepts URLSearchParams", () => {
    expect(buildHash("alps", "jobs", new URLSearchParams("a=1&b=2"))).toBe("#/c/alps/jobs?a=1&b=2");
  });

  it("round trips with parseHash", () => {
    const params = { q: "nid[001-004] & more", show: "u1,u2", node: "x1000c0s0b0n0" };
    const r = parseHash(buildHash("weird/id ü", "nodes", params));
    expect(r.cluster).toBe("weird/id ü");
    expect(r.view).toBe("nodes");
    expect(Object.fromEntries(r.params)).toEqual(params);
  });
});

describe("parseHash regressions", () => {
  it("does not throw on malformed percent escapes", () => {
    expect(() => parseHash("#/c/%E0/nodes")).not.toThrow();
    const r = parseHash("#/c/%E0/nodes?q=%E0");
    expect(r.cluster).toBe("%E0");
    expect(r.view).toBe("nodes");
  });
});
