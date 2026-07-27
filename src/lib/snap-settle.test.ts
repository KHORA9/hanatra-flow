import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createSettleController,
  settleSafetyDelayMs,
} from "./snap-settle";
import { SNAP_SETTLE_SAFETY_MS } from "./motion";

describe("snap-settle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("settleSafetyDelayMs honors reduced vs normal ceilings", () => {
    expect(settleSafetyDelayMs(true)).toBe(SNAP_SETTLE_SAFETY_MS.reduced);
    expect(settleSafetyDelayMs(false)).toBe(SNAP_SETTLE_SAFETY_MS.normal);
  });

  it("onAnimationComplete clears settlingPanelId before safety fires", () => {
    const setSettleSnap = vi.fn();
    const setSettlingPanelId = vi.fn();
    const c = createSettleController({
      panelId: "p1",
      reduced: false,
      setSettleSnap,
      setSettlingPanelId,
    });
    c.begin();
    expect(setSettlingPanelId).toHaveBeenCalledWith("p1");
    expect(c.isActive()).toBe(true);

    c.onAnimationComplete();
    expect(setSettlingPanelId).toHaveBeenCalledWith(null);
    expect(setSettleSnap).toHaveBeenCalledWith(false);
    expect(c.isActive()).toBe(false);

    // Safety must not fire a second clear after complete already cleared.
    setSettlingPanelId.mockClear();
    vi.advanceTimersByTime(SNAP_SETTLE_SAFETY_MS.normal);
    expect(setSettlingPanelId).not.toHaveBeenCalled();
  });

  it("safety timeout clears settle if animation never completes", () => {
    const setSettleSnap = vi.fn();
    const setSettlingPanelId = vi.fn();
    const c = createSettleController({
      panelId: "p2",
      reduced: true,
      setSettleSnap,
      setSettlingPanelId,
    });
    c.begin();
    vi.advanceTimersByTime(SNAP_SETTLE_SAFETY_MS.reduced);
    expect(setSettlingPanelId).toHaveBeenLastCalledWith(null);
    expect(c.isActive()).toBe(false);
  });

  it("onAnimationComplete is a no-op when not settling", () => {
    const setSettlingPanelId = vi.fn();
    const c = createSettleController({
      panelId: "p3",
      reduced: false,
      setSettleSnap: vi.fn(),
      setSettlingPanelId,
    });
    c.onAnimationComplete();
    expect(setSettlingPanelId).not.toHaveBeenCalled();
  });
});
