// On-demand job script lookups. The backend queries accounting live for each request, so a
// script is fetched once when the user asks for it and kept for the session (per cluster + job).
// Failures are not cached: "Try again" fetches again.

import { useEffect, useSyncExternalStore } from "react";
import type { JobScriptResponse } from "./types";
import { clusterPath } from "./hooks";

export type ScriptState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; data: JobScriptResponse }
  | { status: "error"; error: string };

const IDLE: ScriptState = { status: "idle" };
const cache = new Map<string, ScriptState>();
const listeners = new Set<() => void>();
const TIMEOUT_MS = 30_000;

function set(key: string, s: ScriptState) {
  cache.set(key, s);
  for (const l of listeners) l();
}

export function scriptPath(clusterId: string, jobId: string): string {
  return clusterPath(clusterId, `jobs/${encodeURIComponent(jobId)}/script`);
}

/** Starts a lookup unless one is running or already succeeded (`force` re-asks after a success). */
export function loadScript(clusterId: string, jobId: string, force = false) {
  const key = scriptPath(clusterId, jobId);
  const cur = cache.get(key);
  if (cur && (cur.status === "loading" || (cur.status === "ok" && !force))) return;
  set(key, { status: "loading" });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  fetch(key, { headers: { Accept: "application/json" }, signal: ctrl.signal })
    .then(async (res) => {
      if (res.ok) {
        set(key, { status: "ok", data: (await res.json()) as JobScriptResponse });
        return;
      }
      let detail = `${res.status} ${res.statusText || "error"}`;
      try {
        const body = (await res.json()) as { detail?: unknown };
        if (typeof body.detail === "string") detail = body.detail;
      } catch {
        // not JSON
      }
      set(key, { status: "error", error: res.status === 404 ? `Job not found (${detail}).` : detail });
    })
    .catch((err: unknown) => {
      const msg = ctrl.signal.aborted ? "The lookup timed out." : `Network error: ${err instanceof Error ? err.message : String(err)}`;
      set(key, { status: "error", error: msg });
    })
    .finally(() => clearTimeout(timer));
}

/** Script state for a job; fetches it when `enabled` becomes true. */
export function useJobScript(clusterId: string, jobId: string, enabled: boolean): ScriptState {
  const key = scriptPath(clusterId, jobId);
  const state = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => cache.get(key) ?? IDLE,
    () => IDLE,
  );
  useEffect(() => {
    if (enabled) loadScript(clusterId, jobId);
  }, [enabled, clusterId, jobId]);
  return state;
}
