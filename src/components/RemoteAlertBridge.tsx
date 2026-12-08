import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { pendingAlerts, useRadarStore } from "@/stores/radar-store";
import { useWorkspaceStore } from "@/stores/workspace-store";

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Radar lives in the renderer. The phone listener only needs a small text
 * snapshot, so push one when attention changes — never on a timer, and never
 * with terminal contents.
 */
export function RemoteAlertBridge() {
  const last = useRef("");

  useEffect(() => {
    if (!IS_TAURI) return;
    const send = () => {
      const alerts = pendingAlerts(useRadarStore.getState().entries).map(
        ({ panelId, entry }) => {
          const panel = useWorkspaceStore
            .getState()
            .panels.find((p) => p.id === panelId);
          return {
            id: panelId,
            title: panel?.title || "Terminal",
            state: entry.state,
            detail: entry.detail,
            since: entry.since,
          };
        }
      );
      const key = JSON.stringify(alerts);
      if (key === last.current) return;
      last.current = key;
      void invoke("cmd_remote_report_alerts", { alerts }).catch(() => {});
    };
    send();
    const stopRadar = useRadarStore.subscribe(send);
    const stopWorkspace = useWorkspaceStore.subscribe(send);
    return () => {
      stopRadar();
      stopWorkspace();
    };
  }, []);

  return null;
}
