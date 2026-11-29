import { describe, expect, it } from "vitest";
import type { Account } from "../api/types";
import { allAccountNames, flattenTree, searchTree } from "./accounts";

function account(name: string, children: Account[] = [], over: Partial<Account> = {}): Account {
  return {
    name,
    description: null,
    organization: null,
    parent: null,
    children,
    users: [],
    limits: {},
    live: { running_jobs: 0, pending_jobs: 0, cpus: 0, gpus: 0 },
    ...over,
  };
}

const users = (...names: string[]) => names.map((name) => ({ name, default_qos: null, limits: {} }));

// root
// ├── physics           (users: alice, bob)
// │   ├── astro         (users: alice, carol)
// │   │   └── cosmo     (users: dave)
// │   └── hep
// └── chem              ("Chemistry lab", org "ETH", users: erin)
function tree(): Account[] {
  const cosmo = account("cosmo", [], { users: users("dave") });
  const astro = account("astro", [cosmo], { users: users("alice", "carol") });
  const hep = account("hep");
  const physics = account("physics", [astro, hep], { users: users("alice", "bob") });
  const chem = account("chem", [], { description: "Chemistry lab", organization: "ETH", users: users("erin") });
  return [account("root", [physics, chem])];
}

const sorted = (s: Set<string>) => [...s].sort();

describe("searchTree", () => {
  const roots = tree();

  it("returns null for an empty query", () => {
    expect(searchTree(roots, "")).toBeNull();
    expect(searchTree(roots, "   ")).toBeNull();
  });

  it("matches by name and shows ancestors and the whole subtree", () => {
    const m = searchTree(roots, "ASTRO")!;
    expect(sorted(m.hits)).toEqual(["astro"]);
    expect(sorted(m.visible)).toEqual(["astro", "cosmo", "physics", "root"]);
    expect(sorted(m.expand)).toEqual(["physics", "root"]);
  });

  it("matches by description and organisation", () => {
    expect(sorted(searchTree(roots, "chemistry")!.hits)).toEqual(["chem"]);
    const m = searchTree(roots, "eth")!;
    expect(sorted(m.hits)).toEqual(["chem"]);
    expect(sorted(m.visible)).toEqual(["chem", "root"]);
    expect(sorted(m.expand)).toEqual(["root"]);
  });

  it("matches by user and expands the accounts holding the user", () => {
    const m = searchTree(roots, "dave")!;
    expect(sorted(m.hits)).toEqual(["cosmo"]);
    expect(sorted(m.visible)).toEqual(["astro", "cosmo", "physics", "root"]);
    expect(sorted(m.expand)).toEqual(["astro", "cosmo", "physics", "root"]);
  });

  it("handles several hits on one branch", () => {
    const m = searchTree(roots, "alice")!;
    expect(sorted(m.hits)).toEqual(["astro", "physics"]);
    expect(sorted(m.visible)).toEqual(["astro", "cosmo", "hep", "physics", "root"]);
    expect(m.visible.has("chem")).toBe(false);
    expect(sorted(m.expand)).toEqual(["astro", "physics", "root"]);
  });

  it("returns empty sets when nothing matches", () => {
    const m = searchTree(roots, "nobody")!;
    expect(m.hits.size + m.visible.size + m.expand.size).toBe(0);
  });
});

describe("flattenTree", () => {
  const roots = tree();
  const rows = (expanded: string[], visible: string[] | null = null) =>
    flattenTree(roots, new Set(expanded), visible ? new Set(visible) : null);

  it("shows only roots when nothing is expanded", () => {
    expect(rows([]).map((r) => r.account.name)).toEqual(["root"]);
  });

  it("follows expansion with depths", () => {
    expect(rows(["root", "physics"]).map((r) => [r.account.name, r.depth])).toEqual([
      ["root", 0],
      ["physics", 1],
      ["astro", 2],
      ["hep", 2],
      ["chem", 1],
    ]);
  });

  it("does not show children of collapsed accounts even if their descendants are expanded", () => {
    expect(rows(["physics", "astro"]).map((r) => r.account.name)).toEqual(["root"]);
  });

  it("respects the visibility set", () => {
    const all = allAccountNames(roots);
    expect(rows(all, ["root", "physics", "astro"]).map((r) => r.account.name)).toEqual(["root", "physics", "astro"]);
    expect(rows(all, ["physics"]).map((r) => r.account.name)).toEqual([]);
  });

  it("reports children, descendants and distinct subtree users", () => {
    const byName = new Map(rows(allAccountNames(roots)).map((r) => [r.account.name, r]));
    expect(byName.get("root")).toMatchObject({ hasChildren: true, descendants: 5, subtreeUsers: 5 });
    expect(byName.get("physics")).toMatchObject({ hasChildren: true, descendants: 3, subtreeUsers: 4 });
    expect(byName.get("astro")).toMatchObject({ hasChildren: true, descendants: 1, subtreeUsers: 3 });
    expect(byName.get("hep")).toMatchObject({ hasChildren: false, descendants: 0, subtreeUsers: 0 });
    expect(byName.get("chem")).toMatchObject({ hasChildren: false, descendants: 0, subtreeUsers: 1 });
  });

  it("works with search results", () => {
    const m = searchTree(roots, "dave")!;
    expect(flattenTree(roots, m.expand, m.visible).map((r) => r.account.name)).toEqual([
      "root",
      "physics",
      "astro",
      "cosmo",
    ]);
  });
});

describe("allAccountNames", () => {
  it("lists every account depth first", () => {
    expect(allAccountNames(tree())).toEqual(["root", "physics", "astro", "cosmo", "hep", "chem"]);
    expect(allAccountNames([])).toEqual([]);
  });
});
