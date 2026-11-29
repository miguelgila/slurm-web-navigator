// Tiny hash router. Routes look like  #/c/{clusterId}/{view}?key=value&...
// Hash routing keeps the backend static-file serving trivial (everything is index.html).

import { useSyncExternalStore } from "react";

export const VIEWS = [
  "overview",
  "nodes",
  "jobs",
  "accounts",
  "partitions",
  "reservations",
  "qos",
] as const;
export type View = (typeof VIEWS)[number];

export interface Route {
  cluster: string | null;
  view: View;
  params: URLSearchParams;
}

/** decodeURIComponent that keeps malformed escapes (e.g. a hand-edited "%E0") as typed. */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, "");
  const qi = raw.indexOf("?");
  const path = qi >= 0 ? raw.slice(0, qi) : raw;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : "");
  } catch {
    params = new URLSearchParams();
  }
  const parts = path.split("/").filter(Boolean).map(safeDecode);
  let cluster: string | null = null;
  let view: View = "overview";
  if (parts[0] === "c" && parts[1]) {
    cluster = parts[1];
    const v = parts[2] as View | undefined;
    if (v && (VIEWS as readonly string[]).includes(v)) view = v;
  }
  return { cluster, view, params };
}

export function buildHash(
  cluster: string,
  view: View,
  params?: URLSearchParams | Record<string, string | null | undefined>,
): string {
  let qs = "";
  if (params) {
    const p =
      params instanceof URLSearchParams
        ? params
        : new URLSearchParams(
            Object.entries(params).filter((e): e is [string, string] => e[1] !== null && e[1] !== undefined && e[1] !== ""),
          );
    qs = p.toString();
  }
  return `#/c/${encodeURIComponent(cluster)}/${view}${qs ? `?${qs}` : ""}`;
}

let current: Route = parseHash(typeof window === "undefined" ? "" : window.location.hash);
const listeners = new Set<() => void>();

function refresh() {
  current = parseHash(window.location.hash);
  for (const l of listeners) l();
}

if (typeof window !== "undefined") {
  window.addEventListener("hashchange", refresh);
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useRoute(): Route {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}

/** Navigates to a new hash. replace=true avoids history spam while typing in filters. */
export function navigate(hash: string, replace = false) {
  if (window.location.hash === hash) return;
  if (replace) {
    window.history.replaceState(null, "", hash);
    refresh();
  } else {
    window.location.hash = hash;
  }
}

/** Updates query parameters of the current route, keeping the path. */
export function setParams(update: Record<string, string | null | undefined>, replace = true) {
  const r = current;
  if (!r.cluster) return;
  const p = new URLSearchParams(r.params);
  for (const [k, v] of Object.entries(update)) {
    if (v === null || v === undefined || v === "") p.delete(k);
    else p.set(k, v);
  }
  navigate(buildHash(r.cluster, r.view, p), replace);
}
