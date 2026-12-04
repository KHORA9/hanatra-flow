/**
 * SOVEREIGN smart auto-arranger — every visible panel gets a slot that makes
 * sense for the current count (operator law: max 6, all legible/readable).
 * Pure geometry — the store action applies it (cascadePanels pattern).
 */

export interface ArrangeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A sub-field to arrange within (e.g. the canvas right of the pinned deck). */
export interface ArrangeField {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Hard ceiling on simultaneously visible panels (operator: 2026-08-24). */
export const MAX_VISIBLE_PANELS = 6;

/** Mirrors the CSS --spine-w clamp (App sets the var from this same formula).
 *  Grows visibly on wide fields: 86px floor → 155px at 3440 → 168px cap. */
export function spineWidthFor(vw: number): number {
  return Math.round(Math.min(168, Math.max(86, vw * 0.045)));
}

const GAP = 14;
const PAD_LEFT = 20;
const PAD_RIGHT = 20;
const PAD_TOP = 48;
/**
 * Free strip under arranged, snapped and tiled panels. The bottom dock lives
 * here (video controls, presence capsule, minimised pills).
 */
export const DOCK_STRIP_H = 72;
const PAD_BOTTOM = DOCK_STRIP_H;

function cols(
  x0: number,
  y0: number,
  w: number,
  h: number,
  n: number,
  xOff = 0
): ArrangeRect[] {
  const cw = Math.floor((w - GAP * (n - 1)) / n);
  return Array.from({ length: n }, (_, i) => ({
    x: x0 + xOff + i * (cw + GAP),
    y: y0,
    width: cw,
    height: h,
  }));
}

function rows(
  x0: number,
  y0: number,
  w: number,
  h: number,
  n: number,
  yOff = 0
): ArrangeRect[] {
  const rh = Math.floor((h - GAP * (n - 1)) / n);
  return Array.from({ length: n }, (_, i) => ({
    x: x0,
    y: y0 + yOff + i * (rh + GAP),
    width: w,
    height: rh,
  }));
}

/**
 * Slot layouts by visible-panel count (order = panels array order):
 *   1  full field
 *   2  side-by-side (stacks on a portrait-ish field)
 *   3  ultrawide: three columns · else one tall left + two stacked right
 *   4  2×2
 *   5  one tall left + 2×2 right
 *   6  3×2
 * `field` overrides the arrange region (default: the canvas right of the spine).
 */
export function smartArrangeRects(
  count: number,
  vw: number,
  vh: number,
  field?: ArrangeField
): ArrangeRect[] {
  const n = Math.max(0, Math.min(MAX_VISIBLE_PANELS, count));
  if (n === 0) return [];
  const x0 = field?.x ?? spineWidthFor(vw) + PAD_LEFT;
  const y0 = field?.y ?? PAD_TOP;
  const w = field?.width ?? vw - x0 - PAD_RIGHT;
  const h = field?.height ?? vh - y0 - PAD_BOTTOM;
  const aspect = w / h;

  if (n === 1) return [{ x: x0, y: y0, width: w, height: h }];

  if (n === 2) {
    return aspect >= 1.3
      ? cols(x0, y0, w, h, 2)
      : rows(x0, y0, w, h, 2);
  }

  if (n === 3) {
    if (aspect >= 2.0) return cols(x0, y0, w, h, 3);
    const leftW = Math.floor((w - GAP) * 0.52);
    const rightW = w - leftW - GAP;
    const rightH = Math.floor((h - GAP) / 2);
    return [
      { x: x0, y: y0, width: leftW, height: h },
      { x: x0 + leftW + GAP, y: y0, width: rightW, height: rightH },
      {
        x: x0 + leftW + GAP,
        y: y0 + rightH + GAP,
        width: rightW,
        height: h - rightH - GAP,
      },
    ];
  }

  if (n === 4) {
    const cw = Math.floor((w - GAP) / 2);
    const rh = Math.floor((h - GAP) / 2);
    return [
      { x: x0, y: y0, width: cw, height: rh },
      { x: x0, y: y0 + rh + GAP, width: cw, height: h - rh - GAP },
      { x: x0 + cw + GAP, y: y0, width: w - cw - GAP, height: rh },
      {
        x: x0 + cw + GAP,
        y: y0 + rh + GAP,
        width: w - cw - GAP,
        height: h - rh - GAP,
      },
    ];
  }

  if (n === 5) {
    const leftW = Math.floor((w - GAP) * 0.42);
    const rightW = w - leftW - GAP;
    const rx = x0 + leftW + GAP;
    const cw = Math.floor((rightW - GAP) / 2);
    const rh = Math.floor((h - GAP) / 2);
    return [
      { x: x0, y: y0, width: leftW, height: h },
      { x: rx, y: y0, width: cw, height: rh },
      { x: rx + cw + GAP, y: y0, width: rightW - cw - GAP, height: rh },
      { x: rx, y: y0 + rh + GAP, width: cw, height: h - rh - GAP },
      {
        x: rx + cw + GAP,
        y: y0 + rh + GAP,
        width: rightW - cw - GAP,
        height: h - rh - GAP,
      },
    ];
  }

  // n === 6 — 3×2
  const cw = Math.floor((w - GAP * 2) / 3);
  const rh = Math.floor((h - GAP) / 2);
  const out: ArrangeRect[] = [];
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 3; col++) {
      out.push({
        x: x0 + col * (cw + GAP),
        y: y0 + row * (rh + GAP),
        width: col === 2 ? w - (cw + GAP) * 2 : cw,
        height: row === 1 ? h - rh - GAP : rh,
      });
    }
  }
  return out;
}

/**
 * The Command Deck is a launcher hub, not a work panel — the auto-arranger
 * must never squeeze it into a small quadrant (its tool list becomes
 * unclickable). When the deck is visible alongside other panels, pin it at a
 * usable left slot (42% of the field, full height, 480–800px) and arrange the
 * other panels in the remaining field.
 */
export function smartArrangeRectsWithDeck(
  totalVisible: number,
  vw: number,
  vh: number
): { deck: ArrangeRect; others: ArrangeRect[] } {
  const field: ArrangeField = {
    x: spineWidthFor(vw) + PAD_LEFT,
    y: PAD_TOP,
    width: vw - (spineWidthFor(vw) + PAD_LEFT) - PAD_RIGHT,
    height: vh - PAD_TOP - PAD_BOTTOM,
  };
  const deckW = Math.min(
    Math.max(Math.floor(field.width * 0.42), 480),
    800
  );
  const deck: ArrangeRect = {
    x: field.x,
    y: field.y,
    width: deckW,
    height: field.height,
  };
  const othersField: ArrangeField = {
    x: field.x + deckW + GAP,
    y: field.y,
    width: field.width - deckW - GAP,
    height: field.height,
  };
  const others = smartArrangeRects(
    Math.max(0, totalVisible - 1),
    vw,
    vh,
    othersField
  );
  return { deck, others };
}
