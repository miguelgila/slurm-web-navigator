// Job filtering, URL state and live progress.

import type { Job } from "../api/types";
import { expandHostlist } from "./hostlist";

export const JOB_FILTER_KEYS = ["state", "user", "account", "partition", "qos"] as const;
export type JobFilterKey = (typeof JOB_FILTER_KEYS)[number];

export interface JobFilter {
  state: string[];
  user: string[];
  account: string[];
  partition: string[];
  qos: string[];
  /** Free text: id, name, user, account, node name or reason. */
  q: string;
  /** Restrict to jobs running on this node (set when coming from the nodes view). */
  node: string;
}

export const EMPTY_JOB_FILTER: JobFilter = {
  state: [],
  user: [],
  account: [],
  partition: [],
  qos: [],
  q: "",
  node: "",
};

function csv(v: string | null): string[] {
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

export function readJobFilter(p: URLSearchParams): JobFilter {
  return {
    state: csv(p.get("state")).map((s) => s.toUpperCase()),
    user: csv(p.get("user")),
    account: csv(p.get("account")),
    partition: csv(p.get("partition")),
    qos: csv(p.get("qos")),
    q: p.get("q") ?? "",
    node: p.get("onnode") ?? "",
  };
}

/** URL parameters for a filter; empty values become null so they are removed. */
export function jobFilterParams(f: JobFilter): Record<string, string | null> {
  return {
    state: f.state.length ? f.state.join(",") : null,
    user: f.user.length ? f.user.join(",") : null,
    account: f.account.length ? f.account.join(",") : null,
    partition: f.partition.length ? f.partition.join(",") : null,
    qos: f.qos.length ? f.qos.join(",") : null,
    q: f.q || null,
    onnode: f.node || null,
  };
}

export function isJobFilterActive(f: JobFilter): boolean {
  return JOB_FILTER_KEYS.some((k) => f[k].length > 0) || Boolean(f.q.trim()) || Boolean(f.node);
}

export function addFilterValue(f: JobFilter, key: JobFilterKey, value: string): JobFilter {
  const v = key === "state" ? value.toUpperCase() : value;
  if (!v || f[key].includes(v)) return f;
  return { ...f, [key]: [...f[key], v] };
}

export function removeFilterValue(f: JobFilter, key: JobFilterKey, value: string): JobFilter {
  return { ...f, [key]: f[key].filter((x) => x !== value) };
}

/** Caches hostlist expansions: the same expression appears on every poll. */
const nodeCache = new Map<string, Set<string>>();

export function jobNodeSet(nodes: string | null): Set<string> {
  if (!nodes) return new Set();
  let s = nodeCache.get(nodes);
  if (!s) {
    s = new Set(expandHostlist(nodes));
    if (nodeCache.size > 50_000) nodeCache.clear();
    nodeCache.set(nodes, s);
  }
  return s;
}

export function jobPredicate(f: JobFilter): (j: Job) => boolean {
  // Values starting with "!" exclude (e.g. state=!RUNNING,!PENDING); the others are alternatives.
  const sets = JOB_FILTER_KEYS.map((k) => {
    const inc = f[k].filter((v) => !v.startsWith("!"));
    const exc = f[k].filter((v) => v.startsWith("!")).map((v) => v.slice(1));
    return [k, inc.length ? new Set(inc) : null, exc.length ? new Set(exc) : null] as const;
  });
  const words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (j: Job) => {
    for (const [k, inc, exc] of sets) {
      if (!inc && !exc) continue;
      const v = k === "state" ? j.state.toUpperCase() : j[k];
      if (inc && (v === null || !inc.has(v))) return false;
      if (exc && v !== null && exc.has(v)) return false;
    }
    if (f.node && !jobNodeSet(j.nodes).has(f.node)) return false;
    for (const w of words) {
      const hay = `${j.id} ${j.array_job_id ?? ""} ${j.name} ${j.user} ${j.account ?? ""} ${j.state_reason ?? ""} ${j.nodes ?? ""}`.toLowerCase();
      if (hay.includes(w)) continue;
      // A node name inside a compressed hostlist does not appear as a substring.
      if (j.nodes && j.nodes.includes("[") && jobNodeSet(j.nodes).has(w)) continue;
      return false;
    }
    return true;
  };
}

export function filterJobs(jobs: readonly Job[], f: JobFilter): Job[] {
  if (!isJobFilterActive(f)) return jobs.slice();
  return jobs.filter(jobPredicate(f));
}

/**
 * Elapsed seconds now, for a job seen in a snapshot taken at `updatedAt`.
 * Running jobs keep advancing on the client between polls.
 */
export function liveElapsed(j: Job, updatedAt: number, now: number): number | null {
  if (j.elapsed_s === null) return null;
  if (j.state !== "RUNNING") return j.elapsed_s;
  return j.elapsed_s + Math.max(0, now - updatedAt);
}

export function liveProgress(j: Job, updatedAt: number, now: number): number | null {
  if (j.state !== "RUNNING") return null;
  const e = liveElapsed(j, updatedAt, now);
  if (e === null || !j.time_limit_s || j.time_limit_s <= 0) return j.progress;
  return Math.min(1, e / j.time_limit_s);
}

export type JobTone = "run" | "pend" | "ok" | "bad" | "muted" | "warn";

export function jobTone(state: string): JobTone {
  switch (state.toUpperCase()) {
    case "RUNNING":
      return "run";
    case "PENDING":
    case "REQUEUED":
    case "RESIZING":
      return "pend";
    case "COMPLETED":
      return "ok";
    case "COMPLETING":
    case "CONFIGURING":
    case "STAGE_OUT":
      return "warn";
    case "FAILED":
    case "TIMEOUT":
    case "NODE_FAIL":
    case "OUT_OF_MEMORY":
    case "BOOT_FAIL":
    case "DEADLINE":
    case "PREEMPTED":
      return "bad";
    default:
      return "muted";
  }
}

/** Distinct values of a field, most frequent first: used for filter suggestions. */
export function distinctValues(jobs: readonly Job[], key: JobFilterKey): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const j of jobs) {
    const v = key === "state" ? j.state : j[key];
    if (v === null || v === "") continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Job id as Slurm prints it, with the array task: 1234_7. */
export function jobLabel(j: Pick<Job, "id" | "array_job_id" | "array_task_id">): string {
  if (j.array_job_id !== null && j.array_task_id !== null) return `${j.array_job_id}_${j.array_task_id}`;
  return String(j.id);
}
