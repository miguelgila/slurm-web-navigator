// Theme preference: auto follows the OS, or forced light/dark.

import { useSyncExternalStore } from "react";
import type { Theme } from "./colors";

export type ThemePref = "auto" | Theme;

const KEY = "swn.theme";

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    // storage unavailable
  }
  return "auto";
}

let pref: ThemePref = typeof window === "undefined" ? "auto" : readPref();
const media = typeof window === "undefined" ? null : window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function resolved(): Theme {
  if (pref !== "auto") return pref;
  return media?.matches ? "dark" : "light";
}

let snapshot = { pref, theme: resolved() };

function apply() {
  snapshot = { pref, theme: resolved() };
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = snapshot.theme;
  }
  for (const l of listeners) l();
}

media?.addEventListener("change", apply);
if (typeof document !== "undefined") apply();

export function setThemePref(p: ThemePref) {
  pref = p;
  try {
    if (p === "auto") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, p);
  } catch {
    // ignore
  }
  apply();
}

export function useTheme(): { pref: ThemePref; theme: Theme } {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
    () => snapshot,
  );
}
