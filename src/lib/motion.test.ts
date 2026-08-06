import { describe, it, expect } from "vitest";
import {
  getMotionPresets,
  motionPresets,
  snapSettleTransition,
  SNAP_SETTLE_SAFETY_MS,
} from "./motion";

describe("motion", () => {
  it("exports seven named presets", () => {
    for (const key of [
      "summon",
      "dismiss",
      "pill",
      "chrome",
      "glance",
      "theater",
      "stage",
    ] as const) {
      expect(motionPresets[key]).toBeDefined();
      expect(motionPresets[key].transition.duration).toBeGreaterThan(0);
    }
  });

  it("reduced-motion map is near-instant", () => {
    const r = getMotionPresets(true);
    for (const p of Object.values(r)) {
      expect(p.transition.duration).toBeLessThanOrEqual(0.01);
    }
  });

  it("snap settle reduced is instant; safety ceilings favor onAnimationComplete", () => {
    expect(snapSettleTransition(true)).toEqual({ duration: 0.01 });
    expect(snapSettleTransition(false)).toMatchObject({ type: "spring" });
    expect(SNAP_SETTLE_SAFETY_MS.reduced).toBeLessThan(SNAP_SETTLE_SAFETY_MS.normal);
    // P1-4: the ceiling is a genuine spring-derived bound, not the old 800ms
    // hold — the 420/34/0.85 spring settles in ~350-500ms worst case.
    expect(SNAP_SETTLE_SAFETY_MS.normal).toBeLessThanOrEqual(450);
    expect(SNAP_SETTLE_SAFETY_MS.normal).toBeGreaterThan(300);
  });
});
