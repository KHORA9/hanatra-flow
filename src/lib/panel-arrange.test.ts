import { describe, expect, it } from "vitest";
import {
  MAX_VISIBLE_PANELS,
  smartArrangeRects,
  smartArrangeRectsWithDeck,
  spineWidthFor,
  type ArrangeRect,
} from "./panel-arrange";

const UW = { vw: 3440, vh: 1440 };
const HD = { vw: 1400, vh: 900 };

function overlap(a: ArrangeRect, b: ArrangeRect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, w) * Math.max(0, h);
}

function expectTiled(rects: ArrangeRect[], vw: number, vh: number) {
  expect(rects.length).toBeGreaterThan(0);
  for (const r of rects) {
    expect(r.x).toBeGreaterThanOrEqual(spineWidthFor(vw));
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(vw);
    expect(r.y + r.height).toBeLessThanOrEqual(vh);
    expect(r.width).toBeGreaterThan(100);
    expect(r.height).toBeGreaterThan(100);
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      expect(overlap(rects[i], rects[j])).toBe(0);
    }
  }
}

describe("spineWidthFor", () => {
  it("clamps to the 86px floor on small fields", () => {
    expect(spineWidthFor(1400)).toBe(86);
    expect(spineWidthFor(1920)).toBe(86);
  });

  it("grows visibly on ultrawide and caps at 168", () => {
    expect(spineWidthFor(3440)).toBe(155);
    expect(spineWidthFor(5120)).toBe(168);
  });
});

describe("smartArrangeRects", () => {
  it("returns no rects for zero panels", () => {
    expect(smartArrangeRects(0, HD.vw, HD.vh)).toEqual([]);
  });

  it("caps at the 6-panel ceiling", () => {
    expect(smartArrangeRects(11, HD.vw, HD.vh)).toHaveLength(6);
  });

  it.each([1, 2, 3, 4, 5, 6] as const)(
    "tiles %i panels without overlap inside the field (ultrawide)",
    (n) => {
      expectTiled(smartArrangeRects(n, UW.vw, UW.vh), UW.vw, UW.vh);
    }
  );

  it.each([2, 3, 4, 5, 6] as const)(
    "tiles %i panels without overlap inside the field (16:9)",
    (n) => {
      expectTiled(smartArrangeRects(n, HD.vw, HD.vh), HD.vw, HD.vh);
    }
  );

  it("goes three-across on ultrawide with 3 panels", () => {
    const rects = smartArrangeRects(3, UW.vw, UW.vh);
    const ys = new Set(rects.map((r) => r.y));
    expect(ys.size).toBe(1);
  });

  it("keeps 6 panels in a 3×2 grid", () => {
    const rects = smartArrangeRects(6, HD.vw, HD.vh);
    const ys = new Set(rects.map((r) => r.y));
    expect(ys.size).toBe(2);
    expect(rects.filter((r) => r.y === Math.min(...ys))).toHaveLength(3);
  });

  it("respects the ceiling constant", () => {
    expect(MAX_VISIBLE_PANELS).toBe(6);
  });
});

describe("smartArrangeRectsWithDeck", () => {
  it("pins the deck at a usable left slot (480-800px, full height)", () => {
    const { deck, others } = smartArrangeRectsWithDeck(3, UW.vw, UW.vh);
    expect(deck.width).toBeGreaterThanOrEqual(480);
    expect(deck.width).toBeLessThanOrEqual(800);
    expect(deck.height).toBeGreaterThan(0);
    expect(others).toHaveLength(2);
  });

  it("arranges the other panels right of the deck, no overlap", () => {
    const { deck, others } = smartArrangeRectsWithDeck(4, UW.vw, UW.vh);
    for (const o of others) {
      expect(o.x).toBeGreaterThanOrEqual(deck.x + deck.width);
      expect(overlap(deck, o)).toBe(0);
    }
    for (let i = 0; i < others.length; i++) {
      for (let j = i + 1; j < others.length; j++) {
        expect(overlap(others[i], others[j])).toBe(0);
      }
    }
  });

  it("keeps the deck usable on a 16:9 field", () => {
    const { deck, others } = smartArrangeRectsWithDeck(2, HD.vw, HD.vh);
    expect(deck.width).toBeGreaterThanOrEqual(480);
    expect(others[0].x).toBeGreaterThanOrEqual(deck.x + deck.width);
  });
});
