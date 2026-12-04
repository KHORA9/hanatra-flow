/**
 * Ultrawide edge-snap math — pure helpers for FloatingPanel drag magnets.
 * Zones: left/right half + left/center/right third (no OS maximize).
 * The left boundary respects the spine rail (spineWidthFor) so snapped
 * panels never slide under the spine chrome.
 * @see docs/superpowers/specs/2026-07-22-hanatra-flow-edge-snap-design.md
 */

import { DOCK_STRIP_H, spineWidthFor } from "@/lib/panel-arrange";

export const WORKSPACE_EDGE_SNAP_KEY = "workspace-edge-snap";

/**
 * Enter magnet distance in CSS pixels (Chromium CSS px, not physical).
 * 48 ≈ mid of 44–56: ~1.7× the old 28px catch so ultrawide edges grab earlier
 * without eating the interior workspace.
 */
export const SNAP_THRESHOLD_PX = 48;

/**
 * Exit distance while a zone is sticky. 72 = enter × 1.5 — holds the preview
 * through small pointer jitter until the cursor clearly leaves the edge band.
 */
export const SNAP_EXIT_THRESHOLD_PX = 72;

/** Left/right/top match `clampPanelGeometry`; bottom keeps the dock strip free. */
export const SNAP_PAD_X = 16;
export const SNAP_PAD_TOP = 48;
export const SNAP_PAD_BOTTOM = DOCK_STRIP_H;
/**
 * The bottom magnet stays at the window edge, not at the dock strip: a band
 * that starts 120px up would catch ordinary drags on short viewports.
 */
export const SNAP_TRIGGER_BOTTOM = 16;

export type SnapZoneId =
  | "left-half"
  | "right-half"
  | "top-half"
  | "bottom-half"
  | "left-third"
  | "center-third"
  | "right-third"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export interface SnapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapViewport {
  vw: number;
  vh: number;
}

export interface SnapPointer {
  x: number;
  y: number;
}

export interface PickSnapOpts {
  /** Enter radius (default SNAP_THRESHOLD_PX). */
  threshold?: number;
  /** Exit radius while sticky (default SNAP_EXIT_THRESHOLD_PX). */
  exitThreshold?: number;
  /** Active zone from the previous pointer sample — enables hysteresis. */
  stickyZone?: SnapZoneId | null;
}

/** Canvas work area inside chrome pads, above the dock strip. */
export function snapWorkArea(viewport: SnapViewport): SnapRect {
  const x = SNAP_PAD_X + spineWidthFor(viewport.vw);
  const width = Math.max(0, viewport.vw - x - SNAP_PAD_X);
  const height = Math.max(0, viewport.vh - SNAP_PAD_TOP - SNAP_PAD_BOTTOM);
  return {
    x,
    y: SNAP_PAD_TOP,
    width,
    height,
  };
}

/** Target geometry for a zone inside the work area. */
export function snapZoneRect(id: SnapZoneId, work: SnapRect): SnapRect {
  const third = Math.floor(work.width / 3);
  const halfW = Math.floor(work.width / 2);
  const halfH = Math.floor(work.height / 2);
  switch (id) {
    case "left-half":
      return { x: work.x, y: work.y, width: halfW, height: work.height };
    case "right-half":
      return {
        x: work.x + halfW,
        y: work.y,
        width: work.width - halfW,
        height: work.height,
      };
    case "top-half":
      return { x: work.x, y: work.y, width: work.width, height: halfH };
    case "bottom-half":
      return {
        x: work.x,
        y: work.y + halfH,
        width: work.width,
        height: work.height - halfH,
      };
    case "left-third":
      return { x: work.x, y: work.y, width: third, height: work.height };
    case "center-third":
      return {
        x: work.x + third,
        y: work.y,
        width: third,
        height: work.height,
      };
    case "right-third":
      return {
        x: work.x + third * 2,
        y: work.y,
        width: work.width - third * 2,
        height: work.height,
      };
    case "top-left":
      return { x: work.x, y: work.y, width: halfW, height: halfH };
    case "top-right":
      return {
        x: work.x + halfW,
        y: work.y,
        width: work.width - halfW,
        height: halfH,
      };
    case "bottom-left":
      return {
        x: work.x,
        y: work.y + halfH,
        width: halfW,
        height: work.height - halfH,
      };
    case "bottom-right":
      return {
        x: work.x + halfW,
        y: work.y + halfH,
        width: work.width - halfW,
        height: work.height - halfH,
      };
  }
}

function normalizeOpts(opts?: number | PickSnapOpts): PickSnapOpts {
  if (typeof opts === "number") return { threshold: opts };
  return opts ?? {};
}

function thirdFromX(pointer: SnapPointer, work: SnapRect): SnapZoneId {
  const t = (pointer.x - work.x) / work.width;
  if (t < 1 / 3) return "left-third";
  if (t < 2 / 3) return "center-third";
  return "right-third";
}

function isThird(id: SnapZoneId): boolean {
  return (
    id === "left-third" || id === "center-third" || id === "right-third"
  );
}

/** Pointer position → quadrant zone (used when near a corner). */
function cornerFromXY(pointer: SnapPointer, work: SnapRect): SnapZoneId {
  const leftHalf = pointer.x <= work.x + work.width / 2;
  const topHalf = pointer.y <= work.y + work.height / 2;
  if (leftHalf) return topHalf ? "top-left" : "bottom-left";
  return topHalf ? "top-right" : "bottom-right";
}

/**
 * Pick a snap zone from pointer position in CSS viewport coords.
 * Top strip → thirds (X band); bottom strip → bottom-half; left/right edges →
 * halves (when not top); corners → quadrants. Highest-precedence wins (corners
 * beat edge bands). Pass `stickyZone` from the prior sample so the magnet
 * holds until exitThreshold.
 */
export function pickSnapZone(
  pointer: SnapPointer,
  viewport: SnapViewport,
  opts: number | PickSnapOpts = {}
): SnapZoneId | null {
  const {
    threshold = SNAP_THRESHOLD_PX,
    exitThreshold = SNAP_EXIT_THRESHOLD_PX,
    stickyZone = null,
  } = normalizeOpts(opts);

  const work = snapWorkArea(viewport);
  if (work.width <= 0 || work.height <= 0) return null;

  const near = (t: number) => ({
    top: pointer.y <= work.y + t,
    bottom: pointer.y >= viewport.vh - SNAP_TRIGGER_BOTTOM - t,
    left: pointer.x <= work.x + t,
    right: pointer.x >= work.x + work.width - t,
  });

  // Sticky hold: keep the active zone until the pointer clears exitThreshold.
  if (stickyZone) {
    const e = near(exitThreshold);
    if (isThird(stickyZone)) {
      if (e.top) return thirdFromX(pointer, work);
    } else if (
      stickyZone === "top-left" ||
      stickyZone === "top-right" ||
      stickyZone === "bottom-left" ||
      stickyZone === "bottom-right"
    ) {
      // Corner sticky: re-pick the corner while still within the exit band.
      if (e.top && (e.left || e.right)) return cornerFromXY(pointer, work);
      if (e.bottom && (e.left || e.right)) return cornerFromXY(pointer, work);
    } else if (stickyZone === "left-half") {
      if (e.top) return thirdFromX(pointer, work);
      if (e.left) return "left-half";
    } else if (stickyZone === "right-half") {
      if (e.top) return thirdFromX(pointer, work);
      if (e.right) return "right-half";
    } else if (stickyZone === "top-half") {
      if (e.top) return thirdFromX(pointer, work);
    } else if (stickyZone === "bottom-half") {
      if (e.bottom) return "bottom-half";
    }
  }

  const n = near(threshold);
  // Corners beat edge bands: only when both a horizontal and vertical edge
  // are within the enter threshold do we snap to a quadrant.
  const inCorner =
    (n.top || n.bottom) && (n.left || n.right);
  if (inCorner) return cornerFromXY(pointer, work);
  if (n.top) return thirdFromX(pointer, work);
  if (n.bottom) return "bottom-half";
  if (n.left) return "left-half";
  if (n.right) return "right-half";
  return null;
}

/** Preview/apply rect for current pointer, or null if no magnet. */
export function resolveSnapPreview(
  pointer: SnapPointer,
  viewport: SnapViewport,
  opts: number | PickSnapOpts = {}
): SnapRect | null {
  const id = pickSnapZone(pointer, viewport, opts);
  if (!id) return null;
  return snapZoneRect(id, snapWorkArea(viewport));
}

/**
 * Settings kv → enabled. Missing/corrupt → true (default on).
 * Accepts "1"/"0", "true"/"false" (case-insensitive).
 */
export function parseEdgeSnapEnabled(raw: string | null | undefined): boolean {
  if (raw == null || raw.trim() === "") return true;
  const v = raw.trim().toLowerCase();
  if (v === "0" || v === "false" || v === "off" || v === "no") return false;
  if (v === "1" || v === "true" || v === "on" || v === "yes") return true;
  return true;
}

export function serializeEdgeSnapEnabled(enabled: boolean): string {
  return enabled ? "1" : "0";
}
