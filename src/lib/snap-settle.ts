import { SNAP_SETTLE_SAFETY_MS } from "./motion";

export function settleSafetyDelayMs(reduced: boolean): number {
  return reduced ? SNAP_SETTLE_SAFETY_MS.reduced : SNAP_SETTLE_SAFETY_MS.normal;
}

type TimerHandle = ReturnType<typeof setTimeout>;

/**
 * Snap-settle lifecycle for FloatingPanel:
 * begin → (onAnimationComplete | safety timeout) → clear settlingPanelId.
 */
export function createSettleController(opts: {
  panelId: string;
  reduced: boolean;
  setSettleSnap: (active: boolean) => void;
  setSettlingPanelId: (id: string | null) => void;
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
    opts.setSettlingPanelId(null);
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
