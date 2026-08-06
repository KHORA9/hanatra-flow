import {
  cinemaVeilDucksEmbed,
  type AtmospherePrefs,
} from "@/lib/workspace-atmosphere";
import {
  isPanelObscuredByHigher,
  isTheaterDuckingEmbed,
  type PanelState,
} from "@/stores/workspace-store";

/** Width of the open left/right rail overlays (px) — matches LeftRail/RightRail. */
export const RAIL_WIDTH_PX = 280;
/** Height of the top frameless chrome strip (pin/min/close) — OverlayControls. */
export const CHROME_STRIP_HEIGHT_PX = 32;

/**
 * Whether a native child HWND should be visible for this panel.
 *
 * P1-4/audit: native child HWNDs always composite ABOVE the main WebView2's
 * CSS, so any CSS overlay that covers the panel must duck the embed. Besides
 * the existing ducking (minimized/obscured/glance/palette/theater/cinema),
 * we now duck when:
 *  - an open rail (280px) overlaps this panel's rect, and
 *  - Stage Mode's letterbox bands overlap the panel (letterbox is z-70 over
 *    the canvas), and
 *  - ANY panel is settling/snapping and its (spring-animated) rect overlaps
 *    this panel's rect — during a drag/snap the moving shell's geometry is
 *    local (liveGeo), so the store alone would let the dragged panel paint
 *    UNDER a live embed. Ducking embeds overlapped by the moving panel kills
 *    the z-clipping artifact.
 */
export function computeWebviewSurface(args: {
  panel: PanelState;
  panels: PanelState[];
  glanceMode: boolean;
  commandPaletteOpen: boolean;
  theaterMode: boolean;
  activePanelId: string | null;
  atmosphere: AtmospherePrefs;
  leftRailOpen?: boolean;
  rightRailOpen?: boolean;
  stageMode?: boolean;
  settlingPanelId?: string | null;
  viewport?: { width: number; height: number };
}): boolean {
  const {
    panel: p,
    panels: all,
    glanceMode: g,
    commandPaletteOpen: pal,
    theaterMode: th,
    activePanelId: act,
    atmosphere: atm,
    leftRailOpen = false,
    rightRailOpen = false,
    stageMode = false,
    settlingPanelId = null,
    viewport,
  } = args;
  if (p.minimized) return false;
  if (isPanelObscuredByHigher(p, all)) return false;
  if (g || pal) return false;
  if (isTheaterDuckingEmbed(th, p.id, act)) return false;
  if (cinemaVeilDucksEmbed(atm, act === p.id)) return false;

  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y;

  // Open rails cover the left/right 280px — an embed under them would paint
  // over the rail glass.
  if (leftRailOpen && p.x < RAIL_WIDTH_PX) return false;
  if (rightRailOpen && viewport && p.x + p.width > viewport.width - RAIL_WIDTH_PX) return false;

  // The top frameless chrome strip (pin/min/close, z-60) — a full-height embed
  // would paint its site over the buttons. Duck when the panel touches it.
  if (viewport && p.y < CHROME_STRIP_HEIGHT_PX) return false;

  // Stage Mode letterbox: top/bottom bands at z-70 over the canvas.
  if (stageMode && viewport) {
    const bandH = Math.round(viewport.height * 0.08);
    if (p.y < bandH || p.y + p.height > viewport.height - bandH) return false;
  }

  // A settling/snapping panel's shell may be over this embed (its live rect is
  // spring-animated; the store geometry lags). Duck to avoid the native HWND
  // painting over the moving panel.
  if (settlingPanelId && settlingPanelId !== p.id) {
    const mover = all.find((x) => x.id === settlingPanelId);
    if (mover && overlaps(mover, p)) return false;
  }

  return true;
}
