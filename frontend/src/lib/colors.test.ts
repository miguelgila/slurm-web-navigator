import { describe, expect, it } from "vitest";
import { NODE_STATES, type NodeState } from "../api/types";
import { seqColor, stateStyle, statePalette, usageBucket, type Theme } from "./colors";

const THEMES: Theme[] = ["light", "dark"];
const HEX = /^#[0-9a-f]{6}$/;

describe("seqColor", () => {
  it("returns the scale endpoints at 0 and 1", () => {
    expect(seqColor(0, "light")).toBe("#e4ebe7");
    expect(seqColor(1, "light")).toBe("#35407c");
    expect(seqColor(0, "dark")).toBe("#1f2b33");
    expect(seqColor(1, "dark")).toBe("#f0e35c");
  });

  it("clamps out-of-range and non-finite input", () => {
    for (const theme of THEMES) {
      expect(seqColor(-1, theme)).toBe(seqColor(0, theme));
      expect(seqColor(5, theme)).toBe(seqColor(1, theme));
      expect(seqColor(Number.NaN, theme)).toBe(seqColor(0, theme));
    }
  });

  it("returns valid hex colours in between", () => {
    for (const theme of THEMES) {
      for (let t = 0; t <= 1; t += 0.05) expect(seqColor(t, theme)).toMatch(HEX);
    }
    // The second stop sits at t = 1/5.
    expect(seqColor(0.2, "light")).toBe("#b4d9bf");
  });
});

describe("usageBucket", () => {
  it("maps fractions to buckets with inclusive upper bounds", () => {
    expect(usageBucket(-1)).toBe("u0");
    expect(usageBucket(0)).toBe("u0");
    expect(usageBucket(0.0001)).toBe("u1");
    expect(usageBucket(0.25)).toBe("u1");
    expect(usageBucket(0.2501)).toBe("u2");
    expect(usageBucket(0.5)).toBe("u2");
    expect(usageBucket(0.51)).toBe("u3");
    expect(usageBucket(0.75)).toBe("u3");
    expect(usageBucket(0.76)).toBe("u4");
    expect(usageBucket(1)).toBe("u4");
  });
});

describe("state styles", () => {
  it("defines a style for every node state in both themes", () => {
    for (const theme of THEMES) {
      const palette = statePalette(theme);
      for (const s of NODE_STATES) {
        const st = palette[s];
        expect(st, `${theme}/${s}`).toBeDefined();
        expect(st.strong).toMatch(HEX);
        expect(st.tint).toMatch(HEX);
        expect(st.label).not.toBe("");
        expect(stateStyle(s, theme)).toBe(st);
      }
    }
  });

  it("uses distinct strong colours for the main states", () => {
    const main: NodeState[] = ["idle", "mixed", "allocated", "down", "drained", "reserved", "maint", "planned", "unknown"];
    for (const theme of THEMES) {
      const colours = main.map((s) => stateStyle(s, theme).strong.toLowerCase());
      expect(new Set(colours).size, theme).toBe(main.length);
    }
  });

  it("falls back to unknown for an unexpected state", () => {
    expect(stateStyle("bogus" as NodeState, "light")).toBe(statePalette("light").unknown);
  });
});
