// Slurm hostlist expressions: "nid[001000-001003,001010],login01".

/** Splits on commas that are not inside brackets. */
function splitTop(expr: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of expr) {
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function expandRanges(body: string, limit: number): string[] | null {
  const out: string[] = [];
  for (const part of body.split(",")) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const a = m[1] as string;
    const b = m[2] ?? a;
    const width = a.length;
    const lo = Number(a);
    const hi = Number(b);
    if (hi < lo || hi - lo > limit) return null;
    for (let i = lo; i <= hi; i++) {
      out.push(String(i).padStart(width, "0"));
      if (out.length > limit) return null;
    }
  }
  return out;
}

/**
 * Expands a hostlist into names. Supports several bracket groups per host
 * (e.g. "r[1-2]n[01-02]"). Returns [] for empty input; malformed pieces are kept verbatim.
 */
export function expandHostlist(expr: string | null | undefined, limit = 200_000): string[] {
  if (!expr) return [];
  const out: string[] = [];
  for (const host of splitTop(expr)) {
    let variants = [""];
    const re = /\[([^\]]*)\]/g;
    let last = 0;
    let ok = true;
    let m: RegExpExecArray | null;
    while ((m = re.exec(host))) {
      const prefix = host.slice(last, m.index);
      const nums = expandRanges(m[1] as string, limit);
      if (!nums) {
        ok = false;
        break;
      }
      const next: string[] = [];
      for (const v of variants) for (const n of nums) next.push(v + prefix + n);
      variants = next;
      last = m.index + m[0].length;
    }
    if (!ok) {
      out.push(host);
      continue;
    }
    const tail = host.slice(last);
    for (const v of variants) out.push(v + tail);
    if (out.length > limit) break;
  }
  return out;
}

/**
 * Compresses names into a hostlist, the same way as the backend (swn/hostlist.py):
 * names are grouped by prefix and by the width of their trailing number; zero-padded numbers
 * keep their width, unpadded ones are grouped together (n9,n10,n11 -> n[9-11]).
 * Groups appear in order of first occurrence, numbers are sorted inside a group.
 */
export function compressHostlist(names: Iterable<string>): string {
  const groups = new Map<string, { prefix: string; width: number; nums: Set<number> }>();
  const plain = new Set<string>();
  const order: string[] = [];
  for (const name of names) {
    const m = /^(.*?)(\d+)$/.exec(name);
    if (!m) {
      if (!plain.has(name)) {
        plain.add(name);
        order.push(`p:${name}`);
      }
      continue;
    }
    const prefix = m[1] as string;
    const digits = m[2] as string;
    const width = digits.startsWith("0") && digits.length > 1 ? digits.length : 0;
    const key = `${prefix}\u0000${width}`;
    let g = groups.get(key);
    if (!g) {
      g = { prefix, width, nums: new Set() };
      groups.set(key, g);
      order.push(`g:${key}`);
    }
    g.nums.add(Number(digits));
  }
  const parts: string[] = [];
  for (const o of order) {
    if (o.startsWith("p:")) {
      parts.push(o.slice(2));
      continue;
    }
    const g = groups.get(o.slice(2));
    if (!g) continue;
    const nums = [...g.nums].sort((a, b) => a - b);
    const pad = (n: number) => String(n).padStart(g.width, "0");
    if (nums.length === 1) {
      parts.push(g.prefix + pad(nums[0] as number));
      continue;
    }
    const ranges: string[] = [];
    let start = nums[0] as number;
    let prev = start;
    for (let i = 1; i <= nums.length; i++) {
      const n = nums[i];
      if (n !== undefined && n === prev + 1) {
        prev = n;
        continue;
      }
      ranges.push(start === prev ? pad(start) : `${pad(start)}-${pad(prev)}`);
      if (n !== undefined) {
        start = n;
        prev = n;
      }
    }
    parts.push(`${g.prefix}[${ranges.join(",")}]`);
  }
  return parts.join(",");
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds a name matcher from free text. Accepts, separated by spaces or top-level commas:
 * - hostlist expressions with brackets: nid[001000-001099]
 * - globs: nid00*, gpu-??
 * - anything else: case-insensitive substring.
 * An empty query matches everything.
 */
export function nameMatcher(query: string): (name: string) => boolean {
  const q = query.trim();
  if (!q) return () => true;
  const exact = new Set<string>();
  const res: RegExp[] = [];
  const subs: string[] = [];
  for (const token of q.split(/\s+/).flatMap(splitTop)) {
    if (/\[[\d,\-\s]+\]/.test(token)) {
      const names = expandHostlist(token, 100_000);
      for (const n of names) exact.add(n);
    } else if (/[*?]/.test(token)) {
      const pattern = token.split("").map((c) => (c === "*" ? ".*" : c === "?" ? "." : escapeRe(c))).join("");
      res.push(new RegExp(`^${pattern}$`, "i"));
    } else {
      subs.push(token.toLowerCase());
    }
  }
  return (name: string) => {
    if (exact.has(name)) return true;
    for (const r of res) if (r.test(name)) return true;
    if (subs.length) {
      const lower = name.toLowerCase();
      for (const s of subs) if (lower.includes(s)) return true;
    }
    return false;
  };
}

/** Exact-name matcher for a hostlist expression (used for "these nodes" links). */
export function hostSetMatcher(expr: string): (name: string) => boolean {
  const set = new Set(expandHostlist(expr));
  return (name: string) => set.has(name);
}
