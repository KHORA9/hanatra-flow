import { updateWord, useUpdateStore } from "@/stores/update-store";

/** A small ring that fills as the update downloads; spins while the size is unknown. */
function Ring({ progress, size = 18, spin }: { progress: number | null; size?: number; spin?: boolean }) {
  const r = size / 2 - 2;
  const c = 2 * Math.PI * r;
  const f = progress ?? 0.25;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={spin || progress == null ? "upd-spin" : undefined}
      aria-hidden
    >
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(199,184,232,0.22)" strokeWidth="2" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--peach)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={`${c * f} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        style={{ transition: "stroke-dasharray 0.4s ease" }}
      />
    </svg>
  );
}

/** On Amina's bubble: ring + one word. "Ready" carries the Restart now button. */
export function UpdateChip() {
  const { phase, progress, version, restartNow } = useUpdateStore();
  if (phase === "idle") return null;
  const word = updateWord(phase, progress, version);
  const title =
    phase === "ready"
      ? `HANATRA Flow ${version} is ready. Restart now, or it installs when you close Flow.`
      : phase === "updated"
        ? `Flow updated itself to ${version}.`
        : `Getting HANATRA Flow ${version}`;
  return (
    <span className="upd-chip" title={title} onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {phase === "updated" ? <span className="upd-done" aria-hidden>✓</span> : <Ring progress={phase === "ready" ? 1 : progress} spin={phase === "installing"} />}
      <span>{word}</span>
      {phase === "ready" && restartNow && (
        <button type="button" className="upd-restart" onClick={restartNow}>
          Restart now
        </button>
      )}
    </span>
  );
}

/** The whole window while a closed Flow finishes its update. */
export function UpdatingCard() {
  const { closing, phase, progress, version } = useUpdateStore();
  if (!closing) return null;
  const line =
    phase === "downloading"
      ? `Downloading${progress == null ? "" : ` ${Math.floor(progress * 100)}%`}, then Flow restarts`
      : "Installing, Flow reopens by itself";
  return (
    <div className="upd-card" data-tauri-drag-region role="status" aria-live="polite">
      <Ring progress={phase === "downloading" ? progress : 1} size={40} spin={phase !== "downloading"} />
      <div className="upd-card-text" data-tauri-drag-region>
        <b>Updating HANATRA Flow{version ? ` to ${version}` : ""}</b>
        <span>{line}</span>
      </div>
    </div>
  );
}
