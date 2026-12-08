import { create } from "zustand";
import {
  type AtmospherePrefs,
  defaultAtmospherePrefs,
  atmosphereVideoActive,
} from "@/lib/workspace-atmosphere";
import {
  DOCK_STRIP_H,
  MAX_VISIBLE_PANELS,
  smartArrangeRects,
  smartArrangeRectsWithDeck,
  spineWidthFor,
} from "@/lib/panel-arrange";

export type PanelType = "terminal" | "chat" | "webview" | "research" | "settings" | "launcher" | "mission" | "task" | "tonight";

export interface PanelState {
  id: string;
  type: PanelType;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  zIndex: number;
  meta?: Record<string, string>;
}

/** Persisted panel row — no runtime `id`. */
export interface LayoutPanelSnapshot {
  type: PanelType;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  zIndex: number;
  meta?: Record<string, string>;
}

export interface LayoutSnapshot {
  v: 1;
  leftRailOpen: boolean;
  rightRailOpen: boolean;
  activeIndex: number | null;
  panels: LayoutPanelSnapshot[];
}

export interface ViewportSize {
  vw: number;
  vh: number;
}

const PANEL_TYPES: ReadonlySet<string> = new Set([
  "terminal",
  "chat",
  "webview",
  "research",
  "settings",
  "launcher",
  "task",
]);

interface WorkspaceState {
  leftRailOpen: boolean;
  rightRailOpen: boolean;
  panels: PanelState[];
  activePanelId: string | null;
  nextZ: number;

  focusMode: boolean;
  commandPaletteOpen: boolean;
  glanceMode: boolean;
  /** Session-only: agents are presenting on the full-screen stage. */
  boardroomOpen: boolean;
  /** Session-only: spotlight active panel, dim other visible shells. */
  theaterMode: boolean;
  /** Session-only: CSS island scale + forced theater. */
  stageMode: boolean;
  /** Theater value captured at Stage enter; null when Stage off. */
  stageTheaterPrior: boolean | null;
  /**
   * SOVEREIGN director (session-only, v5 anchor): "idle" = cinema-when-idle
   * (thread pulse, kisses, rings breathe); "working" = calm (effects pause/dim).
   */
  presenceState: "idle" | "working";
  /** Edge snap magnets while dragging (persisted via settings kv). */
  edgeSnapEnabled: boolean;
  /** Ephemeral snap preview rect (CSS px); null when not dragging a magnet. */
  snapPreview: { x: number; y: number; width: number; height: number } | null;
  /** Local MP4 atmosphere prefs (persisted via settings kv). */
  atmosphere: AtmospherePrefs;
  /** Window always-on-top (persisted via settings kv). */
  alwaysOnTop: boolean;
  /**
   * Bumped on committed layout writes (snap/cascade/tile/hydrate) so native
   * webviews re-sync after CSS springs / palette close — not on every drag move.
   */
  layoutEpoch: number;
  /** Panel whose shell is mid-drag or mid-snap-spring; HWND must stay collapsed. */
  settlingPanelId: string | null;

  toggleLeftRail: () => void;
  toggleRightRail: () => void;
  setLeftRail: (open: boolean) => void;
  setRightRail: (open: boolean) => void;
  setPresenceState: (state: "idle" | "working") => void;

  openPanel: (type: PanelType, meta?: Record<string, string>) => void;
  closePanel: (id: string) => void;
  minimizePanel: (id: string) => void;
  restorePanel: (id: string) => void;
  focusPanel: (id: string) => void;
  movePanel: (id: string, x: number, y: number) => void;
  /** Atomic geometry write so webview set_bounds sees one update. */
  setPanelGeometry: (
    id: string,
    geo: { x: number; y: number; width: number; height: number },
    viewport?: ViewportSize
  ) => void;
  patchPanelMeta: (id: string, meta: Record<string, string>) => void;
  setSnapPreview: (
    rect: { x: number; y: number; width: number; height: number } | null
  ) => void;
  setEdgeSnapEnabled: (on: boolean) => void;
  toggleEdgeSnap: () => void;
  setAtmosphere: (prefs: AtmospherePrefs) => void;
  patchAtmosphere: (partial: Partial<AtmospherePrefs>) => void;
  setAlwaysOnTop: (on: boolean) => void;
  toggleAlwaysOnTop: () => void;
  setSettlingPanelId: (id: string | null) => void;

  hydrateLayout: (snapshot: LayoutSnapshot | null, viewport?: ViewportSize) => void;
  cascadePanels: (viewport?: ViewportSize) => void;
  /**
   * SOVEREIGN smart auto-arranger: every visible panel gets a count-appropriate
   * slot (max 6 — operator law). Pure geometry: z-order untouched.
   */
  arrangePanelsSmart: (viewport?: ViewportSize) => void;
  /** Ensure 4 bonded terminals, cascade group only, siphon to live. */
  ensureSiphonQuartet: (viewport?: ViewportSize) => void;
  siphonTo: (id: string) => void;
  cycleSiphon: (dir: 1 | -1) => void;
  tilePanels2: (viewport?: ViewportSize) => void;
  restoreAllPanels: () => void;
  minimizeOthers: () => void;
  /** Close minimized launcher/settings/research only — never PTY/webview/chat. */
  closeMinimizedChrome: () => void;
  /** Close every panel (ends live sessions). Opt-in from palette only. */
  closeAllPanels: () => void;
  toLayoutSnapshot: () => LayoutSnapshot;

  toggleFocusMode: () => void;
  setCommandPalette: (open: boolean) => void;
  toggleGlance: () => void;
  toggleTheaterMode: () => void;
  setTheaterMode: (on: boolean) => void;
  enterStageMode: () => void;
  exitStageMode: () => void;
  toggleStageMode: () => void;
}

/** Chrome panels: reopenable singletons, no live PTY/webview session. */
export function isChromePanelType(type: PanelType): boolean {
  return type === "launcher" || type === "settings" || type === "research";
}

/**
 * When the canvas is brand-empty (no visible panels), drop minimized chrome
 * so the dock only keeps session-bearing pills (terminal/chat/webview).
 */
export function pruneMinimizedChromeWhenEmpty(panels: PanelState[]): PanelState[] {
  if (panels.some((p) => !p.minimized)) return panels;
  return panels.filter((p) => !isChromePanelType(p.type));
}

let panelCounter = 0;

/** Fallback sizes when `window` is unavailable (SSR / early init). */
const FALLBACK_SIZE: Record<PanelType, { w: number; h: number }> = {
  terminal: { w: 680, h: 420 },
  chat: { w: 480, h: 560 },
  webview: { w: 1100, h: 720 },
  research: { w: 420, h: 500 },
  settings: { w: 520, h: 480 },
  launcher: { w: 560, h: 560 },
  mission: { w: 460, h: 620 },
  task: { w: 1180, h: 620 },
  tonight: { w: 560, h: 640 },
};

function liveViewport(override?: ViewportSize): ViewportSize {
  if (override) return override;
  if (typeof window !== "undefined") {
    return { vw: window.innerWidth, vh: window.innerHeight };
  }
  return { vw: 1400, vh: 900 };
}

/**
 * Size panels from the live workspace so embeds fill HANATRA Flow instead of
 * sitting as a fixed ~720×520 island on ultrawide / maximized windows.
 */
function defaultSizeFor(type: PanelType): { w: number; h: number } {
  if (typeof window === "undefined") return FALLBACK_SIZE[type];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const marginX = 80;
  const marginY = 100;
  const maxW = Math.max(320, vw - marginX);
  const maxH = Math.max(200, vh - marginY);

  const target: Record<PanelType, { w: number; h: number }> = {
    terminal: { w: Math.min(Math.max(Math.round(vw * 0.55), 680), maxW), h: Math.min(Math.max(Math.round(vh * 0.55), 420), maxH) },
    chat: { w: Math.min(Math.max(Math.round(vw * 0.38), 480), maxW), h: Math.min(Math.max(Math.round(vh * 0.7), 560), maxH) },
    webview: { w: Math.min(Math.max(Math.round(vw * 0.78), 960), maxW), h: Math.min(Math.max(Math.round(vh * 0.82), 640), maxH) },
    research: { w: Math.min(420, maxW), h: Math.min(Math.max(Math.round(vh * 0.65), 500), maxH) },
    settings: { w: Math.min(520, maxW), h: Math.min(Math.max(Math.round(vh * 0.6), 480), maxH) },
    launcher: { w: Math.min(560, maxW), h: Math.min(560, maxH) },
    mission: { w: Math.min(460, maxW), h: Math.min(Math.max(Math.round(vh * 0.7), 560), maxH) },
    task: { w: Math.min(Math.max(Math.round(vw * 0.82), 900), maxW), h: Math.min(Math.max(Math.round(vh * 0.82), 560), maxH) },
    tonight: { w: Math.min(560, maxW), h: Math.min(Math.max(Math.round(vh * 0.75), 600), maxH) },
  };
  return target[type];
}

const defaultTitle: Record<PanelType, string> = {
  terminal: "Terminal",
  chat: "Chat",
  webview: "Browser",
  research: "Research",
    settings: "Settings",
    launcher: "Command Deck",
    mission: "Mission Control",
    task: "Task Space",
    tonight: "Tonight",
  };

const MIN_W = 280;
const MIN_H = 180;
const PAD_X = 16;
const PAD_TOP = 48;
const PAD_BOTTOM = 16;

/** Clamp panel geometry into the viewport. Pure — does not mutate input. */
export function clampPanelGeometry(
  geo: { x: number; y: number; width: number; height: number },
  viewport: ViewportSize
): { x: number; y: number; width: number; height: number } {
  const left = PAD_X + spineWidthFor(viewport.vw);
  const maxW = Math.max(MIN_W, viewport.vw - left - PAD_X);
  const maxH = Math.max(MIN_H, viewport.vh - PAD_TOP - PAD_BOTTOM);
  const width = Math.min(Math.max(geo.width, MIN_W), maxW);
  const height = Math.min(Math.max(geo.height, MIN_H), maxH);
  const maxX = Math.max(left, viewport.vw - width - PAD_X);
  const maxY = Math.max(PAD_TOP, viewport.vh - height - PAD_BOTTOM);
  const x = Math.min(Math.max(geo.x, left), maxX);
  const y = Math.min(Math.max(geo.y, PAD_TOP), maxY);
  return { x, y, width, height };
}

/** The Command Deck must never restore smaller than a usable size — its tool
 *  list clips below ~480×400 and becomes unclickable. Applied on hydrate and
 *  on open/restore so a squeezed deck can't persist. */
export function ensureDeckUsable(
  geo: { x: number; y: number; width: number; height: number },
  viewport: ViewportSize
): { x: number; y: number; width: number; height: number } {
  const left = PAD_X + spineWidthFor(viewport.vw);
  const maxW = Math.max(MIN_W, viewport.vw - left - PAD_X);
  const maxH = Math.max(MIN_H, viewport.vh - PAD_TOP - PAD_BOTTOM);
  const width = Math.min(Math.max(geo.width, Math.min(480, maxW)), maxW);
  const height = Math.min(Math.max(geo.height, Math.min(400, maxH)), maxH);
  return { ...geo, width, height };
}

/** Axis-aligned overlap — used to decide when a native child webview must hide. */
export function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

/**
 * Native child webviews paint above the React canvas. A webview panel is
 * "obscured" when a higher-z panel overlaps it — the HWND must collapse or it
 * blocks the panel the user just focused.
 */
export function isPanelObscuredByHigher(
  panel: PanelState,
  panels: readonly PanelState[]
): boolean {
  return panels.some(
    (other) =>
      other.id !== panel.id &&
      !other.minimized &&
      other.zIndex > panel.zIndex &&
      rectsOverlap(panel, other)
  );
}

/** Ambient theater dim for inactive visible panel shells (CSS only). */
export const THEATER_DIM_OPACITY = 0.42;

/** Stage Mode inactive island scale (CSS only — store geometry unchanged). */
export const STAGE_ISLAND_SCALE = 0.72;

/** Soft letterbox bar height as fraction of viewport (top and bottom). */
export const STAGE_LETTERBOX_FRACTION = 0.06;

/** Bonded coding-stack group id stamped on `meta.siphonGroup`. */
export const SIPHON_GROUP_QUARTET = "quartet";
export const SIPHON_QUARTET_COUNT = 4;

export function isSiphonMember(panel: PanelState): boolean {
  return panel.type === "terminal" && panel.meta?.siphonGroup === SIPHON_GROUP_QUARTET;
}

/** Non-minimized Quartet members in store order. */
export function siphonMembers(panels: readonly PanelState[]): PanelState[] {
  return panels.filter((p) => isSiphonMember(p) && !p.minimized);
}

/**
 * Live Quartet id: active if in group, else highest-z member.
 * Pure — used by FloatingPanel ghost duck + siphon cycle.
 */
export function liveSiphonId(
  panels: readonly PanelState[],
  activePanelId: string | null
): string | null {
  const members = siphonMembers(panels);
  if (members.length === 0) return null;
  if (activePanelId && members.some((m) => m.id === activePanelId)) {
    return activePanelId;
  }
  return members.reduce((best, p) => (p.zIndex >= best.zIndex ? p : best)).id;
}

export function isSiphonGhost(
  panel: PanelState,
  panels: readonly PanelState[],
  activePanelId: string | null
): boolean {
  if (!isSiphonMember(panel) || panel.minimized) return false;
  const live = liveSiphonId(panels, activePanelId);
  return live != null && panel.id !== live;
}

/**
 * Opacity for a panel shell under ambient theater. Minimized / active / off → 1.
 * Pure — used by FloatingPanel + tests; does not touch HWND (see WebviewPanel).
 */
export function panelTheaterOpacity(
  theaterMode: boolean,
  isActive: boolean,
  minimized: boolean
): number {
  if (!theaterMode || minimized || isActive) return 1;
  return THEATER_DIM_OPACITY;
}

/**
 * Shell opacity with Siphon Quartet override: all Quartet members stay at full
 * shell opacity (ghosts need see-through; z-fallback “live” must not theater-dim
 * brighter/darker than siblings when focus is outside the stack).
 */
export function panelShellOpacity(
  theaterMode: boolean,
  isActive: boolean,
  minimized: boolean,
  siphonGhost: boolean,
  siphonMember = false
): number {
  if (siphonGhost || siphonMember) return 1;
  return panelTheaterOpacity(theaterMode, isActive, minimized);
}

/**
 * Theater ducks native embeds on inactive panels the same way Glance collapses
 * the surface — CSS opacity never dims a child HWND.
 */
export function isTheaterDuckingEmbed(
  theaterMode: boolean,
  panelId: string,
  activePanelId: string | null
): boolean {
  return theaterMode && activePanelId !== panelId;
}

/**
 * Stage Mode island scale. Minimized / active / off → 1; inactive visible → 0.72.
 * Pure — FloatingPanel CSS only; never writes panel geometry.
 */
export function panelStageScale(
  stageMode: boolean,
  isActive: boolean,
  minimized: boolean
): number {
  if (!stageMode || minimized || isActive) return 1;
  return STAGE_ISLAND_SCALE;
}

/**
 * Shell opacity under Stage (forces theater dim matrix) or Ambient Theater alone.
 */
export function panelStageOpacity(
  stageMode: boolean,
  theaterMode: boolean,
  isActive: boolean,
  minimized: boolean
): number {
  if (stageMode) return panelTheaterOpacity(true, isActive, minimized);
  return panelTheaterOpacity(theaterMode, isActive, minimized);
}

/** Soft letterbox only when Stage is on and atmosphere video is painting. */
export function shouldShowStageLetterbox(
  stageMode: boolean,
  atmosphere: AtmospherePrefs
): boolean {
  return stageMode && atmosphereVideoActive(atmosphere);
}

export function serializeLayout(snapshot: LayoutSnapshot): string {
  return JSON.stringify(snapshot);
}

export function parseLayout(raw: string | null | undefined): LayoutSnapshot | null {
  if (raw == null || raw === "") return null;
  try {
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== "object") return null;
    const obj = data as Record<string, unknown>;
    if (obj.v !== 1) return null;
    if (!Array.isArray(obj.panels)) return null;

    const panels: LayoutPanelSnapshot[] = [];
    for (const item of obj.panels) {
      if (!item || typeof item !== "object") return null;
      const p = item as Record<string, unknown>;
      if (typeof p.type !== "string" || !PANEL_TYPES.has(p.type)) return null;
      if (typeof p.title !== "string") return null;
      if (typeof p.x !== "number" || typeof p.y !== "number") return null;
      if (typeof p.width !== "number" || typeof p.height !== "number") return null;
      if (typeof p.minimized !== "boolean" || typeof p.zIndex !== "number") return null;
      let meta: Record<string, string> | undefined;
      if (p.meta != null) {
        if (typeof p.meta !== "object" || Array.isArray(p.meta)) return null;
        meta = {};
        for (const [k, v] of Object.entries(p.meta as Record<string, unknown>)) {
          if (typeof v === "string") meta[k] = v;
        }
      }
      panels.push({
        type: p.type as PanelType,
        title: p.title,
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        minimized: p.minimized,
        zIndex: p.zIndex,
        meta,
      });
    }

    const activeIndex =
      obj.activeIndex === null || obj.activeIndex === undefined
        ? null
        : typeof obj.activeIndex === "number" &&
            Number.isInteger(obj.activeIndex) &&
            obj.activeIndex >= 0 &&
            obj.activeIndex < panels.length
          ? obj.activeIndex
          : null;

    return {
      v: 1,
      leftRailOpen: Boolean(obj.leftRailOpen),
      rightRailOpen: Boolean(obj.rightRailOpen),
      activeIndex,
      panels,
    };
  } catch {
    return null;
  }
}

/** Test helper — resets module counter + store to empty defaults. */
export function __resetWorkspaceStoreForTests(): void {
  panelCounter = 0;
  useWorkspaceStore.setState({
    leftRailOpen: false,
    rightRailOpen: false,
    panels: [],
    activePanelId: null,
    nextZ: 10,
    focusMode: false,
    commandPaletteOpen: false,
    glanceMode: false,
    boardroomOpen: false,
    theaterMode: false,
    stageMode: false,
    stageTheaterPrior: null,
    presenceState: "idle",
    edgeSnapEnabled: true,
    snapPreview: null,
    atmosphere: defaultAtmospherePrefs(),
    alwaysOnTop: false,
    layoutEpoch: 0,
    settlingPanelId: null,
  });
}

/** Batch layout commands (Siphon Quartet) suspend the auto-sorter mid-flight. */
let autoArrangeSuspended = false;

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  leftRailOpen: false,
  rightRailOpen: false,
  panels: [],
  activePanelId: null,
  nextZ: 10,
  focusMode: false,
  commandPaletteOpen: false,
  glanceMode: false,
  boardroomOpen: false,
  theaterMode: false,
  stageMode: false,
  stageTheaterPrior: null,
  presenceState: "idle",
  edgeSnapEnabled: true,
  snapPreview: null,
  atmosphere: defaultAtmospherePrefs(),
  alwaysOnTop: false,
  layoutEpoch: 0,
  settlingPanelId: null,

  toggleLeftRail: () => set((s) => ({ leftRailOpen: !s.leftRailOpen })),
  toggleRightRail: () => set((s) => ({ rightRailOpen: !s.rightRailOpen })),
  setLeftRail: (open) => set({ leftRailOpen: open }),
  setRightRail: (open) => set({ rightRailOpen: open }),

  openPanel: (type, meta) => {
    const { panels, nextZ } = get();
    // Singleton: Command Deck + Settings + Research — reopen focuses/restores instead of stacking.
    // Chat stays multi-open (cold-start / parallel threads may want more than one).
    if (type === "launcher" || type === "settings" || type === "research" || type === "mission" || type === "tonight") {
      const existing = panels.find((p) => p.type === type);
      if (existing) {
        get().focusPanel(existing.id);
        if (existing.minimized) get().restorePanel(existing.id);
        // A squeezed deck (e.g. a persisted 280×180) is unusable — bump it.
        if (type === "launcher") {
          const vp = liveViewport();
          const usable = ensureDeckUsable(existing, vp);
          if (usable.width !== existing.width || usable.height !== existing.height) {
            get().setPanelGeometry(existing.id, usable, vp);
          }
        }
        return;
      }
    }
    // One blank creator panel: clicking NEW TASK again focuses it, never stacks.
    if (type === "task" && !meta?.taskId) {
      const existing = panels.find((p) => p.type === "task" && !p.meta?.taskId);
      if (existing) {
        get().focusPanel(existing.id);
        if (existing.minimized) get().restorePanel(existing.id);
        return;
      }
    }
    // One panel per task workspace — reopening a task focuses its existing panel.
    if (type === "task" && meta?.taskId) {
      const existing = panels.find(
        (p) => p.type === "task" && p.meta?.taskId === meta.taskId
      );
      if (existing) {
        get().focusPanel(existing.id);
        if (existing.minimized) get().restorePanel(existing.id);
        return;
      }
    }
    // Dedupe webviews by URL; distinct URLs (and terminals) stay creatable.
    if (type === "webview" && meta?.url) {
      const existing = panels.find((p) => p.type === "webview" && p.meta?.url === meta.url);
      if (existing) {
        get().focusPanel(existing.id);
        if (existing.minimized) get().restorePanel(existing.id);
        return;
      }
    }

    const id = `panel-${++panelCounter}`;
    const size = defaultSizeFor(type);
    const offset = (panels.length % 5) * 30;
    const title = meta?.title
      ? meta.title
      : type === "webview" && meta?.url
        ? new URL(meta.url).hostname
        : type === "chat" && meta?.model
          ? `Chat · ${meta.model}`
          : defaultTitle[type];

    const vw = typeof window !== "undefined" ? window.innerWidth : 1400;
    const vh = typeof window !== "undefined" ? window.innerHeight : 900;
    const x = Math.max(16, Math.min(120 + offset, Math.max(16, vw - size.w - 16)));
    const y = Math.max(48, Math.min(80 + offset, Math.max(48, vh - size.h - 16)));

    const panel: PanelState = {
      id,
      type,
      title,
      x,
      y,
      width: size.w,
      height: size.h,
      minimized: false,
      zIndex: nextZ,
      meta,
    };

    set({ panels: [...panels, panel], activePanelId: id, nextZ: nextZ + 1 });

    // SOVEREIGN auto-sort: ceiling of 6 visible (oldest drops to the dock),
    // then every visible panel re-slots for the new count. Suspended while a
    // batch layout command (Siphon Quartet staircase) owns geometry.
    if (autoArrangeSuspended) return;
    const visible = get().panels.filter((p) => !p.minimized);
    if (visible.length > MAX_VISIBLE_PANELS) {
      const oldest = visible.find((p) => p.id !== id);
      if (oldest) get().minimizePanel(oldest.id);
    } else {
      get().arrangePanelsSmart();
    }
  },

  closePanel: (id) => {
    set((s) => {
      const panels = pruneMinimizedChromeWhenEmpty(s.panels.filter((p) => p.id !== id));
      const closed = s.panels.find((p) => p.id === id);
      // W2 audit: closing the live Siphon slot left every remaining member
      // stdin-muted (activePanelId null → all ghosted → input lockout). Promote
      // whenever the closed panel was a Quartet member AND the live id — even
      // when workspace focus is elsewhere (e.g. closing from the dock over a
      // webview) — so the Quartet always keeps a live, input-accepting member.
      let active = s.activePanelId === id ? null : s.activePanelId;
      const closedWasLive = liveSiphonId(s.panels, s.activePanelId) === id;
      if (closed && isSiphonMember(closed) && (active === null || closedWasLive)) {
        const live = liveSiphonId(panels, active);
        if (live) active = live;
      }
      return { panels, activePanelId: active };
    });
    // Auto-sort keeps the remaining visible panels slotted for their new count.
    if (get().panels.some((p) => !p.minimized)) get().arrangePanelsSmart();
  },

  minimizePanel: (id) => {
    set((s) => {
      const panels = pruneMinimizedChromeWhenEmpty(
        s.panels.map((p) => (p.id === id ? { ...p, minimized: true } : p))
      );
      const closed = s.panels.find((p) => p.id === id);
      // Same promotion on minimize of the live slot.
      let active = s.activePanelId === id ? null : s.activePanelId;
      const closedWasLive = liveSiphonId(s.panels, s.activePanelId) === id;
      if (closed && isSiphonMember(closed) && (active === null || closedWasLive)) {
        const live = liveSiphonId(panels, active);
        if (live) active = live;
      }
      return { panels, activePanelId: active };
    });
    // Auto-sort the survivors into their new count's slots.
    if (get().panels.some((p) => !p.minimized)) get().arrangePanelsSmart();
  },

  restorePanel: (id) => {
    const { nextZ } = get();
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === id ? { ...p, minimized: false, zIndex: nextZ } : p
      ),
      activePanelId: id,
      nextZ: nextZ + 1,
    }));
    // Ceiling holds on restore too: oldest visible drops to the dock, re-slot.
    const visible = get().panels.filter((p) => !p.minimized);
    if (visible.length > MAX_VISIBLE_PANELS) {
      const oldest = visible.find((p) => p.id !== id);
      if (oldest) get().minimizePanel(oldest.id);
    } else {
      get().arrangePanelsSmart();
    }
  },

  focusPanel: (id) => {
    const s = get();
    const panel = s.panels.find((p) => p.id === id);
    if (!panel) return;
    // Already active and on top — skip z bump (stops Ctrl+Tab / click thrash).
    if (s.activePanelId === id && panel.zIndex === s.nextZ - 1) return;
    const { nextZ } = s;
    set({
      panels: s.panels.map((p) => (p.id === id ? { ...p, zIndex: nextZ } : p)),
      activePanelId: id,
      nextZ: nextZ + 1,
    });
  },

  movePanel: (id, x, y) => {
    const vp = liveViewport();
    set((s) => ({
      panels: s.panels.map((p) => {
        if (p.id !== id) return p;
        const clamped = clampPanelGeometry({ x, y, width: p.width, height: p.height }, vp);
        return { ...p, x: clamped.x, y: clamped.y };
      }),
    }));
  },

  setPanelGeometry: (id, geo, viewport) => {
    const clamped = clampPanelGeometry(geo, liveViewport(viewport));
    set((s) => ({
      panels: s.panels.map((p) => (p.id === id ? { ...p, ...clamped } : p)),
      layoutEpoch: s.layoutEpoch + 1,
    }));
  },

  patchPanelMeta: (id, meta) =>
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === id ? { ...p, meta: { ...p.meta, ...meta } } : p
      ),
    })),

  hydrateLayout: (snapshot, viewport) => {
    if (!snapshot || snapshot.v !== 1) return;
    const vp = liveViewport(viewport);
    panelCounter = 0;
    let maxZ = 9;
    const panels: PanelState[] = snapshot.panels.map((row) => {
      const geo =
        row.type === "launcher"
          ? clampPanelGeometry(ensureDeckUsable(row, vp), vp)
          : clampPanelGeometry(row, vp);
      const id = `panel-${++panelCounter}`;
      maxZ = Math.max(maxZ, row.zIndex);
      return {
        id,
        type: row.type,
        title: row.title,
        x: geo.x,
        y: geo.y,
        width: geo.width,
        height: geo.height,
        minimized: row.minimized,
        zIndex: row.zIndex,
        meta: row.meta ? { ...row.meta } : undefined,
      };
    });
    const activePanelId =
      snapshot.activeIndex != null && panels[snapshot.activeIndex]
        ? panels[snapshot.activeIndex].id
        : null;
    set((s) => ({
      panels,
      activePanelId,
      leftRailOpen: snapshot.leftRailOpen,
      rightRailOpen: snapshot.rightRailOpen,
      nextZ: maxZ + 1,
      layoutEpoch: s.layoutEpoch + 1,
    }));
  },

  cascadePanels: (viewport) => {
    const vp = liveViewport(viewport);
    // 2×2 quadrants (not Siphon Quartet staircase):
    //   [0] left-top  | [2] right-top
    //   [1] left-bot  | [3] right-bot
    const gap = 12;
    const left = PAD_X + spineWidthFor(vp.vw);
    const usableW = vp.vw - left - PAD_X;
    const usableH = vp.vh - PAD_TOP - DOCK_STRIP_H;
    const colW = Math.max(MIN_W, Math.floor((usableW - gap) / 2));
    const rowH = Math.max(MIN_H, Math.floor((usableH - gap) / 2));
    const slots = [
      { x: left, y: PAD_TOP },
      { x: left, y: PAD_TOP + rowH + gap },
      { x: left + colW + gap, y: PAD_TOP },
      { x: left + colW + gap, y: PAD_TOP + rowH + gap },
    ] as const;

    set((s) => {
      const visibleIdx = s.panels
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => !p.minimized)
        .slice(0, 4);
      const slotById = new Map(
        visibleIdx.map(({ p }, slot) => [p.id, slot] as const)
      );
      let nextZ = s.nextZ;
      let topId: string | null = null;
      const panels = s.panels.map((p) => {
        const slot = slotById.get(p.id);
        if (slot == null) return p;
        const zIndex = nextZ;
        nextZ += 1;
        topId = p.id;
        const geo = clampPanelGeometry(
          {
            x: slots[slot].x,
            y: slots[slot].y,
            width: colW,
            height: rowH,
          },
          vp
        );
        return { ...p, ...geo, zIndex };
      });
      return {
        panels,
        nextZ,
        activePanelId: topId ?? s.activePanelId,
        layoutEpoch: s.layoutEpoch + 1,
      };
    });
  },

  arrangePanelsSmart: (viewport) => {
    const vp = liveViewport(viewport);
    set((s) => {
      const visible = s.panels
        .filter((p) => !p.minimized)
        .slice(0, MAX_VISIBLE_PANELS);
      const launcher = visible.find((p) => p.type === "launcher");
      let rectById: Map<string, { x: number; y: number; width: number; height: number }>;
      if (launcher && visible.length > 1) {
        // The Command Deck is a launcher hub — pin it at a usable left slot so
        // launching tools never squeezes its tool list into unclickable rows.
        const { deck, others } = smartArrangeRectsWithDeck(
          visible.length,
          vp.vw,
          vp.vh
        );
        const othersList = visible.filter((p) => p.type !== "launcher");
        rectById = new Map([
          [launcher.id, deck],
          ...othersList.map((p, i) => [p.id, others[i]] as const),
        ]);
      } else {
        const rects = smartArrangeRects(visible.length, vp.vw, vp.vh);
        rectById = new Map(
          visible.map((p, i) => [p.id, rects[i]] as const)
        );
      }
      const panels = s.panels.map((p) => {
        const rect = rectById.get(p.id);
        if (!rect) return p;
        // Pure geometry — z-order and Siphon live-fallback semantics stay
        // exactly as the operator left them.
        return { ...p, ...clampPanelGeometry(rect, vp) };
      });
      return { panels, layoutEpoch: s.layoutEpoch + 1 };
    });
  },

  ensureSiphonQuartet: (viewport) => {
    const vp = liveViewport(viewport);
    const prevActive = get().activePanelId;

    // Batch layout command: the staircase owns geometry for its duration —
    // auto-arrange (and its 6-ceiling) stays hands-off until it completes.
    autoArrangeSuspended = true;
    try {
    // Prefer restoring minimized Quartet members before minting new PTYs.
    const restoreMinimizedSiphon = () => {
      for (const p of get().panels) {
        if (isSiphonMember(p) && p.minimized) {
          get().restorePanel(p.id);
        }
      }
    };
    restoreMinimizedSiphon();

    // Tag existing visible terminals until we have 4 members (reuse first).
    const tagUntilFull = () => {
      const members = siphonMembers(get().panels);
      if (members.length >= SIPHON_QUARTET_COUNT) return;
      const need = SIPHON_QUARTET_COUNT - members.length;
      const pool = get().panels.filter(
        (p) => p.type === "terminal" && !p.minimized && !isSiphonMember(p)
      );
      for (const p of pool.slice(0, need)) {
        get().patchPanelMeta(p.id, { siphonGroup: SIPHON_GROUP_QUARTET });
      }
    };
    tagUntilFull();

    // Open bare shells for remaining slots.
    while (siphonMembers(get().panels).length < SIPHON_QUARTET_COUNT) {
      get().openPanel("terminal", { siphonGroup: SIPHON_GROUP_QUARTET });
    }

    // Cap at 4 over ALL tagged members (including minimized) so a later
    // restore cannot push the stack past four.
    const allTagged = get().panels.filter((p) => isSiphonMember(p));
    if (allTagged.length > SIPHON_QUARTET_COUNT) {
      const keep = new Set(allTagged.slice(0, SIPHON_QUARTET_COUNT).map((p) => p.id));
      set((s) => ({
        panels: s.panels.map((p) => {
          if (!isSiphonMember(p) || keep.has(p.id)) return p;
          const { siphonGroup: _drop, ...rest } = p.meta ?? {};
          void _drop;
          const meta = Object.keys(rest).length > 0 ? rest : undefined;
          return { ...p, meta };
        }),
      }));
    }

    // Cascade Quartet members only (shared half-canvas staircase).
    const left = PAD_X + spineWidthFor(vp.vw);
    const usableW = vp.vw - left - PAD_X;
    const usableH = vp.vh - PAD_TOP - PAD_BOTTOM;
    const cascadeW = Math.min(Math.max(Math.round(usableW * 0.52), MIN_W), usableW);
    const cascadeH = Math.min(Math.max(Math.round(usableH * 0.58), MIN_H), usableH);
    const step = 36;
    const originX = left + 24;
    const originY = PAD_TOP + 16;

    set((s) => {
      const memberIds = new Set(siphonMembers(s.panels).map((m) => m.id));
      let i = 0;
      let nextZ = s.nextZ;
      const panels = s.panels.map((p) => {
        if (!memberIds.has(p.id)) return p;
        const offset = i * step;
        i += 1;
        const zIndex = nextZ;
        nextZ += 1;
        const geo = clampPanelGeometry(
          {
            x: originX + offset,
            y: originY + offset,
            width: cascadeW,
            height: cascadeH,
          },
          vp
        );
        return { ...p, ...geo, zIndex };
      });
      return {
        panels,
        nextZ,
        layoutEpoch: s.layoutEpoch + 1,
      };
    });

    // Name the slots so the live title bar says WHICH slot is showing —
    // four identical "Terminal" shells made switching look like a no-op.
    // Only default titles are renamed; a custom/agent title is kept.
    set((s) => {
      const order = siphonMembers(s.panels).map((m) => m.id);
      return {
        panels: s.panels.map((p) => {
          const slot = order.indexOf(p.id);
          if (slot === -1) return p;
          if (p.title !== defaultTitle.terminal && !/^Quartet \d$/.test(p.title)) return p;
          return { ...p, title: `Quartet ${slot + 1}` };
        }),
      };
    });

    const members = siphonMembers(get().panels);
    const preferred =
      prevActive && members.some((m) => m.id === prevActive)
        ? prevActive
        : members[0]?.id;
    if (preferred) get().siphonTo(preferred);
    } finally {
      autoArrangeSuspended = false;
    }
  },

  siphonTo: (id) => {
    const panel = get().panels.find((p) => p.id === id);
    if (!panel || !isSiphonMember(panel)) return;
    if (panel.minimized) {
      get().restorePanel(id);
      return;
    }
    get().focusPanel(id);
  },

  cycleSiphon: (dir) => {
    const members = siphonMembers(get().panels);
    if (members.length === 0) return;
    const live = liveSiphonId(get().panels, get().activePanelId);
    const idx = Math.max(
      0,
      members.findIndex((m) => m.id === live)
    );
    const next = members[(idx + dir + members.length) % members.length];
    if (next) get().siphonTo(next.id);
  },

  tilePanels2: (viewport) => {
    const vp = liveViewport(viewport);
    const gap = 12;
    const left = PAD_X + spineWidthFor(vp.vw);
    const usableW = vp.vw - left - PAD_X;
    const usableH = vp.vh - PAD_TOP - DOCK_STRIP_H;
    const colW = Math.max(MIN_W, Math.floor((usableW - gap) / 2));

    set((s) => {
      const visibleIdx = s.panels
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => !p.minimized);
      const rows = Math.max(1, Math.ceil(visibleIdx.length / 2));
      const rowH = Math.max(MIN_H, Math.floor((usableH - gap * (rows - 1)) / rows));

      let vis = 0;
      return {
        panels: s.panels.map((p) => {
          if (p.minimized) return p;
          const col = vis % 2;
          const row = Math.floor(vis / 2);
          vis += 1;
          const geo = clampPanelGeometry(
            {
              x: left + col * (colW + gap),
              y: PAD_TOP + row * (rowH + gap),
              width: colW,
              height: rowH,
            },
            vp
          );
          return { ...p, ...geo };
        }),
        layoutEpoch: s.layoutEpoch + 1,
      };
    });
  },

  restoreAllPanels: () =>
    set((s) => ({
      panels: s.panels.map((p) => (p.minimized ? { ...p, minimized: false } : p)),
    })),

  minimizeOthers: () => {
    const { activePanelId } = get();
    if (!activePanelId) return;
    set((s) => ({
      panels: pruneMinimizedChromeWhenEmpty(
        s.panels.map((p) =>
          p.id === activePanelId
            ? p.minimized
              ? { ...p, minimized: false }
              : p
            : p.minimized
              ? p
              : { ...p, minimized: true }
        )
      ),
    }));
  },

  closeMinimizedChrome: () =>
    set((s) => ({
      panels: s.panels.filter((p) => !(p.minimized && isChromePanelType(p.type))),
    })),

  closeAllPanels: () =>
    set({
      panels: [],
      activePanelId: null,
    }),

  toLayoutSnapshot: () => {
    const s = get();
    const activeIndex =
      s.activePanelId == null
        ? null
        : (() => {
            const idx = s.panels.findIndex((p) => p.id === s.activePanelId);
            return idx >= 0 ? idx : null;
          })();
    return {
      v: 1 as const,
      leftRailOpen: s.leftRailOpen,
      rightRailOpen: s.rightRailOpen,
      activeIndex,
      panels: s.panels.map((p) => ({
        type: p.type,
        title: p.title,
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        minimized: p.minimized,
        zIndex: p.zIndex,
        meta: p.meta ? { ...p.meta } : undefined,
      })),
    };
  },

  toggleFocusMode: () =>
    set((s) => ({
      focusMode: !s.focusMode,
      leftRailOpen: false,
      rightRailOpen: false,
      commandPaletteOpen: false,
    })),

  setCommandPalette: (open) => set({ commandPaletteOpen: open }),
  toggleGlance: () => set((s) => ({ glanceMode: !s.glanceMode })),
  toggleTheaterMode: () => {
    const s = get();
    if (s.stageMode) {
      s.exitStageMode();
      return;
    }
    set((st) => ({ theaterMode: !st.theaterMode }));
  },
  setTheaterMode: (on) => {
    const s = get();
    // Stage owns theater; Esc uses exitStageMode first.
    if (s.stageMode && !on) return;
    set({ theaterMode: on });
  },
  enterStageMode: () =>
    set((s) => {
      if (s.stageMode) return s;
      return {
        stageMode: true,
        stageTheaterPrior: s.theaterMode,
        theaterMode: true,
      };
    }),
  exitStageMode: () =>
    set((s) => {
      if (!s.stageMode) return s;
      const prior = s.stageTheaterPrior ?? false;
      return {
        stageMode: false,
        stageTheaterPrior: null,
        theaterMode: prior,
      };
    }),
  toggleStageMode: () => {
    const s = get();
    if (s.stageMode) s.exitStageMode();
    else s.enterStageMode();
  },
  setSnapPreview: (rect) => set({ snapPreview: rect }),
  setEdgeSnapEnabled: (on) => set({ edgeSnapEnabled: on }),
  toggleEdgeSnap: () => set((s) => ({ edgeSnapEnabled: !s.edgeSnapEnabled })),
  setPresenceState: (state) => set({ presenceState: state }),
  setAtmosphere: (prefs) => set({ atmosphere: prefs }),
  patchAtmosphere: (partial) =>
    set((s) => ({ atmosphere: { ...s.atmosphere, ...partial } })),
  setAlwaysOnTop: (on) => set({ alwaysOnTop: on }),
  toggleAlwaysOnTop: () => set((s) => ({ alwaysOnTop: !s.alwaysOnTop })),
  setSettlingPanelId: (id) => set({ settlingPanelId: id }),
}));

// CDP / Playwright smokes need the same module instance React uses (Vite can
// duplicate dynamic imports in page.evaluate).
if (typeof window !== "undefined") {
  (window as unknown as { __HANATRA_FLOW_STORE__: typeof useWorkspaceStore }).__HANATRA_FLOW_STORE__ =
    useWorkspaceStore;
}
