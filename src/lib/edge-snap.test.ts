import { describe, it, expect } from "vitest";
import {
  SNAP_EXIT_THRESHOLD_PX,
  SNAP_PAD_BOTTOM,
  SNAP_TRIGGER_BOTTOM,
  SNAP_PAD_TOP,
  SNAP_PAD_X,
  SNAP_THRESHOLD_PX,
  parseEdgeSnapEnabled,
  pickSnapZone,
  resolveSnapPreview,
  serializeEdgeSnapEnabled,
  snapWorkArea,
  snapZoneRect,
} from "./edge-snap";
import { DOCK_STRIP_H, spineWidthFor } from "./panel-arrange";

const UW = { vw: 3440, vh: 1440 };
/** Left boundary of the work area: pad + spine rail (snapped panels never slide under the spine). */
const LEFT = SNAP_PAD_X + spineWidthFor(UW.vw);

describe("edge-snap", () => {
  /** Enter catch is meaningfully larger than the original 28px magnet. */
  it("SNAP_THRESHOLD_PX is a bigger catch radius (~44–56)", () => {
    expect(SNAP_THRESHOLD_PX).toBeGreaterThanOrEqual(44);
    expect(SNAP_THRESHOLD_PX).toBeLessThanOrEqual(56);
    expect(SNAP_EXIT_THRESHOLD_PX).toBeGreaterThan(SNAP_THRESHOLD_PX);
  });

  it("snapWorkArea matches store pads (spine-aware left)", () => {
    const work = snapWorkArea(UW);
    expect(work).toEqual({
      x: LEFT,
      y: SNAP_PAD_TOP,
      width: 3440 - LEFT - SNAP_PAD_X,
      height: 1440 - SNAP_PAD_TOP - SNAP_PAD_BOTTOM,
    });
  });

  it("snapZoneRect halves and thirds cover work width", () => {
    const work = snapWorkArea(UW);
    const lh = snapZoneRect("left-half", work);
    const rh = snapZoneRect("right-half", work);
    expect(lh.width + rh.width).toBe(work.width);
    expect(lh.x).toBe(work.x);
    expect(rh.x + rh.width).toBe(work.x + work.width);

    const lt = snapZoneRect("left-third", work);
    const ct = snapZoneRect("center-third", work);
    const rt = snapZoneRect("right-third", work);
    expect(lt.width + ct.width + rt.width).toBe(work.width);
    expect(lt.x).toBe(work.x);
    expect(rt.x + rt.width).toBe(work.x + work.width);
    expect(lt.height).toBe(work.height);
  });

  it("pickSnapZone: top strip → thirds by X band", () => {
    const y = SNAP_PAD_TOP + 4;
    const work = snapWorkArea(UW);
    // Just inside the top strip but clear of the corner thresholds.
    const notCornerX = SNAP_THRESHOLD_PX + 10;
    expect(pickSnapZone({ x: work.x + notCornerX, y }, UW)).toBe("left-third");
    expect(pickSnapZone({ x: work.x + work.width / 2, y }, UW)).toBe(
      "center-third"
    );
    expect(
      pickSnapZone({ x: work.x + work.width - notCornerX, y }, UW)
    ).toBe("right-third");
  });

  it("pickSnapZone: left/right edges → halves when not top", () => {
    const y = SNAP_PAD_TOP + SNAP_THRESHOLD_PX + 40;
    expect(pickSnapZone({ x: LEFT + 4, y }, UW)).toBe("left-half");
    expect(pickSnapZone({ x: UW.vw - SNAP_PAD_X - 4, y }, UW)).toBe(
      "right-half"
    );
  });

  it("pickSnapZone: corner beats edge bands (quadrant wins)", () => {
    expect(
      pickSnapZone({ x: LEFT + 2, y: SNAP_PAD_TOP + 2 }, UW)
    ).toBe("top-left");
    expect(
      pickSnapZone({ x: UW.vw - SNAP_PAD_X - 2, y: SNAP_PAD_TOP + 2 }, UW)
    ).toBe("top-right");
    expect(
      pickSnapZone({ x: LEFT + 2, y: UW.vh - SNAP_TRIGGER_BOTTOM - 2 }, UW)
    ).toBe("bottom-left");
    expect(
      pickSnapZone({ x: UW.vw - SNAP_PAD_X - 2, y: UW.vh - SNAP_TRIGGER_BOTTOM - 2 }, UW)
    ).toBe("bottom-right");
  });

  it("pickSnapZone: bottom strip → bottom-half", () => {
    const y = UW.vh - SNAP_TRIGGER_BOTTOM - 4;
    expect(pickSnapZone({ x: UW.vw / 2, y }, UW)).toBe("bottom-half");
  });

  it("bottom magnet stays at the window edge, above it snaps nothing", () => {
    const y = UW.vh - SNAP_PAD_BOTTOM - SNAP_THRESHOLD_PX + 4;
    expect(pickSnapZone({ x: UW.vw / 2, y }, UW)).toBeNull();
  });

  it("snapped panels leave the dock strip free", () => {
    const work = snapWorkArea(UW);
    for (const id of ["left-half", "bottom-half", "center-third", "bottom-right"] as const) {
      const r = snapZoneRect(id, work);
      expect(r.y + r.height).toBeLessThanOrEqual(UW.vh - DOCK_STRIP_H);
    }
  });

  it("snapZoneRect: top/bottom halves and quadrants tile the work area", () => {
    const work = snapWorkArea(UW);
    const th = snapZoneRect("top-half", work);
    const bh = snapZoneRect("bottom-half", work);
    expect(th.x).toBe(work.x);
    expect(th.y).toBe(work.y);
    expect(th.width).toBe(work.width);
    expect(th.height + bh.height).toBe(work.height);

    const tl = snapZoneRect("top-left", work);
    const tr = snapZoneRect("top-right", work);
    const bl = snapZoneRect("bottom-left", work);
    const br = snapZoneRect("bottom-right", work);
    expect(tl.width + tr.width).toBe(work.width);
    expect(bl.width + br.width).toBe(work.width);
    expect(tl.height + bl.height).toBe(work.height);
    expect(tr.height + br.height).toBe(work.height);
    expect(tl.x).toBe(work.x);
    expect(tl.y).toBe(work.y);
    expect(br.x + br.width).toBe(work.x + work.width);
    expect(br.y + br.height).toBe(work.y + work.height);
  });

  it("pickSnapZone: interior → null", () => {
    expect(pickSnapZone({ x: 1200, y: 700 }, UW)).toBeNull();
  });

  it("resolveSnapPreview returns zone rect or null", () => {
    expect(resolveSnapPreview({ x: 1200, y: 700 }, UW)).toBeNull();
    const preview = resolveSnapPreview(
      { x: LEFT + 4, y: SNAP_PAD_TOP + SNAP_THRESHOLD_PX + 40 },
      UW
    );
    expect(preview).toEqual(snapZoneRect("left-half", snapWorkArea(UW)));
  });

  it("pickSnapZone: past enter threshold → null without sticky", () => {
    const y = SNAP_PAD_TOP + SNAP_EXIT_THRESHOLD_PX + 80;
    const pastEnter = LEFT + SNAP_THRESHOLD_PX + 8;
    expect(pickSnapZone({ x: pastEnter, y }, UW)).toBeNull();
  });

  it("pickSnapZone hysteresis: sticky half holds until exit threshold", () => {
    const y = SNAP_PAD_TOP + SNAP_EXIT_THRESHOLD_PX + 80;
    const engage = { x: LEFT + 4, y };
    expect(pickSnapZone(engage, UW)).toBe("left-half");

    const between = {
      x: LEFT + SNAP_THRESHOLD_PX + 8,
      y,
    };
    expect(pickSnapZone(between, UW)).toBeNull();
    expect(
      pickSnapZone(between, UW, { stickyZone: "left-half" })
    ).toBe("left-half");

    const pastExit = {
      x: LEFT + SNAP_EXIT_THRESHOLD_PX + 8,
      y,
    };
    expect(
      pickSnapZone(pastExit, UW, { stickyZone: "left-half" })
    ).toBeNull();
  });

  it("pickSnapZone hysteresis: sticky top third holds past enter Y", () => {
    const work = snapWorkArea(UW);
    // Interior of left-third band — not near the side-edge half magnet.
    const x = work.x + SNAP_EXIT_THRESHOLD_PX + 80;
    expect(pickSnapZone({ x, y: SNAP_PAD_TOP + 4 }, UW)).toBe("left-third");

    const betweenY = SNAP_PAD_TOP + SNAP_THRESHOLD_PX + 8;
    expect(pickSnapZone({ x, y: betweenY }, UW)).toBeNull();
    expect(
      pickSnapZone({ x, y: betweenY }, UW, { stickyZone: "left-third" })
    ).toBe("left-third");

    const pastExitY = SNAP_PAD_TOP + SNAP_EXIT_THRESHOLD_PX + 8;
    expect(
      pickSnapZone({ x, y: pastExitY }, UW, { stickyZone: "left-third" })
    ).toBeNull();
  });

  it("resolveSnapPreview respects stickyZone opts", () => {
    const y = SNAP_PAD_TOP + SNAP_EXIT_THRESHOLD_PX + 80;
    const between = { x: LEFT + SNAP_THRESHOLD_PX + 8, y };
    expect(resolveSnapPreview(between, UW)).toBeNull();
    expect(
      resolveSnapPreview(between, UW, { stickyZone: "left-half" })
    ).toEqual(snapZoneRect("left-half", snapWorkArea(UW)));
  });

  it("parseEdgeSnapEnabled defaults on; persists 0/1", () => {
    expect(parseEdgeSnapEnabled(null)).toBe(true);
    expect(parseEdgeSnapEnabled("")).toBe(true);
    expect(parseEdgeSnapEnabled("0")).toBe(false);
    expect(parseEdgeSnapEnabled("false")).toBe(false);
    expect(parseEdgeSnapEnabled("1")).toBe(true);
    expect(serializeEdgeSnapEnabled(false)).toBe("0");
    expect(serializeEdgeSnapEnabled(true)).toBe("1");
  });
});

