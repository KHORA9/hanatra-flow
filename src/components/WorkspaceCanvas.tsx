import { motion, AnimatePresence } from "framer-motion";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { FloatingPanel } from "@/components/FloatingPanel";
import {
  getMotionPresets,
  prefersReducedMotion,
  snapPreviewTransition,
} from "@/lib/motion";

export function WorkspaceCanvas() {
  // Fine-grained selectors — bare useWorkspaceStore() re-rendered the whole
  // canvas (every FloatingPanel) on unrelated store ticks (palette, rails, …).
  const panels = useWorkspaceStore((s) => s.panels);
  const focusMode = useWorkspaceStore((s) => s.focusMode);
  const snapPreview = useWorkspaceStore((s) => s.snapPreview);
  // Render ALL panels and hide minimized ones with CSS instead of unmounting
  // them. Unmounting would tear down the xterm/PTY WebSocket and the native
  // child webview, so "minimize" would actually kill the session and a restore
  // would cold-boot a brand new one. Keeping them mounted (display:none) makes
  // minimize/restore instant and lossless.
  const visibleCount = panels.filter((p) => !p.minimized).length;
  const reduced = prefersReducedMotion();
  const m = getMotionPresets(reduced).summon;
  const previewT = snapPreviewTransition(reduced);

  return (
    // z-10 + isolate: trap panel.zIndex inside this layer so unbounded nextZ
    // can never climb above CommandPalette / Glance (siblings use higher z).
    // Its empty space lets the mouse through to the spine beneath; panels catch it.
    <div className="pointer-events-none absolute inset-0 z-10 isolate [&>*:not(.canvas-pass)]:pointer-events-auto">
      {/* Empty state — brand-first calm center */}
      {visibleCount === 0 && !focusMode && (
        <motion.div
          className="canvas-pass flex h-full items-center justify-center"
          initial={m.initial}
          animate={m.animate}
          transition={m.transition}
        >
          <div className="text-center">
            <p className="font-display text-[28px] font-semibold tracking-[0.08em] text-[var(--fg)]/90">
              HANATRA
            </p>
            <p className="mt-3 text-[12px] text-[var(--fg-faint)]">
              Ctrl+K to summon a tool
            </p>
          </div>
        </motion.div>
      )}

      {/* Edge-snap preview — sticky morph between zones; reduced-motion = instant.
          z-[100] inside the z-10 isolate canvas: ABOVE the panels (z>=10) so the
          magnet ghost is actually visible under the dragged panel, still below
          CommandPalette/Glance (9999/9998, siblings outside this layer). */}
      {snapPreview && (
        <motion.div
          aria-hidden
          className="canvas-pass pointer-events-none absolute rounded-xl"
          initial={false}
          animate={{
            left: snapPreview.x,
            top: snapPreview.y,
            width: snapPreview.width,
            height: snapPreview.height,
            opacity: 1,
          }}
          transition={previewT}
          style={{
            zIndex: 100,
            background: "rgba(255, 196, 155, 0.10)",
            boxShadow: "inset 0 0 0 1.5px rgba(255, 196, 155, 0.38)",
          }}
        />
      )}

      {/* Floating panels (minimized ones stay mounted, hidden via CSS) */}
      <AnimatePresence>
        {panels.map((panel) => (
          <FloatingPanel key={panel.id} panel={panel} />
        ))}
      </AnimatePresence>
    </div>
  );
}
