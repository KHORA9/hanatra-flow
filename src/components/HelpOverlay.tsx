import { motion } from "framer-motion";
import { getMotionPresets, prefersReducedMotion } from "@/lib/motion";

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: "Ctrl+K", label: "Command palette" },
  { keys: "Ctrl+/", label: "Help overlay" },
  { keys: "Ctrl+1 / Ctrl+2", label: "Toggle left / right rail" },
  { keys: "Ctrl+Shift+F", label: "Focus mode" },
  { keys: "Ctrl+Shift+T", label: "Ambient theater" },
  { keys: "Ctrl+Shift+S", label: "Cinematic mode" },
  { keys: "Ctrl+Shift+A", label: "Always on top" },
  { keys: "Ctrl+G", label: "Glance overview" },
  { keys: "Ctrl+Tab", label: "Cycle Siphon Quartet" },
  { keys: "Ctrl+Shift+J", label: "Jump to agent that needs you (Radar)" },
  { keys: "Esc", label: "Close overlay / minimize panel" },
  { keys: "Enter", label: "Launch command (palette)" },
];

const MODES: { name: string; desc: string }[] = [
  { name: "Focus", desc: "Hide chrome, single surface" },
  { name: "Glance", desc: "Zoomed overview of all panels" },
  { name: "Ambient Theater", desc: "Dim inactive panels" },
  { name: "Cinematic", desc: "Island scale + letterbox + theater" },
  { name: "Siphon Quartet", desc: "4 bonded terminals, one live" },
  { name: "Workspace Recipes", desc: "Save layout + tools, run as one" },
];


export function HelpOverlay({ onClose }: { onClose: () => void }) {
  const summon = getMotionPresets(prefersReducedMotion()).summon;
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60"
      onClick={onClose}
      data-flow-overlay="help"
    >
      <motion.div
        initial={summon.initial}
        animate={summon.animate}
        exit={summon.exit}
        transition={summon.transition}
        className="max-h-[80vh] w-full max-w-lg overflow-y-auto scrollbar-ghost rounded-xl panel-shadow p-5"
        style={{ background: "rgba(17, 17, 24, 0.95)", backdropFilter: "blur(24px)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-3 text-[13px] font-medium text-[var(--fg)]">HANATRA Flow - help</h2>
        <p className="mb-4 text-[11px] text-[var(--fg-faint)]">
          Press Esc or click outside to close. Ctrl+K opens the command palette.
        </p>
        <h3 className="mb-1.5 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">Shortcuts</h3>
        <div className="mb-4 space-y-1">
          {SHORTCUTS.map((s) => (
            <div key={s.keys} className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--fg-muted)]">{s.label}</span>
              <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[var(--fg)]">{s.keys}</kbd>
            </div>
          ))}
        </div>

        <h3 className="mb-1.5 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">Modes</h3>
        <div className="space-y-1">
          {MODES.map((m) => (
            <div key={m.name} className="flex items-baseline justify-between gap-4 text-[11px]">
              <span className="shrink-0 text-[var(--fg)]">{m.name}</span>
              <span className="text-right text-[var(--fg-muted)]">{m.desc}</span>
            </div>
          ))}
        </div>
      </motion.div>
    </motion.div>
  );
}

