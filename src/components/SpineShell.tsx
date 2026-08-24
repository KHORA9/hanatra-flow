import { motion } from "framer-motion";
import { Wrench } from "lucide-react";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { getMotionPresets, prefersReducedMotion } from "@/lib/motion";
import { Clock } from "@/components/Clock";

const NAV = [
  { key: "focus", label: "FOCUS" },
  { key: "glance", label: "GLANCE" },
  { key: "deep", label: "DEEP WORK" },
] as const;

type NavKey = (typeof NAV)[number]["key"];

/**
 * SOVEREIGN spine — permanent 86px left rail (v5 anchor, P1).
 * Static presence: thread pulse / core-node animation arrive in Phase 2.
 * Sits at z-[5]: background chrome beneath the panel canvas (z-10 isolate),
 * so work surfaces always paint over it (readability sacred).
 */
export function SpineShell() {
  const focusMode = useWorkspaceStore((s) => s.focusMode);
  const glanceMode = useWorkspaceStore((s) => s.glanceMode);
  const theaterMode = useWorkspaceStore((s) => s.theaterMode);
  const presenceState = useWorkspaceStore((s) => s.presenceState);
  const setPresenceState = useWorkspaceStore((s) => s.setPresenceState);
  const setLeftRail = useWorkspaceStore((s) => s.setLeftRail);
  const chrome = getMotionPresets(prefersReducedMotion()).chrome;

  const activeKey: NavKey | null = focusMode
    ? "focus"
    : glanceMode
      ? "glance"
      : theaterMode
        ? "deep"
        : null;

  const onNav = (key: NavKey) => {
    const s = useWorkspaceStore.getState();
    if (key === "focus") s.toggleFocusMode();
    else if (key === "glance") s.toggleGlance();
    else s.toggleTheaterMode();
  };

  return (
    <motion.aside
      initial={chrome.initial}
      animate={chrome.animate}
      exit={chrome.exit}
      transition={chrome.transition}
      aria-label="Flow spine"
      className="spine-shell absolute inset-y-0 left-0 z-[5] flex flex-col items-center border-r border-[var(--edge)] pb-5 pt-12"
      style={{ width: "var(--spine-w, 86px)" }}
    >
      <div className="spine-thread" aria-hidden />
      <div className="spine-aperture" title="HANATRA Flow" />

      <div className="mt-6">
        <span className="spine-word">
          HANA<em>TRA</em>&nbsp;FLOW
        </span>
      </div>

      <nav className="mb-5 mt-auto flex flex-col items-center gap-4">
        {NAV.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => onNav(item.key)}
            className={`spine-nav-item ${activeKey === item.key ? "on" : ""}`}
            title={
              item.key === "focus"
                ? "Focus mode (Ctrl+Shift+F)"
                : item.key === "glance"
                  ? "Glance mode (Ctrl+G)"
                  : "Theater dim (Ctrl+Shift+T)"
            }
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="flex flex-col items-center gap-3">
        {/* Director — IDLE breathes cinema, WORKING calms the room */}
        <div className="flex flex-col items-center gap-2" role="group" aria-label="Director">
          {(["idle", "working"] as const).map((state) => (
            <button
              key={state}
              type="button"
              onClick={() => setPresenceState(state)}
              className={`spine-nav-item ${presenceState === state ? "on" : ""}`}
              title={state === "idle" ? "Idle — cinema on" : "Working — calm room"}
            >
              {state === "idle" ? "IDLE" : "WORKING"}
            </button>
          ))}
        </div>
        <Clock />
      </div>

      <button
        type="button"
        onClick={() => setLeftRail(true)}
        title="Tools & sessions"
        className="mt-4 rounded-full border border-[var(--edge)] p-2 text-[var(--lav-faint)] transition-colors hover:border-[var(--edge-hi)] hover:text-[var(--peach)]"
      >
        <Wrench size={13} strokeWidth={1.5} />
      </button>

      <div className="core-node mt-4" aria-hidden>
        <div className="nring" />
        <div className="nheart" />
      </div>
    </motion.aside>
  );
}
