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

  it("owner-guard: a late clear from panel A does not steal panel B's settle", () => {
    const setSettleSnap = vi.fn();
    const setSettlingPanelId = vi.fn();
    let current: string | null = null;
    const cA = createSettleController({
      panelId: "pA",
      reduced: false,
      setSettleSnap,
      setSettlingPanelId: (id) => {
        current = id;
        setSettlingPanelId(id);
      },
      getSettlingPanelId: () => current,
    });
    cA.begin();
    expect(current).toBe("pA");

    // Panel B begins settling; the store now points at pB.
    setSettlingPanelId.mockClear();
    const cB = createSettleController({
      panelId: "pB",
      reduced: false,
      setSettleSnap,
      setSettlingPanelId: (id) => {
        current = id;
        setSettlingPanelId(id);
      },
      getSettlingPanelId: () => current,
    });
    cB.begin();
    expect(current).toBe("pB");

    // A's late animation-complete fires — must NOT null pB's settle.
    cA.onAnimationComplete();
    expect(current).toBe("pB");
    expect(setSettlingPanelId).not.toHaveBeenCalledWith(null);
    expect(cB.isActive()).toBe(true);

    // B's own complete clears it.
    cB.onAnimationComplete();
    expect(current).toBeNull();
  });

  it("owner-guard: safety timeout of a superseded controller does not clear a newer settle", () => {
    const setSettleSnap = vi.fn();
    const setSettlingPanelId = vi.fn();
    let current: string | null = null;
    // A uses the REDUCED ceiling (80ms) so its stale timer fires before B's
    // 450ms ceiling — only A's superseded safety should be evaluated.
    const cA = createSettleController({
      panelId: "pA",
      reduced: true,
      setSettleSnap,
      setSettlingPanelId: (id) => {
        current = id;
        setSettlingPanelId(id);
      },
      getSettlingPanelId: () => current,
    });
    cA.begin();

    setSettlingPanelId.mockClear();
    const cB = createSettleController({
      panelId: "pB",
      reduced: false,
      setSettleSnap,
      setSettlingPanelId: (id) => {
        current = id;
        setSettlingPanelId(id);
      },
      getSettlingPanelId: () => current,
    });
    cB.begin();

    // A's stale 80ms timer fires while B is settling — must not clear B.
    vi.advanceTimersByTime(SNAP_SETTLE_SAFETY_MS.reduced + 20);
    expect(current).toBe("pB");
    expect(cB.isActive()).toBe(true);
    expect(setSettlingPanelId).not.toHaveBeenCalledWith(null);
  });

  it("single-panel snap: the settle controller clears its OWN store entry exactly once", () => {
    const setSettleSnap = vi.fn();
    const setSettlingPanelId = vi.fn();
    let current: string | null = null;
    const c = createSettleController({
      panelId: "p1",
      reduced: false,
      setSettleSnap,
      setSettlingPanelId: (id) => {
        current = id;
        setSettlingPanelId(id);
      },
      getSettlingPanelId: () => current,
    });
    c.begin();
    expect(current).toBe("p1");

    // The OWNER's clear (drag-end / spring-complete) clears the store — this is
    // the intended synchronous teardown, not a steal.
    c.onAnimationComplete();
    expect(current).toBeNull();
    expect(setSettlingPanelId).toHaveBeenCalledWith(null);
  });
});
