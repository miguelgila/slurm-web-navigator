// Account tree helpers: search with branch expansion, flattening for rendering.

import type { Account } from "../api/types";

export interface TreeMatch {
  /** Accounts to show (matching ones, their ancestors and their whole subtrees). */
  visible: Set<string>;
  /** Accounts that must be open to reveal the matches. */
  expand: Set<string>;
  /** Accounts that match directly (by name, description, organisation or a user). */
  hits: Set<string>;
}

function accountMatches(a: Account, q: string): boolean {
  return (
    a.name.toLowerCase().includes(q) ||
    (a.description ?? "").toLowerCase().includes(q) ||
    (a.organization ?? "").toLowerCase().includes(q) ||
    a.users.some((u) => u.name.toLowerCase().includes(q))
  );
}

/** Returns null for an empty query (show everything with the user's own expansion). */
export function searchTree(roots: readonly Account[], query: string): TreeMatch | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const visible = new Set<string>();
  const expand = new Set<string>();
  const hits = new Set<string>();

  function addSubtree(a: Account) {
    visible.add(a.name);
    for (const c of a.children) addSubtree(c);
  }

  // Returns true when a or a descendant matches.
  function walk(a: Account, ancestors: Account[]): boolean {
    const self = accountMatches(a, q);
    let below = false;
    for (const c of a.children) if (walk(c, [...ancestors, a])) below = true;
    if (self) {
      hits.add(a.name);
      addSubtree(a);
      // Reveal matching users inside the account.
      if (a.users.some((u) => u.name.toLowerCase().includes(q))) expand.add(a.name);
    }
    if (self || below) {
      visible.add(a.name);
      for (const p of ancestors) {
        visible.add(p.name);
        expand.add(p.name);
      }
      if (below) expand.add(a.name);
    }
    return self || below;
  }
  for (const r of roots) walk(r, []);
  return { visible, expand, hits };
}

export interface FlatRow {
  account: Account;
  depth: number;
  hasChildren: boolean;
  /** Number of descendant accounts. */
  descendants: number;
  /** Distinct users in the subtree. */
  subtreeUsers: number;
}

export function subtreeStats(a: Account): { descendants: number; users: Set<string> } {
  const users = new Set<string>(a.users.map((u) => u.name));
  let descendants = 0;
  for (const c of a.children) {
    const s = subtreeStats(c);
    descendants += 1 + s.descendants;
    for (const u of s.users) users.add(u);
  }
  return { descendants, users };
}

/** Flattens the tree into rows, honouring expansion and an optional visibility set. */
export function flattenTree(
  roots: readonly Account[],
  expanded: ReadonlySet<string>,
  visible: ReadonlySet<string> | null,
): FlatRow[] {
  const out: FlatRow[] = [];
  function walk(a: Account, depth: number) {
    if (visible && !visible.has(a.name)) return;
    const s = subtreeStats(a);
    out.push({
      account: a,
      depth,
      hasChildren: a.children.length > 0,
      descendants: s.descendants,
      subtreeUsers: s.users.size,
    });
    if (!expanded.has(a.name)) return;
    for (const c of a.children) walk(c, depth + 1);
  }
  for (const r of roots) walk(r, 0);
  return out;
}

export function allAccountNames(roots: readonly Account[]): string[] {
  const out: string[] = [];
  const walk = (a: Account) => {
    out.push(a.name);
    a.children.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}
