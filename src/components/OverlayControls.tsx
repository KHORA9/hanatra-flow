import { motion } from "framer-motion";
import { Pin, Minus, X } from "lucide-react";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { getMotionPresets, prefersReducedMotion } from "@/lib/motion";
import { Clock } from "@/components/Clock";
import { api } from "@/lib/api";
import {
  WORKSPACE_ALWAYS_ON_TOP_KEY,
  serializeAlwaysOnTop,
} from "@/lib/workspace-atmosphere";
import {
  applyAlwaysOnTop,
  closeMainWindow,
  minimizeMainWindow,
} from "@/lib/window-chrome";

/** Quiet frameless chrome: drag strip + pin / min / close. Hidden in Focus. */
export function OverlayControls() {
  const alwaysOnTop = useWorkspaceStore((s) => s.alwaysOnTop);
  const setAlwaysOnTop = useWorkspaceStore((s) => s.setAlwaysOnTop);
  const chrome = getMotionPresets(prefersReducedMotion()).chrome;

  const persistPin = async (on: boolean) => {
    setAlwaysOnTop(on);
    await applyAlwaysOnTop(on);
    api
      .saveSetting(WORKSPACE_ALWAYS_ON_TOP_KEY, serializeAlwaysOnTop(on))
      .catch((err) => console.warn("[flow] always-on-top save failed", err));
  };

  return (
    <motion.div
      initial={chrome.initial}
      animate={chrome.animate}
      exit={chrome.exit}
      transition={chrome.transition}
      className="absolute inset-x-0 top-0 z-[60] flex h-8 items-center justify-between px-2"
    >
      <div
        data-tauri-drag-region
        className="absolute inset-0"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      />
      <div
        className="relative z-[1] flex items-center"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        <Clock />
      </div>
      <div
        className="relative z-[1] flex items-center gap-0.5"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        <button
          type="button"
          onClick={() => void persistPin(!alwaysOnTop)}
          title={alwaysOnTop ? "Unpin (Ctrl+Shift+A)" : "Always on top (Ctrl+Shift+A)"}
          className={`rounded p-1.5 transition-colors ${
            alwaysOnTop
              ? "text-amber-400/90 hover:text-amber-300"
              : "text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
          }`}
        >
          <Pin size={12} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={() => void minimizeMainWindow()}
          title="Minimize window"
          className="rounded p-1.5 text-[var(--fg-faint)] transition-colors hover:text-[var(--fg-muted)]"
        >
          <Minus size={12} />
        </button>
        <button
          type="button"
          onClick={() => void closeMainWindow()}
          title="Close window"
          className="rounded p-1.5 text-[var(--fg-faint)] transition-colors hover:text-red-400/80"
        >
          <X size={12} />
        </button>
      </div>
    </motion.div>
  );
}
