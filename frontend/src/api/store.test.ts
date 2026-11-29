import { afterEach, describe, expect, it, vi } from "vitest";
import { _resetStore, _setRequestTimeout, getResourceState, watchResource } from "./store";

afterEach(() => {
  _resetStore();
  _setRequestTimeout(30_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A fetch that never answers until aborted, like a hung TCP connection. */
function hangingFetch(_url: string, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
}

describe("polling store", () => {
  it("times out a hung request, reports it, and keeps polling", async () => {
    vi.useFakeTimers();
    _setRequestTimeout(1_000);
    const calls: string[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      calls.push(url);
      if (calls.length === 1) return hangingFetch(url, init);
      return Promise.resolve(new Response(JSON.stringify({ ok: 1 }), { status: 200, headers: { ETag: '"a"' } }));
    });
    const stop = watchResource("/api/x", 5);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(getResourceState("/api/x").error).toMatch(/timed out/);

    // After an error the next poll is backed off (2x interval) but does happen.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(2);
    const st = getResourceState<{ ok: number }>("/api/x");
    expect(st.error).toBeNull();
    expect(st.data).toEqual({ ok: 1 });
    stop();
  });

  it("keeps the last data and sends If-None-Match; a 304 clears the error", async () => {
    vi.useFakeTimers();
    const seen: (string | null)[] = [];
    let n = 0;
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
      n++;
      seen.push(new Headers(init?.headers).get("If-None-Match"));
      if (n === 1) return Promise.resolve(new Response('{"v":1}', { status: 200, headers: { ETag: '"e1"' } }));
      if (n === 2) return Promise.resolve(new Response('{"detail":"boom"}', { status: 500 }));
      return Promise.resolve(new Response(null, { status: 304 }));
    });
    const stop = watchResource("/api/y", 5);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getResourceState("/api/y").error).toBe("boom");
    expect(getResourceState("/api/y").data).toEqual({ v: 1 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getResourceState("/api/y").error).toBeNull();
    expect(getResourceState("/api/y").data).toEqual({ v: 1 });
    expect(seen).toEqual([null, '"e1"', '"e1"']);
    stop();
  });
});
