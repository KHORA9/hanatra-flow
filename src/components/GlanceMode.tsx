import { motion } from "framer-motion";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { Terminal, MessageSquare, Globe, BookOpen, Settings, LayoutGrid, Rocket, Radar, PanelsTopLeft, Moon } from "lucide-react";
import type { PanelType } from "@/stores/workspace-store";
import { getMotionPresets, prefersReducedMotion } from "@/lib/motion";
import { atmosphereVideoActive } from "@/lib/workspace-atmosphere";

const typeIcon: Record<PanelType, React.ReactNode> = {
  terminal: <Terminal size={16} strokeWidth={1.5} />,
  chat: <MessageSquare size={16} strokeWidth={1.5} />,
  webview: <Globe size={16} strokeWidth={1.5} />,
  research: <BookOpen size={16} strokeWidth={1.5} />,
  settings: <Settings size={16} strokeWidth={1.5} />,
  launcher: <Rocket size={16} strokeWidth={1.5} />,
  mission: <Radar size={16} strokeWidth={1.5} />,
  task: <PanelsTopLeft size={16} strokeWidth={1.5} />,
  tonight: <Moon size={16} strokeWidth={1.5} />,
};

export function GlanceMode() {
  const panels = useWorkspaceStore((s) => s.panels);
  const restorePanel = useWorkspaceStore((s) => s.restorePanel);
  const focusPanel = useWorkspaceStore((s) => s.focusPanel);
  const toggleGlance = useWorkspaceStore((s) => s.toggleGlance);
  const atmosphere = useWorkspaceStore((s) => s.atmosphere);
  const glance = getMotionPresets(prefersReducedMotion()).glance;
  const atmoOn = atmosphereVideoActive(atmosphere);
  // P1-5: the full-window 18px blur was the 1336ms hover-to-paint blocker at
  // DPR2. Mount with a plain scrim first; enable the blur only after the first
  // paint settles (one rAF later), so pointer events are never blocked by a
  // blur raster cost on mount.
  const [blurOn, setBlurOn] = useState(false);
  useEffect(() => {
    if (atmoOn) return;
    const raf = requestAnimationFrame(() => setBlurOn(true));
    return () => cancelAnimationFrame(raf);
  }, [atmoOn]);

  const bringToFront = (id: string, minimized: boolean) => {
    if (minimized) restorePanel(id);
    else focusPanel(id);
    toggleGlance();
  };

  return (
    <motion.div
      initial={glance.initial}
      animate={glance.animate}
      exit={glance.exit}
      transition={glance.transition}
      className="fixed inset-0 z-[9998] flex flex-col items-center justify-center px-10"
      data-flow-overlay="glance"
      style={{
        background: "rgba(10, 10, 15, 0.72)",
        // No blur over HD atmosphere — same GPU cliff as panel glass.
        backdropFilter: atmoOn || !blurOn ? "none" : "blur(18px)",
      }}
      onClick={() => toggleGlance()}
    >
      <p className="mb-6 flex items-center gap-2 text-[11px] uppercase tracking-widest text-[var(--fg-faint)]">
        <LayoutGrid size={12} /> Glance
      </p>

      {panels.length === 0 ? (
        <div className="text-center">
          <p className="text-[13px] text-[var(--fg-muted)]">No panels open</p>
          <p className="mt-1 text-[11px] text-[var(--fg-faint)]">Ctrl+K to summon a tool</p>
        </div>
      ) : (
        <div
          className="grid max-h-[70vh] w-full max-w-4xl gap-4 overflow-y-auto scrollbar-ghost"
          style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}
          onClick={(e) => e.stopPropagation()}
        >
          {panels.map((p) => (
            <motion.button
              key={p.id}
              whileHover={{ scale: 1.02 }}
              onClick={() => bringToFront(p.id, p.minimized)}
              className="group flex aspect-[4/3] flex-col rounded-xl p-4 text-left panel-shadow"
              style={{
                background: "rgba(17, 17, 24, 0.9)",
                boxShadow: "0 0 0 1px rgba(255,255,255,0.04) inset",
              }}
            >
              <div className="flex items-center gap-2 text-[var(--fg-muted)] group-hover:text-peach-400/80">
                {typeIcon[p.type]}
                <span className="truncate text-[12px] text-[var(--fg)]">{p.title}</span>
              </div>
              <div className="flex-1" />
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">{p.type}</span>
                {p.minimized && (
                  <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] text-[var(--fg-faint)]">
                    minimized
                  </span>
                )}
              </div>
            </motion.button>
          ))}
        </div>
      )}

      <p className="mt-6 text-[10px] text-[var(--fg-faint)]">Esc or Ctrl+G to close</p>
    </motion.div>
  );
}
