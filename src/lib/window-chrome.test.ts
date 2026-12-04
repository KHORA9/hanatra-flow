import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  setSize: vi.fn(),
  setPosition: vi.fn(),
  outerSize: vi.fn(),
  outerPosition: vi.fn(),
  getSetting: vi.fn(),
  saveSetting: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setSize: mocks.setSize,
    setPosition: mocks.setPosition,
    outerSize: mocks.outerSize,
    outerPosition: mocks.outerPosition,
  }),
  PhysicalSize: class {
    constructor(public width: number, public height: number) {}
  },
  PhysicalPosition: class {
    constructor(public x: number, public y: number) {}
  },
}));

vi.mock("@/lib/api", () => ({
  api: { getSetting: mocks.getSetting, saveSetting: mocks.saveSetting },
}));

import {
  parseWindowGeometry,
  serializeWindowGeometry,
  applyWindowGeometry,
  persistWindowGeometry,
} from "@/lib/window-chrome";

describe("parseWindowGeometry", () => {
  it("parses a valid geometry", () => {
    expect(parseWindowGeometry('{"width":1400,"height":900,"x":10,"y":20}')).toEqual({
      width: 1400, height: 900, x: 10, y: 20,
    });
  });
  it("returns null for null/empty input", () => {
    expect(parseWindowGeometry(null)).toBeNull();
    expect(parseWindowGeometry("")).toBeNull();
  });
  it("returns null for missing or non-numeric width", () => {
    expect(parseWindowGeometry('{"height":900}')).toBeNull();
    expect(parseWindowGeometry('{"width":"wide","height":900}')).toBeNull();
    expect(parseWindowGeometry("not json")).toBeNull();
  });
  it("tolerates null x/y", () => {
    expect(parseWindowGeometry('{"width":1400,"height":900}')).toEqual({
      width: 1400, height: 900, x: null, y: null,
    });
  });
});

describe("serializeWindowGeometry", () => {
  it("round-trips", () => {
    const g = { width: 1400, height: 900, x: 10, y: 20 };
    expect(parseWindowGeometry(serializeWindowGeometry(g))).toEqual(g);
  });
});

describe("applyWindowGeometry", () => {
  beforeEach(() => {
    mocks.setSize.mockClear();
    mocks.setPosition.mockClear();
  });
  it("clamps degenerate saved sizes to the 900x600 floor", async () => {
    await applyWindowGeometry({ width: 72, height: 16, x: 0, y: 0 });
    expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 900, height: 600 }));
  });
  it("applies sane sizes as-is", async () => {
    await applyWindowGeometry({ width: 3440, height: 1440, x: 0, y: 0 });
    expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 3440, height: 1440 }));
  });
  it("skips position when x/y are null", async () => {
    await applyWindowGeometry({ width: 1400, height: 900, x: null, y: null });
    expect(mocks.setPosition).not.toHaveBeenCalled();
  });
});

describe("persistWindowGeometry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.getSetting.mockReset();
    mocks.saveSetting.mockReset();
    mocks.outerSize.mockReset();
    mocks.outerPosition.mockReset();
    mocks.getSetting.mockResolvedValue({ value: null });
    mocks.outerSize.mockResolvedValue({ width: 1400, height: 900 });
    mocks.outerPosition.mockResolvedValue({ x: 0, y: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips saves during the boot grace window", async () => {
    const unsub = persistWindowGeometry();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.saveSetting).not.toHaveBeenCalled();
    unsub();
  });

  it("never persists a degenerate size (CDP 72x16) after grace", async () => {
    const unsub = persistWindowGeometry();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);
    mocks.outerSize.mockResolvedValue({ width: 72, height: 16 });
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.saveSetting).not.toHaveBeenCalled();
    unsub();
  });

  it("persists a sane size after the grace window", async () => {
    const unsub = persistWindowGeometry();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.saveSetting).toHaveBeenCalledWith("window-geometry", expect.stringContaining('"width":1400'));
    unsub();
  });
});
