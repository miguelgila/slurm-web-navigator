// Shared clock aligned to the server.
//
// Ages ("updated 5s ago") and live job progress compare "now" with server timestamps.
// The browser clock can be off, so every API response's HTTP Date header feeds an estimate
// of the server-minus-client offset (median of recent samples, as Date has 1 s resolution).
// Without a usable Date header the offset stays 0.

import { useSyncExternalStore } from "react";

const samples: number[] = [];
let offsetMs = 0;

/** Pure: offset in ms from a Date header and the request's start/end client times. */
export function offsetFromDate(dateHeader: string | null, sentAt: number, receivedAt: number): number | null {
  if (!dateHeader) return null;
  const server = Date.parse(dateHeader);
  if (!Number.isFinite(server)) return null;
  // The header is truncated to the second: compare with the middle of that second.
  return server + 500 - (sentAt + receivedAt) / 2;
}

/** Pure: median of numbers (0 for none). */
export function median(xs: readonly number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

export function recordServerDate(dateHeader: string | null, sentAt: number, receivedAt: number) {
  const o = offsetFromDate(dateHeader, sentAt, receivedAt);
  if (o === null) return;
  samples.push(o);
  if (samples.length > 9) samples.shift();
  // Ignore sub-second differences: they are below the header's resolution.
  const m = median(samples);
  offsetMs = Math.abs(m) < 1000 ? 0 : m;
}

/** Current server time estimate, unix seconds. */
export function serverNow(): number {
  return Math.floor((Date.now() + offsetMs) / 1000);
}

let nowS = serverNow();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function tick() {
  nowS = serverNow();
  for (const l of listeners) l();
}

/** Server-aligned unix time in seconds, re-rendering once per second while mounted. */
export function useNow(): number {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      if (!timer) {
        nowS = serverNow();
        timer = setInterval(tick, 1000);
      }
      return () => {
        listeners.delete(cb);
        if (!listeners.size && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
    () => nowS,
    () => nowS,
  );
}

/** Converts a client timestamp (ms) to server-aligned unix seconds. */
export function clientMsToServer(ms: number): number {
  return Math.floor((ms + offsetMs) / 1000);
}
