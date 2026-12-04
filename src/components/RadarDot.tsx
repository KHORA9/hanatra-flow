import { useRadarStore, alertVerb } from "@/stores/radar-store";
import type { RadarState } from "@/lib/agent-radar";

/** Radar colours — amber asks, rose warns, cyan reports done. */
export const RADAR_COLOR: Partial<Record<RadarState, string>> = {
  "needs-you": "#ffb36b",
  error: "#f38ba8",
  done: "#53e0ea",
};

/**
 * Small signal dot for one terminal. Renders nothing unless that terminal has
 * an unacknowledged alert. Subscribes to a primitive so other terminals'
 * radar ticks don't re-render it.
 */
export function RadarDot({
  panelId,
  className = "",
}: {
  panelId: string;
  className?: string;
}) {
  const sig = useRadarStore((s) => {
    const e = s.entries[panelId];
    return e?.attention ? `${e.state}\t${e.detail}` : "";
  });
  if (!sig) return null;
  const [state, detail] = sig.split("\t") as [RadarState, string];
  const color = RADAR_COLOR[state] ?? "#9a98a0";
  return (
    <span
      role="status"
      title={detail ? `${alertVerb(state)} — ${detail}` : alertVerb(state)}
      aria-label={alertVerb(state)}
      data-radar-state={state}
      className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
        state === "needs-you" ? "animate-pulse" : ""
      } ${className}`}
      style={{ background: color, boxShadow: `0 0 8px ${color}` }}
    />
  );
}
