import { useRef, useCallback, useState, memo } from "react";
import { motion } from "framer-motion";
import {
  useWorkspaceStore,
  PanelState,
  panelStageScale,
  panelStageOpacity,
  isSiphonGhost,
  isSiphonMember,
  liveSiphonId,
  isTheaterDuckingEmbed,
  isPanelObscuredByHigher,
} from "@/stores/workspace-store";
import {
  pickSnapZone,
  snapWorkArea,
  snapZoneRect,
  type SnapZoneId,
} from "@/lib/edge-snap";
import {
  ATMOSPHERE_PANEL_GLASS,
  atmosphereVideoActive,
  cinemaVeilDucksEmbed,
  shouldPaintEmbedVeil,
} from "@/lib/workspace-atmosphere";
import { X, Minus } from "lucide-react";
import { TerminalPanelContent } from "@/components/panels/TerminalPanel";
import { ChatPanelContent } from "@/components/panels/ChatPanel";
import { WebviewPanelContent } from "@/components/panels/WebviewPanel";
import { ResearchPanelContent } from "@/components/panels/ResearchPanel";
import { SettingsPanelContent } from "@/components/panels/SettingsPanel";
import { LauncherPanelContent } from "@/components/panels/LauncherPanel";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { SiphonTabStrip } from "@/components/SiphonTabStrip";
import { RadarDot } from "@/components/RadarDot";
import { MissionControlPanelContent } from "@/components/panels/MissionControlPanel";
import { TaskSpacePanelContent } from "@/components/panels/TaskSpacePanel";
import { TonightPanelContent } from "@/components/panels/TonightPanel";
import { PanelActiveContext } from "@/components/panel-active-context";
import {
  getMotionPresets,
  prefersReducedMotion,
  snapSettleTransition,
} from "@/lib/motion";
import { createSettleController } from "@/lib/snap-settle";

type LiveGeo = { x: number; y: number; width: number; height: number };

type ResizeDir = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";

const MIN_PANEL_W = 320;
const MIN_PANEL_H = 200;

function FloatingPanelImpl({ panel }: { panel: PanelState }) {
  // Actions are stable zustand refs — never subscribe to the whole store.
  const focusPanel = useWorkspaceStore((s) => s.focusPanel);
  const closePanel = useWorkspaceStore((s) => s.closePanel);
  const minimizePanel = useWorkspaceStore((s) => s.minimizePanel);
  const movePanel = useWorkspaceStore((s) => s.movePanel);
  const setPanelGeometry = useWorkspaceStore((s) => s.setPanelGeometry);
  const setSnapPreview = useWorkspaceStore((s) => s.setSnapPreview);
  const setSettlingPanelId = useWorkspaceStore((s) => s.setSettlingPanelId);
  const edgeSnapEnabled = useWorkspaceStore((s) => s.edgeSnapEnabled);
  const stageMode = useWorkspaceStore((s) => s.stageMode);
  const theaterMode = useWorkspaceStore((s) => s.theaterMode);
  const isActive = useWorkspaceStore((s) => s.activePanelId === panel.id);
  const boardroomOpen = useWorkspaceStore((s) => s.boardroomOpen);
  // Boolean selectors — sibling geometry that doesn't change siphon/veil state
  // must not re-render this shell (no `s.panels` array subscription).
  const siphonGhost = useWorkspaceStore((s) => {
    const p = s.panels.find((x) => x.id === panel.id);
    return p ? isSiphonGhost(p, s.panels, s.activePanelId) : false;
  });
  const showSiphonStrip = useWorkspaceStore((s) => {
    const p = s.panels.find((x) => x.id === panel.id);
    if (!p || !isSiphonMember(p) || p.minimized) return false;
    return liveSiphonId(s.panels, s.activePanelId) === panel.id;
  });
  const webviewSeeThrough = useWorkspaceStore((s) => {
    if (panel.type !== "webview") return false;
    const p = s.panels.find((x) => x.id === panel.id);
    if (!p) return false;
    const surface =
      !p.minimized &&
      !isPanelObscuredByHigher(p, s.panels) &&
      !s.glanceMode &&
      !s.boardroomOpen &&
      !s.commandPaletteOpen &&
      !isTheaterDuckingEmbed(s.theaterMode, p.id, s.activePanelId) &&
      !cinemaVeilDucksEmbed(s.atmosphere, s.activePanelId === p.id);
    return shouldPaintEmbedVeil(s.atmosphere, p.minimized, surface);
  });
  const atmoVideoOn = useWorkspaceStore((s) => atmosphereVideoActive(s.atmosphere));

  const dragRef = useRef<{ startX: number; startY: number; panelX: number; panelY: number } | null>(null);
  const resizeRef = useRef<{
    dir: ResizeDir;
    startX: number;
    startY: number;
    rect: LiveGeo;
  } | null>(null);
  const stickyZoneRef = useRef<SnapZoneId | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Local geometry while dragging/resizing — avoids N store writes per mousemove. */
  const [liveGeo, setLiveGeo] = useState<LiveGeo | null>(null);
  /** One-shot: spring only on snap commit, not cascade/tile/hydrate. */
  const [settleSnap, setSettleSnap] = useState(false);
  const siphonMember = isSiphonMember(panel);
  const reduced = prefersReducedMotion();
  const summon = getMotionPresets(reduced).summon;
  const theater = getMotionPresets(reduced).theater;
  const stage = getMotionPresets(reduced).stage;
  const shellScale = panelStageScale(stageMode, isActive, panel.minimized);
  // Siphon Quartet keeps full shell opacity (see-through ghosts / sibling parity).
  const shellOpacity =
    siphonGhost || siphonMember
      ? 1
      : panelStageOpacity(stageMode, theaterMode, isActive, panel.minimized);
  const shellSeeThrough = siphonGhost || webviewSeeThrough;
  // Bleed law: terminals run translucent so the room (slab, kisses, deep
  // field, atmosphere video) reads through the CLI itself.
  const glassAlpha =
    panel.type === "terminal"
      ? atmoVideoOn
        ? 0.22
        : 0.38
      : atmoVideoOn
        ? ATMOSPHERE_PANEL_GLASS
        : 0.88;
  const geoTransition =
    dragging || !settleSnap ? { duration: 0 } : snapSettleTransition(reduced);

  const paintX = liveGeo?.x ?? panel.x;
  const paintY = liveGeo?.y ?? panel.y;
  const paintW = liveGeo?.width ?? panel.width;
  const paintH = liveGeo?.height ?? panel.height;

  const settleOptsRef = useRef({
    panelId: panel.id,
    reduced,
    setSettleSnap,
    setSettlingPanelId,
  });
  settleOptsRef.current = {
    panelId: panel.id,
    reduced,
    setSettleSnap,
    setSettlingPanelId,
  };

  /**
   * Owner-guarded setter: clear only if the store's settling panel is still
   * this one. A late clear from panel A must never null panel B's settle
   * (P1-4 — cross-panel race would unfreeze B's webview mid-spring).
   */
  const guardedSetSettlingPanelId = useCallback((id: string | null) => {
    if (id === null) {
      const cur = useWorkspaceStore.getState().settlingPanelId;
      if (cur !== settleOptsRef.current.panelId) return;
    }
    settleOptsRef.current.setSettlingPanelId(id);
  }, []);

  const settleRef = useRef(
    createSettleController({
      panelId: panel.id,
      reduced,
      setSettleSnap: (v) => settleOptsRef.current.setSettleSnap(v),
      setSettlingPanelId: guardedSetSettlingPanelId,
      getSettlingPanelId: () => useWorkspaceStore.getState().settlingPanelId,
    })
  );
  // Keep panelId / reduced current for begin() without recreating (would orphan safety timer).
  const beginSettle = useCallback(() => {
    const c = createSettleController({
      panelId: settleOptsRef.current.panelId,
      reduced: settleOptsRef.current.reduced,
      setSettleSnap: (v) => settleOptsRef.current.setSettleSnap(v),
      setSettlingPanelId: guardedSetSettlingPanelId,
      getSettlingPanelId: () => useWorkspaceStore.getState().settlingPanelId,
    });
    settleRef.current.clear();
    settleRef.current = c;
    c.begin();
  }, [guardedSetSettlingPanelId]);

  const clearSettle = useCallback(() => {
    settleRef.current.clear();
  }, []);

  const onDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      focusPanel(panel.id);
      stickyZoneRef.current = null;
      clearSettle();
      setSettlingPanelId(panel.id);
      setDragging(true);
      setLiveGeo({ x: panel.x, y: panel.y, width: panel.width, height: panel.height });
      dragRef.current = { startX: e.clientX, startY: e.clientY, panelX: panel.x, panelY: panel.y };

      const onMove = (ev: MouseEvent) => {
        if (!dragRef.current) return;
        const dx = ev.clientX - dragRef.current.startX;
        const dy = ev.clientY - dragRef.current.startY;
        const x = dragRef.current.panelX + dx;
        const y = dragRef.current.panelY + dy;
        // Local only — do not call movePanel (would re-render every panel).
        setLiveGeo((g) =>
          g ? { ...g, x, y } : { x, y, width: panel.width, height: panel.height }
        );
        if (edgeSnapEnabled) {
          const vp = { vw: window.innerWidth, vh: window.innerHeight };
          const zone = pickSnapZone(
            { x: ev.clientX, y: ev.clientY },
            vp,
            { stickyZone: stickyZoneRef.current }
          );
          stickyZoneRef.current = zone;
          setSnapPreview(zone ? snapZoneRect(zone, snapWorkArea(vp)) : null);
        } else {
          stickyZoneRef.current = null;
          setSnapPreview(null);
        }
      };
      const onUp = (ev: MouseEvent) => {
        if (edgeSnapEnabled) {
          const vp = { vw: window.innerWidth, vh: window.innerHeight };
          const zone = pickSnapZone(
            { x: ev.clientX, y: ev.clientY },
            vp,
            { stickyZone: stickyZoneRef.current }
          );
          // End drag before geometry write so framer-motion springs into the zone.
          setDragging(false);
          if (zone) {
            beginSettle();
            setPanelGeometry(panel.id, snapZoneRect(zone, snapWorkArea(vp)), vp);
          } else if (dragRef.current) {
            const dx = ev.clientX - dragRef.current.startX;
            const dy = ev.clientY - dragRef.current.startY;
            // Clear settle BEFORE the geometry commit so the persistence guard
            // (skip while settlingPanelId != null) actually saves the drag
            // (P1-4/audit: drag/resize were never persisted).
            setSettlingPanelId(null);
            movePanel(
              panel.id,
              dragRef.current.panelX + dx,
              dragRef.current.panelY + dy
            );
            clearSettle();
          } else {
            clearSettle();
          }
        } else {
          setDragging(false);
          if (dragRef.current) {
            const dx = ev.clientX - dragRef.current.startX;
            const dy = ev.clientY - dragRef.current.startY;
            setSettlingPanelId(null);
            movePanel(
              panel.id,
              dragRef.current.panelX + dx,
              dragRef.current.panelY + dy
            );
          }
          clearSettle();
        }
        setLiveGeo(null);
        stickyZoneRef.current = null;
        setSnapPreview(null);
        dragRef.current = null;
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [
      panel.id,
      panel.x,
      panel.y,
      panel.width,
      panel.height,
      focusPanel,
      movePanel,
      setPanelGeometry,
      setSnapPreview,
      setSettlingPanelId,
      edgeSnapEnabled,
      clearSettle,
      beginSettle,
    ]
  );

  /**
   * Direction-aware resize: `dir` picks which edges follow the pointer.
   * East/south grow; west/north move the opposite edge while shrinking,
   * anchoring the far edge. Commits atomically via setPanelGeometry.
   */
  const onResizeStart = useCallback(
    (e: React.MouseEvent, dir: ResizeDir) => {
      e.preventDefault();
      e.stopPropagation();
      focusPanel(panel.id);
      clearSettle();
      setSettlingPanelId(panel.id);
      setDragging(true);
      const rect = { x: panel.x, y: panel.y, width: panel.width, height: panel.height };
      setLiveGeo(rect);
      resizeRef.current = { dir, startX: e.clientX, startY: e.clientY, rect };

      const computeRect = (ev: MouseEvent): LiveGeo => {
        const ref = resizeRef.current;
        if (!ref) return rect;
        const dx = ev.clientX - ref.startX;
        const dy = ev.clientY - ref.startY;
        let { x, y, width, height } = ref.rect;
        if (ref.dir.includes("e")) width = Math.max(MIN_PANEL_W, ref.rect.width + dx);
        if (ref.dir.includes("s")) height = Math.max(MIN_PANEL_H, ref.rect.height + dy);
        if (ref.dir.includes("w")) {
          const w = Math.max(MIN_PANEL_W, ref.rect.width - dx);
          x = ref.rect.x + (ref.rect.width - w);
          width = w;
        }
        if (ref.dir.includes("n")) {
          const h = Math.max(MIN_PANEL_H, ref.rect.height - dy);
          y = ref.rect.y + (ref.rect.height - h);
          height = h;
        }
        return { x, y, width, height };
      };

      const onMove = (ev: MouseEvent) => {
        setLiveGeo(computeRect(ev));
      };
      const onUp = (ev: MouseEvent) => {
        setDragging(false);
        if (resizeRef.current) {
          // Clear settle BEFORE the geometry commit so persistence saves it.
          setSettlingPanelId(null);
          setPanelGeometry(panel.id, computeRect(ev), {
            vw: window.innerWidth,
            vh: window.innerHeight,
          });
        }
        setSettlingPanelId(null);
        setLiveGeo(null);
        resizeRef.current = null;
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [
      panel.id,
      panel.x,
      panel.y,
      panel.width,
      panel.height,
      focusPanel,
      setPanelGeometry,
      setSettlingPanelId,
      clearSettle,
    ]
  );

  return (
    <motion.div
      initial={summon.initial}
      animate={{
        ...summon.animate,
        opacity: shellOpacity,
        scale: shellScale,
        left: paintX,
        top: paintY,
        width: paintW,
        height: paintH,
      }}
      exit={summon.exit}
      transition={{
        ...summon.transition,
        opacity: stageMode ? stage.transition : theater.transition,
        scale: stage.transition,
        left: geoTransition,
        top: geoTransition,
        width: geoTransition,
        height: geoTransition,
      }}
      onAnimationComplete={(def) => {
        // Gate settle-clear to GEOMETRY animations only. framer-motion fires
        // this for every completed value; an opacity/scale tween (theater,
        // stage, summon) finishing mid-spring must not clear a live settle —
        // that would unfreeze the native webview while geometry is still
        // interpolating (P1-4).
        if (def) {
          const d = def as Record<string, unknown>;
          const isGeometry =
            "left" in d || "top" in d || "width" in d || "height" in d || "scale" in d;
          if (!isGeometry) return;
        }
        settleRef.current.onAnimationComplete();
      }}
      className={`absolute flex flex-col overflow-hidden rounded-xl panel-shadow ${isActive ? "glow-warm" : ""}`}
      style={{
        zIndex: panel.zIndex,
        transformOrigin: "center center",
        // Minimized panels stay mounted (so terminals/webviews keep their live
        // session) but are hidden. display:none also stops xterm/RO measuring.
        display: panel.minimized ? "none" : undefined,
        // Ghost Quartet: full shell ignores hits so clicks pass through to the
        // live panel / canvas (content alone was not enough — shell still ate).
        pointerEvents: siphonGhost ? "none" : undefined,
        // Ghost Quartet / ducked web see-through: transparent shell hole so
        // AtmosphereLayer shows through (title bar keeps its own scrim).
        background: shellSeeThrough
          ? "transparent"
          : `rgba(26, 9, 24, ${glassAlpha})`,
        // Skip blur while HD atmosphere is under panels — continuous blur of
        // full-bleed video on ultrawide @ DPR=2 is the main GPU cliff.
        backdropFilter:
          atmoVideoOn || shellSeeThrough ? "none" : "blur(20px)",
        boxShadow: isActive
          ? "0 8px 40px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,196,155,0.16) inset"
          : shellSeeThrough
            ? "0 0 0 1px rgba(255,240,228,0.06) inset"
            : "0 4px 24px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,240,228,0.03) inset",
      }}
      onMouseDown={() => focusPanel(panel.id)}
      data-panel-id={panel.id}
      data-panel-type={panel.type}
    >
      {/* Kiss lighting — edge glow only, never over content (readability sacred) */}
      {!shellSeeThrough && (
        <>
          <span className="kiss" aria-hidden />
          <span className="rimkiss" aria-hidden />
        </>
      )}
      {isActive && <span className="panel-hot-hairline" aria-hidden />}

      {/* Title bar (drag handle) — SOVEREIGN phead language */}
      <div
        data-drag-handle=""
        onMouseDown={onDragStart}
        className="relative z-[1] flex h-8 shrink-0 cursor-grab items-center justify-between gap-2 px-3 active:cursor-grabbing"
        style={{
          background: shellSeeThrough ? "rgba(255,240,228,0.04)" : "rgba(255,240,228,0.02)",
        }}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isActive && (panel.type === "terminal" || panel.type === "chat")
                ? "bg-alive shadow-[0_0_10px_#53e0ea]"
                : "bg-[var(--lav-faint)]"
            }`}
          />
          <span className="min-w-0 truncate font-display text-[10px] font-bold uppercase tracking-[0.26em] text-[var(--lav-mut)] select-none">
            {panel.title}
          </span>
          {panel.type === "terminal" && <RadarDot panelId={panel.id} />}
        </span>
        <div
          className="flex shrink-0 items-center gap-1"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {showSiphonStrip && <SiphonTabStrip panelId={panel.id} />}
          <button
            onClick={() => minimizePanel(panel.id)}
            className="rounded p-1 text-[var(--fg-faint)] transition-colors hover:text-[var(--fg-muted)]"
          >
            <Minus size={12} />
          </button>
          <button
            onClick={() => closePanel(panel.id)}
            className="rounded p-1 text-[var(--fg-faint)] transition-colors hover:text-red-400/80"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* Panel content */}
      <div
        className="relative z-[1] flex-1 overflow-hidden"
        style={
          siphonGhost
            ? { background: "transparent", pointerEvents: "none" }
            : undefined
        }
      >
        <PanelActiveContext.Provider value={isActive && !boardroomOpen}>
        <ErrorBoundary label={panel.title || panel.type}>
        {panel.type === "terminal" && (
          <TerminalPanelContent
            cmd={panel.meta?.cmd}
            cwd={panel.meta?.cwd}
            panelId={panel.id}
            seen={isActive && !siphonGhost && !panel.minimized && !boardroomOpen}
            ghosted={siphonGhost}
            // Fallback-live (focus outside Quartet) stays painted but must not
            // autofocus / eat keys — only the workspace-active member is live input.
            stdinMuted={siphonMember && !isActive}
          />
        )}
        {panel.type === "chat" && (
          <ChatPanelContent
            model={panel.meta?.model}
            conversationId={panel.meta?.conversationId}
            panelId={panel.id}
          />
        )}
        {panel.type === "webview" && <WebviewPanelContent url={panel.meta?.url} panelId={panel.id} />}
        {panel.type === "research" && <ResearchPanelContent />}
        {panel.type === "settings" && <SettingsPanelContent />}
        {panel.type === "launcher" && <LauncherPanelContent />}
        {panel.type === "mission" && <MissionControlPanelContent />}
        {panel.type === "tonight" && <TonightPanelContent />}
        {panel.type === "task" && (
          <TaskSpacePanelContent taskId={panel.meta?.taskId} panelId={panel.id} />
        )}
        </ErrorBoundary>
        </PanelActiveContext.Provider>
      </div>

      {/* Resize handles — invisible padded targets (>=20px hit area). Eight
          edges/corners so panels scale freely on all sides (W2 audit).
          Handles sit INSIDE the shell bounds: the shell is overflow-hidden,
          so negative offsets clip them to a sliver and make resize ungrabbable. */}
      <div
        onMouseDown={(e) => onResizeStart(e, "n")}
        className="absolute top-0 left-2 right-2 z-[2] h-1.5 cursor-n-resize touch-none"
      />
      <div
        onMouseDown={(e) => onResizeStart(e, "s")}
        className="absolute bottom-0 left-2 right-2 z-[2] h-2 cursor-s-resize touch-none"
      />
      <div
        onMouseDown={(e) => onResizeStart(e, "w")}
        className="absolute left-0 top-2 bottom-2 z-[2] w-2 cursor-w-resize touch-none"
      />
      <div
        onMouseDown={(e) => onResizeStart(e, "e")}
        className="absolute right-0 top-2 bottom-2 z-[2] w-2 cursor-e-resize touch-none"
      />
      <div
        onMouseDown={(e) => onResizeStart(e, "nw")}
        className="absolute left-0 top-0 z-[2] h-4 w-4 cursor-nw-resize touch-none"
      />
      <div
        onMouseDown={(e) => onResizeStart(e, "ne")}
        className="absolute right-0 top-0 z-[2] h-4 w-4 cursor-ne-resize touch-none"
      />
      <div
        onMouseDown={(e) => onResizeStart(e, "sw")}
        className="absolute bottom-0 left-0 z-[2] h-4 w-4 cursor-sw-resize touch-none"
      />
      <div
        onMouseDown={(e) => onResizeStart(e, "se")}
        className="absolute bottom-0 right-0 z-[2] h-4 w-4 cursor-se-resize touch-none"
      >
        <svg className="absolute bottom-1 right-1 text-[var(--fg-faint)]" width="8" height="8" viewBox="0 0 8 8">
          <path d="M7 1L1 7M7 4L4 7" stroke="currentColor" strokeWidth="1" fill="none" />
        </svg>
      </div>

      {/* Live WxH readout while resizing (instrumented feel, not blind). */}
      {dragging && resizeRef.current && liveGeo && (
        <div className="pointer-events-none absolute bottom-3 right-3 rounded bg-black/70 px-2 py-0.5 text-[10px] text-[var(--fg-muted)]">
          {Math.round(liveGeo.width)} × {Math.round(liveGeo.height)}
        </div>
      )}
    </motion.div>
  );
}

/** Skip re-render when parent remaps and this panel object is unchanged. */
export const FloatingPanel = memo(FloatingPanelImpl);

