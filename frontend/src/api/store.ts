// Polling resource cache.
//
// Each resource (an API path) has one entry shared by every component that uses it.
// While at least one component subscribes, the entry is refreshed every `interval`
// seconds with If-None-Match, so unchanged snapshots cost a 304 and no re-render.
// Polling pauses while the browser tab is hidden and resumes immediately when shown.
// On failure the last good data is kept and the error is exposed alongside it.

import { useEffect, useSyncExternalStore } from "react";
import { recordServerDate } from "../lib/clock";

/** A request that has not completed after this long is aborted and counts as a failure. */
let requestTimeoutMs = 30_000;

/** Test hook. */
export function _setRequestTimeout(ms: number) {
  requestTimeoutMs = ms;
}

export interface ResourceState<T> {
  data: T | null;
  error: string | null;
  /** HTTP status of the last failure, if any. */
  errorStatus: number | null;
  loading: boolean;
  /** Client clock (ms) of the last successful response, 200 or 304. */
  fetchedAt: number | null;
}

interface Entry {
  path: string;
  state: ResourceState<unknown>;
  etag: string | null;
  subscribers: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
  interval: Interval;
  inflight: AbortController | null;
  lastStart: number;
}

const EMPTY: ResourceState<unknown> = {
  data: null,
  error: null,
  errorStatus: null,
  loading: false,
  fetchedAt: null,
};

/** Seconds, or a function of the current data (e.g. the cluster list sets its own pace). */
export type Interval = number | ((data: unknown) => number);

function seconds(e: Entry): number {
  const v = typeof e.interval === "function" ? e.interval(e.state.data) : e.interval;
  return Number.isFinite(v) && v > 0 ? v : 20;
}

const entries = new Map<string, Entry>();

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function getEntry(path: string): Entry {
  let e = entries.get(path);
  if (!e) {
    e = {
      path,
      state: EMPTY,
      etag: null,
      subscribers: 0,
      listeners: new Set(),
      timer: null,
      interval: 20,
      inflight: null,
      lastStart: 0,
    };
    entries.set(path, e);
  }
  return e;
}

function setState(e: Entry, patch: Partial<ResourceState<unknown>>) {
  e.state = { ...e.state, ...patch };
  for (const l of e.listeners) l();
  updateFailing();
}

// ---- failures across all active resources (for the global banner) ----

export interface Failure {
  path: string;
  error: string;
  status: number | null;
  /** Client ms of the last success, null if never. */
  fetchedAt: number | null;
}

let failing: Failure[] = [];
const failingListeners = new Set<() => void>();

function updateFailing() {
  const next: Failure[] = [];
  for (const e of entries.values()) {
    if (e.subscribers > 0 && e.state.error) {
      next.push({ path: e.path, error: e.state.error, status: e.state.errorStatus, fetchedAt: e.state.fetchedAt });
    }
  }
  const same =
    next.length === failing.length &&
    next.every((f, i) => f.path === failing[i]?.path && f.error === failing[i]?.error && f.fetchedAt === failing[i]?.fetchedAt);
  if (same) return;
  failing = next;
  for (const l of failingListeners) l();
}

/** Resources currently in use whose last refresh failed. */
export function useFailures(): Failure[] {
  return useSyncExternalStore(
    (cb) => {
      failingListeners.add(cb);
      return () => failingListeners.delete(cb);
    },
    () => failing,
    () => failing,
  );
}

async function describeError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (body && typeof body.detail === "string") return body.detail;
  } catch {
    // not JSON
  }
  return `${res.status} ${res.statusText || "error"}`;
}

async function load(e: Entry) {
  if (e.inflight) return;
  const ctrl = new AbortController();
  e.inflight = ctrl;
  e.lastStart = Date.now();
  let timedOut = false;
  // A hung request must not stop polling: abort it after the timeout, then reschedule.
  const timeout = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, requestTimeoutMs);
  if (!e.state.loading) setState(e, { loading: true });
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (e.etag && e.state.data !== null) headers["If-None-Match"] = e.etag;
    const sentAt = Date.now();
    const res = await fetch(e.path, { headers, signal: ctrl.signal, cache: "no-cache" });
    recordServerDate(res.headers.get("Date"), sentAt, Date.now());
    if (res.status === 304) {
      setState(e, { loading: false, error: null, errorStatus: null, fetchedAt: Date.now() });
    } else if (res.ok) {
      const data: unknown = await res.json();
      e.etag = res.headers.get("ETag");
      setState(e, { data, loading: false, error: null, errorStatus: null, fetchedAt: Date.now() });
    } else {
      throw new HttpError(res.status, await describeError(res));
    }
  } catch (err) {
    if (ctrl.signal.aborted && !timedOut) return; // unsubscribed: nobody cares any more
    const status = err instanceof HttpError ? err.status : null;
    const msg = timedOut
      ? `request timed out after ${Math.round(requestTimeoutMs / 1000)}s`
      : status === null
        ? `network error: ${err instanceof Error ? err.message : String(err)}`
        : err instanceof Error
          ? err.message
          : String(err);
    setState(e, { loading: false, error: msg, errorStatus: status });
  } finally {
    clearTimeout(timeout);
    if (e.inflight === ctrl) e.inflight = null;
    schedule(e);
  }
}

function schedule(e: Entry) {
  if (e.timer) clearTimeout(e.timer);
  e.timer = null;
  if (e.subscribers <= 0 || isHidden()) return;
  // Back off a little after errors so a dead backend is not hammered.
  const base = Math.max(2, seconds(e)) * 1000;
  const delay = e.state.error ? Math.min(base * 2, 60_000) : base;
  e.timer = setTimeout(() => void load(e), delay);
}

function isHidden() {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    for (const e of entries.values()) {
      if (e.subscribers <= 0) continue;
      if (isHidden()) {
        if (e.timer) clearTimeout(e.timer);
        e.timer = null;
      } else if (Date.now() - e.lastStart > seconds(e) * 1000) {
        void load(e);
      } else {
        schedule(e);
      }
    }
  });
}

function subscribe(e: Entry, interval: Interval) {
  e.subscribers++;
  e.interval = interval;
  const stale = e.state.fetchedAt === null || Date.now() - e.lastStart > seconds(e) * 1000;
  if (stale) void load(e);
  else schedule(e);
  return () => {
    e.subscribers--;
    updateFailing();
    if (e.subscribers <= 0) {
      if (e.timer) clearTimeout(e.timer);
      e.timer = null;
      e.inflight?.abort();
      e.inflight = null;
      if (e.state.loading) e.state = { ...e.state, loading: false };
    }
  };
}

/** Forces an immediate refresh of a resource (e.g. a "retry" button). */
export function refreshResource(path: string) {
  const e = entries.get(path);
  if (e && e.subscribers > 0) void load(e);
}

/** Refreshes now if the resource's last attempt failed (used when the cluster recovers). */
export function retryIfFailed(path: string) {
  const e = entries.get(path);
  if (e && e.subscribers > 0 && e.state.error && !e.inflight) void load(e);
}

/** Non-hook subscription, for tests and non-React callers. Returns the unsubscribe function. */
export function watchResource(path: string, interval: Interval): () => void {
  return subscribe(getEntry(path), interval);
}

export function getResourceState<T>(path: string): ResourceState<T> {
  return (entries.get(path)?.state ?? EMPTY) as ResourceState<T>;
}

/**
 * Subscribes to an API path and returns its state. Pass null to subscribe to nothing.
 * `interval` is in seconds.
 */
export function useResource<T>(path: string | null, interval: Interval): ResourceState<T> {
  const entry = path ? getEntry(path) : null;
  const state = useSyncExternalStore(
    (cb) => {
      if (!entry) return () => {};
      entry.listeners.add(cb);
      return () => entry.listeners.delete(cb);
    },
    () => (entry ? entry.state : EMPTY),
    () => EMPTY,
  );
  useEffect(() => {
    if (!entry) return;
    return subscribe(entry, interval);
  }, [entry, interval]);
  return state as ResourceState<T>;
}

/** Test helper: drops every cached entry. */
export function _resetStore() {
  for (const e of entries.values()) {
    if (e.timer) clearTimeout(e.timer);
    e.inflight?.abort();
  }
  entries.clear();
  failing = [];
}
