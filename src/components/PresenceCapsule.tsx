import { useEffect, useRef, useState } from "react";
import { getNarratorFeed, narratorFetch, type NarratorFeedLine } from "@/lib/narrator";
import { useRadarStore, pendingAlerts, alertVerb, jumpToNextAlert } from "@/stores/radar-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { RADAR_COLOR } from "@/components/RadarDot";
import { UpdateChip } from "@/components/UpdateIndicator";
import type { RadarState } from "@/lib/agent-radar";
import { waitingSlides } from "@/lib/boardroom";
import { unpreparedAlerts, useBoardroomStore } from "@/stores/boardroom-store";

const FALLBACK_LINES = [
  "The room is warm, the builds are green.",
  "Everything is holding. Nothing needs you.",
  "Quiet as a set between takes.",
];

const CYCLE_MS = 12000;
const FETCH_MS = 30000;

/** Her voice speaks in narrative, never in task IDs. */
function warmLines(feed: NarratorFeedLine[]): string[] {
  const out: string[] = [];
  const seq = feed.find((l) => /self-sequenced '(.+?)'/.test(l.text));
  if (seq) {
    const title = seq.text.match(/self-sequenced '(.+?)'/)?.[1];
    if (title) out.push(`Sequencing "${title}".`);
  }
  return out;
}

async function roomLine(): Promise<string | null> {
  try {
    const board = await narratorFetch("/now");
    const working = board.match(/Working right now:\s*(\d+)/)?.[1];
    const waiting = board.match(/Waiting for YOUR approval:\s*(\d+)/)?.[1];
    if (working === undefined && waiting === undefined) return null;
    const w = Number(working ?? 0);
    const a = Number(waiting ?? 0);
    if (w === 0 && a === 0) return "All quiet. Nothing needs you.";
    const motion = w === 1 ? "One task in motion" : `${w} tasks in motion`;
    const awaitPart = a === 0 ? "." : a === 1 ? " · one awaits your word." : ` · ${a} await your word.`;
    return `${motion}${awaitPart}`;
  } catch {
    return null;
  }
}

/**
 * Her presence — the ONE place her voice lives (v5 anchor).
 * Voice source: Human-Layer narrator (:8721) when reachable — her sequenced
 * work + the room's counts — quiet local fallbacks otherwise. Crossfades on a
 * slow 12s cadence. Parallax ≤6px. Placed by the bottom dock in App, so it
 * never covers a panel's title-bar buttons.
 */
export function PresenceCapsule() {
  const [line, setLine] = useState(FALLBACK_LINES[0]);
  const [visible, setVisible] = useState(true);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<string[]>(FALLBACK_LINES);
  const idxRef = useRef(0);

  // Agent Radar outranks ambient narration: the most urgent flagged terminal
  // takes her voice until it is answered. Primitive signature = no churn.
  const alertSig = useRadarStore((s) => {
    const all = pendingAlerts(s.entries);
    if (all.length === 0) return "";
    const top = all[0];
    return `${top.panelId}	${top.entry.state}	${top.entry.detail}	${all.length}`;
  });
  const [alertPanelId, alertState, alertDetail, alertCountRaw] = alertSig
    ? (alertSig.split("	") as [string, RadarState, string, string])
    : ["", "quiet" as RadarState, "", "0"];
  const alertTitle = useWorkspaceStore((s) =>
    alertPanelId ? s.panels.find((p) => p.id === alertPanelId)?.title ?? "A terminal" : ""
  );
  const alertCount = Number(alertCountRaw);
  const alertColor = RADAR_COLOR[alertState];

  // Prepared slides outrank raw alerts: the whole queue is one visit.
  const slides = useBoardroomStore((s) => s.slides);
  const waiting = waitingSlides(slides);
  const extra = useRadarStore((s) => (waiting.length ? unpreparedAlerts(slides, s.entries).length : 0));
  const ready = waiting.length + extra;

  // Pull real voice material from the narrator when it's up.
  useEffect(() => {
    let cancelled = false;
    const pull = async () => {
      const warm: string[] = [];
      try {
        const feed: NarratorFeedLine[] = await getNarratorFeed();
        warm.push(...warmLines(feed));
      } catch {
        /* narrator offline — fallback lines carry the room */
      }
      const room = await roomLine();
      if (room) warm.push(room);
      if (!cancelled && warm.length > 0) {
        linesRef.current = [...warm, ...FALLBACK_LINES];
        idxRef.current = 0;
      }
    };
    void pull();
    const timer = setInterval(pull, FETCH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  // Slow voice cycle with crossfade.
  useEffect(() => {
    const timer = setInterval(() => {
      setVisible(false);
      setTimeout(() => {
        const lines = linesRef.current;
        idxRef.current = (idxRef.current + 1) % lines.length;
        setLine(lines[idxRef.current]);
        setVisible(true);
      }, 1100);
    }, CYCLE_MS);
    return () => clearInterval(timer);
  }, []);

  // Deep parallax — the capsule leans ≤6px against the pointer.
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let tx = 0, ty = 0, cx = 0, cy = 0, raf = 0;
    const onMove = (e: MouseEvent) => {
      tx = e.clientX / window.innerWidth - 0.5;
      ty = e.clientY / window.innerHeight - 0.5;
    };
    const loop = () => {
      cx += (tx - cx) * 0.035;
      cy += (ty - cy) * 0.035;
      if (capsuleRef.current) {
        capsuleRef.current.style.transform = `translate(${(cx * -6).toFixed(2)}px, ${(cy * -5).toFixed(2)}px)`;
      }
      raf = requestAnimationFrame(loop);
    };
    document.addEventListener("mousemove", onMove);
    raf = requestAnimationFrame(loop);
    return () => {
      document.removeEventListener("mousemove", onMove);
      cancelAnimationFrame(raf);
    };
  }, []);

  if (waiting.length > 0) {
    const open = () => useBoardroomStore.getState().open();
    const one = waiting[0];
    return (
      <div
        ref={capsuleRef}
        className="capsule capsule-alert"
        aria-live="assertive"
        role="button"
        tabIndex={0}
        title="Open the Boardroom"
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") open();
        }}
        style={{ cursor: "pointer", borderColor: "var(--peach)" }}
        data-boardroom-ready={ready}
      >
        <div className="cnode" aria-hidden>
          <div className="nring" />
          <div className="nheart" />
        </div>
        <div className="cinfo">
          <span className="cwho">AMINA · BOARDROOM</span>
          <span className="csay">
            {ready > 1
              ? `${ready} ready to present`
              : `${one.project} ${one.kind === "decision" ? "needs your decision" : "is ready to present"}`}
          </span>
        </div>
        <UpdateChip />
      </div>
    );
  }

  if (alertSig) {
    const more = alertCount > 1 ? ` · +${alertCount - 1} more` : "";
    return (
      <div
        ref={capsuleRef}
        className="capsule capsule-alert"
        aria-live="assertive"
        role="button"
        tabIndex={0}
        title="Jump there (Ctrl+Shift+J)"
        onClick={() => jumpToNextAlert()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") jumpToNextAlert();
        }}
        style={{ cursor: "pointer", borderColor: alertColor }}
        data-radar-state={alertState}
      >
        <div className="cnode" aria-hidden>
          <div className="nring" />
          <div className="nheart" style={{ background: alertColor, boxShadow: `0 0 14px ${alertColor}` }} />
        </div>
        <div className="cinfo">
          <span className="cwho" style={{ color: alertColor }}>
            AMINA · RADAR{more}
          </span>
          <span className="csay">
            {alertTitle} {alertVerb(alertState)}
            {alertDetail ? <span className="opacity-60"> — {alertDetail}</span> : null}
          </span>
        </div>
        <UpdateChip />
      </div>
    );
  }

  return (
    <div ref={capsuleRef} className="capsule" aria-live="polite">
      <div className="cnode" aria-hidden>
        <div className="nring" />
        <div className="nheart" />
      </div>
      <div className="cinfo">
        <span className="cwho">AMINA · LISTENING</span>
        <span className="csay" style={{ opacity: visible ? 1 : 0 }}>
          {line}
        </span>
      </div>
      <UpdateChip />
    </div>
  );
}
