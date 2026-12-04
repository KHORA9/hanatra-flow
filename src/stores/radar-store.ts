import { create } from "zustand";
import {
  ALERT_STATES,
  RADAR_PRIORITY,
  type RadarState,
} from "@/lib/agent-radar";
import { isSiphonMember, useWorkspaceStore } from "@/stores/workspace-store";

/**
 * Agent Radar state, kept OUT of the workspace store on purpose: radar ticks
 * must never re-render panel shells, trigger layout persistence, or touch
 * the geometry selectors.
 */
export interface RadarEntry {
  state: RadarState;
  detail: string;
  /** True while an alert is waiting for the operator to look. */
  attention: boolean;
  /** When the current attention began (oldest first on Ctrl+J ties). */
  since: number;
}

interface RadarStore {
  entries: Record<string, RadarEntry>;
  /**
   * `seen` = the operator is looking at this terminal right now (live, focused,
   * not minimised). Alerts raised while seen never demand attention.
   */
  report: (panelId: string, state: RadarState, detail: string, seen: boolean) => void;
  acknowledge: (panelId: string) => void;
  /** Operator looked away: a question they saw but left unanswered flags again. */
  lookAway: (panelId: string) => void;
  remove: (panelId: string) => void;
}

export const useRadarStore = create<RadarStore>((set) => ({
  entries: {},

  report: (panelId, state, detail, seen) =>
    set((s) => {
      const prev = s.entries[panelId];
      let attention = prev?.attention ?? false;
      let since = prev?.since ?? Date.now();
      if (ALERT_STATES.has(state)) {
        if (!seen) {
          if (!attention || prev?.state !== state) since = Date.now();
          attention = true;
        }
      } else if (prev?.state === "needs-you" && attention) {
        // The agent moved on by itself — the question is no longer pending.
        // Errors and finished runs stay flagged until the operator looks.
        attention = false;
      }
      // An alert stays visible as the reason until acknowledged, even if the
      // terminal goes back to "working" afterwards.
      const keepAlertReason = attention && prev && ALERT_STATES.has(prev.state) && !ALERT_STATES.has(state);
      return {
        entries: {
          ...s.entries,
          [panelId]: keepAlertReason
            ? { ...prev, attention, since }
            : { state, detail, attention, since },
        },
      };
    }),

  acknowledge: (panelId) =>
    set((s) => {
      const e = s.entries[panelId];
      if (!e || !e.attention) return s;
      return { entries: { ...s.entries, [panelId]: { ...e, attention: false } } };
    }),

  lookAway: (panelId) =>
    set((s) => {
      const e = s.entries[panelId];
      if (!e || e.attention || e.state !== "needs-you") return s;
      return {
        entries: { ...s.entries, [panelId]: { ...e, attention: true, since: Date.now() } },
      };
    }),

  remove: (panelId) =>
    set((s) => {
      if (!(panelId in s.entries)) return s;
      const entries = { ...s.entries };
      delete entries[panelId];
      return { entries };
    }),
}));

export interface RadarAlert {
  panelId: string;
  entry: RadarEntry;
}

/** Alerts waiting on the operator, most urgent first, oldest first within a tier. */
export function pendingAlerts(entries: Record<string, RadarEntry>): RadarAlert[] {
  return Object.entries(entries)
    .filter(([, e]) => e.attention)
    .map(([panelId, entry]) => ({ panelId, entry }))
    .sort(
      (a, b) =>
        RADAR_PRIORITY[b.entry.state] - RADAR_PRIORITY[a.entry.state] ||
        a.entry.since - b.entry.since
    );
}

/** Short human phrase for an alert, e.g. "needs you" / "hit an error". */
export function alertVerb(state: RadarState): string {
  switch (state) {
    case "needs-you":
      return "needs you";
    case "error":
      return "hit an error";
    case "done":
      return "finished";
    default:
      return "is quiet";
  }
}

/** Show one panel and clear its alert. False when it is gone. */
export function bringForward(panelId: string): boolean {
  const ws = useWorkspaceStore.getState();
  const panel = ws.panels.find((p) => p.id === panelId);
  if (!panel) return false;
  if (panel.minimized) ws.restorePanel(panel.id);
  if (isSiphonMember(panel)) ws.siphonTo(panel.id);
  else ws.focusPanel(panel.id);
  useRadarStore.getState().acknowledge(panel.id);
  return true;
}

/**
 * Bring the most urgent flagged terminal to the front (Ctrl+J).
 * Quartet members are siphoned live; minimised panels are restored.
 * Returns false when nothing is waiting.
 */
export function jumpToNextAlert(): boolean {
  const alert = pendingAlerts(useRadarStore.getState().entries)[0];
  if (!alert) return false;
  if (bringForward(alert.panelId)) return true;
  useRadarStore.getState().remove(alert.panelId);
  return jumpToNextAlert();
}

// CDP / Playwright smokes read radar state through the same module instance.
if (typeof window !== "undefined") {
  (window as unknown as { __HANATRA_FLOW_RADAR__: typeof useRadarStore }).__HANATRA_FLOW_RADAR__ =
    useRadarStore;
}
