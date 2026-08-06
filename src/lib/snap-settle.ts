import { SNAP_SETTLE_SAFETY_MS } from "./motion";

export function settleSafetyDelayMs(reduced: boolean): number {
  return reduced ? SNAP_SETTLE_SAFETY_MS.reduced : SNAP_SETTLE_SAFETY_MS.normal;
}

type TimerHandle = ReturnType<typeof setTimeout>;

/**
 * Snap-settle lifecycle for FloatingPanel:
 * begin → (onAnimationComplete | safety timeout) → clear settlingPanelId.
 *
 * Owner-guard: clear only clears the settling panel IF the store still points
 * at this panel. If panel B began settling while A's spring was still running,
 * A's late clear (or safety timeout) must not steal B's settle — that would
 * unfreeze B's native webview mid-spring and tear the overlay.
 */
export function createSettleController(opts: {
  panelId: string;
  reduced: boolean;
  setSettleSnap: (active: boolean) => void;
  setSettlingPanelId: (id: string | null) => void;
  /** Read the current value from the store — must be the LIVE store, not a stale closure. */
  getSettlingPanelId?: () => string | null;
  setTimeoutFn?: (fn: () => void, ms: number) => TimerHandle;
  clearTimeoutFn?: (id: TimerHandle) => void;
}) {
  const setTimeoutFn = opts.setTimeoutFn ?? setTimeout;
  const clearTimeoutFn = opts.clearTimeoutFn ?? clearTimeout;
  let safety: TimerHandle | null = null;
  let active = false;

  const clear = () => {
    if (safety != null) {
      clearTimeoutFn(safety);
      safety = null;
    }
    active = false;
    opts.setSettleSnap(false);
    // Owner-guard: only refuse to clear when we can POSITIVELY see a
    // different owner. When the store reader is absent (unit tests, callers
    // without a live store) or the store says nobody is settling, clear
    // normally — the guard exists to stop cross-panel steals, not to block.
    const current = opts.getSettlingPanelId?.();
    if (current === undefined || current === null || current === opts.panelId) {
      opts.setSettlingPanelId(null);
    }
  };

  return {
    begin() {
      active = true;
      opts.setSettleSnap(true);
      opts.setSettlingPanelId(opts.panelId);
      if (safety != null) clearTimeoutFn(safety);
      safety = setTimeoutFn(clear, settleSafetyDelayMs(opts.reduced));
    },
    clear,
    onAnimationComplete() {
      if (active) clear();
    },
    isActive() {
      return active;
    },
  };
}
