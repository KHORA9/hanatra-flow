import { useEffect, useState, useRef } from "react";
import { noteIfUpdated, startAutoUpdate } from "@/lib/auto-update";
import { UpdatingCard } from "@/components/UpdateIndicator";
import { RemoteAlertBridge } from "@/components/RemoteAlertBridge";
import {
  useWorkspaceStore,
  type PanelType,
  isSiphonMember,
} from "@/stores/workspace-store";
import { useWorkspacePersistence } from "@/hooks/useWorkspacePersistence";
import { OverlayControls } from "@/components/OverlayControls";
import { AtmosphereLayer } from "@/components/AtmosphereLayer";
import { VideoControls } from "@/components/VideoControls";
import { LeftRail } from "@/components/LeftRail";
import { RightRail } from "@/components/RightRail";
import { SpineShell } from "@/components/SpineShell";
import { PresenceCapsule } from "@/components/PresenceCapsule";
import { DeepField } from "@/components/DeepField";
import { WorkspaceCanvas } from "@/components/WorkspaceCanvas";
import { CommandPalette } from "@/components/CommandPalette";
import { GlanceMode } from "@/components/GlanceMode";
import { HelpOverlay } from "@/components/HelpOverlay";
import { RadarDot } from "@/components/RadarDot";
import { jumpToNextAlert } from "@/stores/radar-store";
import { watchRadarAttention } from "@/lib/radar-attention";
import { Boardroom } from "@/components/Boardroom";
import { watchBoardroom } from "@/stores/boardroom-store";
import { AnimatePresence, motion } from "framer-motion";
import { Terminal, MessageSquare, Globe, BookOpen, Settings, Rocket, Radar, PanelsTopLeft, Moon } from "lucide-react";
import { getMotionPresets, prefersReducedMotion } from "@/lib/motion";
import { DOCK_STRIP_H, spineWidthFor } from "@/lib/panel-arrange";
import { api, cachedGetSetting } from "@/lib/api";
import {
  WORKSPACE_ALWAYS_ON_TOP_KEY,
  atmosphereVideoActive,
  serializeAlwaysOnTop,
} from "@/lib/workspace-atmosphere";
import { applyAlwaysOnTop, persistWindowGeometry } from "@/lib/window-chrome";
import {
  TOOL_OVERRIDES_KEY,
} from "@/lib/tool-overrides";
import { WORKSPACE_LENS_KEY } from "@/lib/workspace-lens";
import { WORKSPACE_TOOLS_KEY } from "@/lib/workspace-tools";
import { WORKSPACE_PRESETS_KEY } from "@/lib/workspace-presets";
import { WORKSPACE_SCENES_KEY } from "@/lib/workspace-scenes";
import { WORKSPACE_RITUALS_KEY } from "@/lib/workspace-rituals";

const PANEL_TYPE_ICON: Record<PanelType, typeof Terminal> = {
  terminal: Terminal,
  chat: MessageSquare,
  webview: Globe,
  research: BookOpen,
  settings: Settings,
  launcher: Rocket,
  mission: Radar,
  task: PanelsTopLeft,
  tonight: Moon,
};

// Pills share the half-width right of the capsule; past 4 the titles are unreadable.
const MAX_VISIBLE_PILLS = 4;

export default function App() {
  const { hydrated, restored } = useWorkspacePersistence();

  // New versions arrive by themselves: downloaded quietly, installed on close.
  useEffect(() => {
    void noteIfUpdated().catch(() => {});
    void startAutoUpdate();
  }, []);

  // P1-5: pre-warm the palette settings cache once the boot layout hydrate
  // lands, so the first Ctrl+K is render-only (no async populate flash).
  useEffect(() => {
    if (!hydrated) return;
    const keys = [
      TOOL_OVERRIDES_KEY,
      WORKSPACE_LENS_KEY,
      WORKSPACE_TOOLS_KEY,
      WORKSPACE_PRESETS_KEY,
      WORKSPACE_SCENES_KEY,
      WORKSPACE_RITUALS_KEY,
    ];
    keys.forEach((k) => { void cachedGetSetting(k).catch(() => {}); });
  }, [hydrated]);
  // Fine-grained selectors â€” bare useWorkspaceStore() re-rendered App (+ dock
  // pills) on every panel move/resize tick.
  const focusMode = useWorkspaceStore((s) => s.focusMode);
  const commandPaletteOpen = useWorkspaceStore((s) => s.commandPaletteOpen);
  const glanceMode = useWorkspaceStore((s) => s.glanceMode);
  const boardroomOpen = useWorkspaceStore((s) => s.boardroomOpen);
  const theaterMode = useWorkspaceStore((s) => s.theaterMode);
  const atmosphere = useWorkspaceStore((s) => s.atmosphere);
  const presenceState = useWorkspaceStore((s) => s.presenceState);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  // Dock only cares about minimized id/type/title + visible count â€” not x/y spam.
  const dockSig = useWorkspaceStore((s) => {
    const minimized = s.panels.filter((p) => p.minimized);
    const visibleCount = s.panels.length - minimized.length;
    return `${visibleCount}\n${minimized
      .map((p) => `${p.id}\t${p.type}\t${p.title}`)
      .join("\n")}`;
  });
  const presets = getMotionPresets(prefersReducedMotion());
  const [dockExpanded, setDockExpanded] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // The global key handler is bound once; read help state through a ref so
  // Esc closes Help instead of seeing a stale `false` and minimising a panel.
  const helpOpenRef = useRef(false);
  helpOpenRef.current = helpOpen;
  const videoOn = atmosphereVideoActive(atmosphere);

  const dockNl = dockSig.indexOf("\n");
  const visibleCount = Number(dockSig.slice(0, dockNl === -1 ? dockSig.length : dockNl));
  const minimized = (dockNl === -1 ? [] : dockSig.slice(dockNl + 1).split("\n"))
    .filter(Boolean)
    .map((row) => {
      const [id, type, ...titleParts] = row.split("\t");
      return { id, type: type as PanelType, title: titleParts.join("\t") };
    });

  // Phase 4: persist + restore window geometry (size/position).
  useEffect(() => persistWindowGeometry(), []);
  useEffect(() => watchRadarAttention(), []);
  useEffect(() => watchBoardroom(), []);

  // SOVEREIGN director — body[data-state] drives every calm/breathe rule.
  useEffect(() => {
    document.body.dataset.state = presenceState;
  }, [presenceState]);

  // Spine scales with the field (ultrawide law): one JS-owned clamp feeds the
  // CSS var so chrome, overlay padding and the arranger all agree.
  useEffect(() => {
    const sync = () => {
      document.documentElement.style.setProperty(
        "--spine-w",
        `${spineWidthFor(window.innerWidth)}px`
      );
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  // Transparent shell when atmosphere video paints; subtle tint fallback otherwise.
  useEffect(() => {
    const root = document.documentElement;
    if (videoOn) {
      root.dataset.atmosphere = "on";
      root.style.background = "transparent";
      document.body.style.background = "transparent";
    } else {
      root.dataset.atmosphere = "off";
      root.style.background = "";
      document.body.style.background = "";
    }
  }, [videoOn]);

  // First-run Command Deck only after hydrate, and only when still empty.
  useEffect(() => {
    if (!hydrated) return;
    if (useWorkspaceStore.getState().panels.length === 0) {
      openPanel("launcher");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  // Stable key handler â€” read live state via getState() so we don't tear down
  // / re-bind capture listeners on every palette/theater/focus flip.
  useEffect(() => {
    const persistAot = (on: boolean) => {
      useWorkspaceStore.getState().setAlwaysOnTop(on);
      void applyAlwaysOnTop(on);
      api
        .saveSetting(WORKSPACE_ALWAYS_ON_TOP_KEY, serializeAlwaysOnTop(on))
        .catch((err) => console.warn("[flow] always-on-top save failed", err));
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const s = useWorkspaceStore.getState();
      // The Boardroom handles its own keys; nothing behind it may move.
      if (s.boardroomOpen) return;

      if (mod && e.key === "/") {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
      if (mod && e.key === "k") {
        e.preventDefault();
        s.setCommandPalette(!s.commandPaletteOpen);
      }
      if (mod && e.key === "1") {
        e.preventDefault();
        s.toggleLeftRail();
      }
      if (mod && e.key === "2") {
        e.preventDefault();
        s.toggleRightRail();
      }
      if (mod && e.shiftKey && e.key === "F") {
        e.preventDefault();
        s.toggleFocusMode();
      }
      if (mod && e.shiftKey && (e.key === "T" || e.key === "t")) {
        e.preventDefault();
        s.toggleTheaterMode();
      }
      if (mod && e.shiftKey && (e.key === "S" || e.key === "s")) {
        e.preventDefault();
        s.toggleStageMode();
      }
      if (mod && e.shiftKey && (e.key === "A" || e.key === "a")) {
        e.preventDefault();
        persistAot(!s.alwaysOnTop);
      }
      // Agent Radar: jump to the terminal that most needs you. Shift is
      // required — plain Ctrl+J is newline inside Claude Code / shells.
      if (mod && e.shiftKey && (e.key === "j" || e.key === "J")) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) jumpToNextAlert();
      }
      if (mod && (e.key === "g" || e.key === "G")) {
        e.preventDefault();
        s.toggleGlance();
      }
      // Siphon Quartet: Ctrl+Tab / Ctrl+Shift+Tab when Quartet owns focus
      // (active member) or nothing is focused. Capture beats xterm; ignore
      // key-repeat so holding Ctrl+Tab does not skip slots. Skip palette/glance.
      if (mod && e.key === "Tab") {
        if (s.commandPaletteOpen || s.glanceMode) return;
        const members = s.panels.filter(
          (p) => isSiphonMember(p) && !p.minimized
        );
        if (members.length === 0) return;
        const active = s.panels.find((p) => p.id === s.activePanelId);
        // Don't steal Ctrl+Tab from chat/settings/etc.
        if (active && !isSiphonMember(active)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) s.cycleSiphon(e.shiftKey ? -1 : 1);
      }
      if (e.key === "Escape") {
        if (helpOpenRef.current) { setHelpOpen(false); return; }
        if (s.glanceMode) {
          s.toggleGlance();
        } else if (s.commandPaletteOpen) {
          s.setCommandPalette(false);
        } else if (s.stageMode) {
          s.exitStageMode();
        } else if (s.theaterMode) {
          s.setTheaterMode(false);
        } else if (s.activePanelId) {
          s.minimizePanel(s.activePanelId);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  // Brand-empty: collapse pills so session dock doesn't fight HANATRA mark.
  const brandEmptyDock = visibleCount === 0 && minimized.length > 0;
  const showExpandedPills = !brandEmptyDock || dockExpanded;
  const visiblePills = minimized.slice(0, MAX_VISIBLE_PILLS);
  const overflowPills = minimized.slice(MAX_VISIBLE_PILLS);

  useEffect(() => {
    if (!brandEmptyDock) setDockExpanded(false);
  }, [brandEmptyDock]);

  return (
    <>
    <UpdatingCard />
    <RemoteAlertBridge />
    <div
      // Safety net: the root must never scroll (overflow-hidden has no
      // scrollbar to undo it). Focusing an off-screen input — xterm's helper
      // textarea, an embed field — would otherwise shift the whole workspace.
      onScroll={(e) => {
        const el = e.currentTarget;
        if (el.scrollLeft || el.scrollTop) {
          el.scrollLeft = 0;
          el.scrollTop = 0;
        }
      }}
      className={`relative h-screen w-screen overflow-hidden ${
        videoOn ? "bg-transparent" : "bg-[#0b030e]"
      }`}
    >
      <AtmosphereLayer prefs={atmosphere} />

      {!videoOn && <DeepField />}
      <div className="grain" aria-hidden />

      <AnimatePresence>
        {!focusMode && <OverlayControls />}
      </AnimatePresence>

      {!focusMode && <SpineShell />}
      <LeftRail />
      <RightRail />
      <WorkspaceCanvas />

      {/* Cinematic cut — letterbox with peach hairlines, vignette, stamp */}
      <div className={`lbx t ${theaterMode ? "on" : ""}`} aria-hidden />
      <div className={`lbx b ${theaterMode ? "on" : ""}`} aria-hidden />
      <div className={`cine-vig ${theaterMode ? "on" : ""}`} aria-hidden />
      <div className={`cine-stamp ${theaterMode ? "on" : ""}`} aria-hidden>
        SCENE — CINEMATIC
      </div>

      <AnimatePresence>
        {commandPaletteOpen && <CommandPalette restored={restored} />}
      </AnimatePresence>

      <AnimatePresence>
        {glanceMode && <GlanceMode />}
      </AnimatePresence>

      <AnimatePresence>
        {boardroomOpen && <Boardroom />}
      </AnimatePresence>

      <AnimatePresence>
        {helpOpen && <HelpOverlay onClose={() => setHelpOpen(false)} />}
      </AnimatePresence>

      <AnimatePresence>
        {focusMode && (
          <motion.div
            initial={presets.dismiss.exit}
            animate={{ opacity: 1 }}
            exit={presets.dismiss.exit}
            transition={presets.dismiss.transition}
            className="absolute bottom-6 right-6 h-2 w-2 rounded-full bg-peach-200/80 animate-breathe"
          />
        )}
      </AnimatePresence>

      {/* Bottom dock, inside the strip panels keep free (DOCK_STRIP_H). The
          equal side columns hold the capsule at dead centre whatever is beside
          it. No z-index here: each child layers against the app on its own. */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-3 px-4"
        style={{ height: DOCK_STRIP_H }}
        data-bottom-dock
      >
        <div className={`flex min-w-0 ${focusMode ? "col-span-3 justify-center" : "justify-end"}`}>
          <VideoControls />
        </div>
        {!focusMode && (
          // Cinematic letterbox is z-70: her voice stays lit on top of it.
          <div style={{ zIndex: theaterMode ? 72 : 30 }}>
            <PresenceCapsule />
          </div>
        )}
        {!focusMode && minimized.length > 0 && (
          <div className="z-20 flex min-w-0 items-center gap-2 [&>*]:pointer-events-auto">
            {brandEmptyDock && !showExpandedPills ? (
              <CollapsedDock count={minimized.length} onExpand={() => setDockExpanded(true)} />
            ) : (
              <>
                {visiblePills.map((p) => (
                  <MinimizedPill key={p.id} id={p.id} title={p.title} type={p.type} />
                ))}
                {overflowPills.length > 0 && (
                  <OverflowPill panels={overflowPills} />
                )}
                {brandEmptyDock && (
                  <button
                    type="button"
                    onClick={() => setDockExpanded(false)}
                    className="rounded-full px-2 py-1.5 text-[10px] text-[var(--fg-faint)] transition-colors hover:text-[var(--fg-muted)]"
                    title="Collapse dock"
                  >
                    Less
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
    </>
  );
}

function CollapsedDock({ count, onExpand }: { count: number; onExpand: () => void }) {
  const pill = getMotionPresets(prefersReducedMotion()).pill;
  return (
    <motion.button
      initial={pill.initial}
      animate={pill.animate}
      exit={pill.exit}
      transition={pill.transition}
      onClick={onExpand}
      title="Show docked sessions"
      className="glass-light rounded-full px-3.5 py-1.5 text-[11px] tracking-wide text-[var(--fg-faint)] transition-colors hover:text-[var(--fg-muted)] panel-shadow"
    >
      {count} docked
    </motion.button>
  );
}

function MinimizedPill({
  id,
  title,
  type,
}: {
  id: string;
  title: string;
  type: PanelType;
}) {
  const restorePanel = useWorkspaceStore((s) => s.restorePanel);
  const Icon = PANEL_TYPE_ICON[type];
  const pill = getMotionPresets(prefersReducedMotion()).pill;
  return (
    <motion.button
      initial={pill.initial}
      animate={pill.animate}
      exit={pill.exit}
      transition={pill.transition}
      onClick={() => restorePanel(id)}
      title={title}
      className="glass-light flex min-w-0 max-w-[calc(18ch+28px)] items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] text-[var(--fg-muted)] transition-colors hover:text-[var(--fg)] panel-shadow"
    >
      <Icon size={11} strokeWidth={1.5} className="shrink-0" />
      <span className="truncate" style={{ maxWidth: "18ch" }}>{title}</span>
      {type === "terminal" && <RadarDot panelId={id} />}
    </motion.button>
  );
}

function OverflowPill({
  panels,
}: {
  panels: { id: string; title: string; type: PanelType }[];
}) {
  const [open, setOpen] = useState(false);
  const restorePanel = useWorkspaceStore((s) => s.restorePanel);
  const rootRef = useRef<HTMLDivElement>(null);
  const pill = getMotionPresets(prefersReducedMotion()).pill;

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <motion.button
        initial={pill.initial}
        animate={pill.animate}
        exit={pill.exit}
        transition={pill.transition}
        onClick={() => setOpen((v) => !v)}
        className="glass-light rounded-full px-3 py-1.5 text-[11px] text-[var(--fg-muted)] transition-colors hover:text-[var(--fg)] panel-shadow"
        aria-expanded={open}
        aria-haspopup="listbox"
      >
        +{panels.length}
      </motion.button>
      {open && (
        <div
          role="listbox"
          className="absolute bottom-full left-1/2 mb-2 min-w-[180px] -translate-x-1/2 overflow-hidden rounded-lg panel-shadow"
          style={{ background: "rgba(17, 17, 24, 0.95)", backdropFilter: "blur(16px)" }}
        >
          {panels.map((p) => {
            const Icon = PANEL_TYPE_ICON[p.type];
            return (
              <button
                key={p.id}
                role="option"
                onClick={() => {
                  restorePanel(p.id);
                  setOpen(false);
                }}
                title={p.title}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] text-[var(--fg-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--fg)]"
              >
                <Icon size={11} strokeWidth={1.5} className="shrink-0" />
                <span className="truncate">{p.title}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
