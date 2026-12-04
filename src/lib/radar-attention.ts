import { isWindowInFront } from "@/lib/window-focus";
import { flashTaskbar } from "@/lib/window-chrome";
import { pendingAlerts, useRadarStore } from "@/stores/radar-store";

/**
 * Flash Flow's taskbar icon when an agent raises something new while the
 * operator is in another app. Windows stops the flash when Flow comes to the
 * front; we stop it early if the agent moves on by itself.
 *
 * A question they already saw and walked away from is re-flagged inside Flow
 * (lookAway) but does not flash: that entry keeps its state, so it isn't new.
 */
export function watchRadarAttention(): () => void {
  let flashing = false;
  return useRadarStore.subscribe(({ entries }, prev) => {
    if (entries === prev.entries) return;
    if (isWindowInFront()) {
      flashing = false;
      return;
    }
    const raised = Object.entries(entries).some(([id, e]) => {
      const before = prev.entries[id];
      return e.attention && (before?.state !== e.state || before.detail !== e.detail);
    });
    if (raised) {
      flashing = true;
      void flashTaskbar(true);
    } else if (flashing && pendingAlerts(entries).length === 0) {
      flashing = false;
      void flashTaskbar(false);
    }
  });
}
