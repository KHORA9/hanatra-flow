import { useEffect, useRef, useState } from "react";
import { getNarratorFeed, narratorFetch, type NarratorFeedLine } from "@/lib/narrator";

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
 * slow 12s cadence. Parallax ≤6px.
 */
export function PresenceCapsule() {
  const [line, setLine] = useState(FALLBACK_LINES[0]);
  const [visible, setVisible] = useState(true);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<string[]>(FALLBACK_LINES);
  const idxRef = useRef(0);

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
    </div>
  );
}
