import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  setSize: vi.fn(),
  setPosition: vi.fn(),
  maximize: vi.fn(),
  handlers: {} as Record<"resized" | "moved", () => void>,
  monitors: vi.fn(),
  innerSize: vi.fn(),
  outerSize: vi.fn(),
  outerPosition: vi.fn(),
  getSetting: vi.fn(),
  saveSetting: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setSize: mocks.setSize,
    setPosition: mocks.setPosition,
    maximize: mocks.maximize,
    onResized: async (fn: () => void) => ((mocks.handlers.resized = fn), () => {}),
    onMoved: async (fn: () => void) => ((mocks.handlers.moved = fn), () => {}),
    innerSize: mocks.innerSize,
    outerSize: mocks.outerSize,
    outerPosition: mocks.outerPosition,
  }),
  availableMonitors: mocks.monitors,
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
    mocks.maximize.mockClear();
    mocks.monitors.mockResolvedValue([
      {
        position: { x: 0, y: 0 },
        size: { width: 3440, height: 1440 },
        workArea: { position: { x: 0, y: 0 }, size: { width: 3440, height: 1392 } },
      },
    ]);
  });
  it("restores a size that fills the monitor as maximized", async () => {
    await applyWindowGeometry({ width: 3456, height: 1456, x: -8, y: -8 });
    expect(mocks.maximize).toHaveBeenCalledOnce();
    expect(mocks.setSize).not.toHaveBeenCalled();
  });
  it("restores an on-screen position", async () => {
    await applyWindowGeometry({ width: 1600, height: 1000, x: -8, y: 40 });
    expect(mocks.setPosition).toHaveBeenCalledWith(expect.objectContaining({ x: -8, y: 40 }));
    expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 1600, height: 1000 }));
  });
  it("maximizes on the monitor it was saved on", async () => {
    const mon = (x: number, width: number, height: number) => ({
      position: { x, y: 0 },
      size: { width, height },
      workArea: { position: { x, y: 0 }, size: { width, height } },
    });
    mocks.monitors.mockResolvedValue([mon(0, 3440, 1440), mon(3440, 1920, 1080)]);
    const order: string[] = [];
    mocks.setPosition.mockImplementationOnce(async (p: { x: number }) => void order.push(`move ${p.x}`));
    mocks.maximize.mockImplementationOnce(async () => void order.push("maximize"));
    await applyWindowGeometry({ width: 1936, height: 1096, x: 3432, y: -8 });
    expect(order).toEqual(["move 3432", "maximize"]);
  });
  it("drops a position that would hide the top bar", async () => {
    await applyWindowGeometry({ width: 1600, height: 1000, x: 100, y: -700 });
    expect(mocks.setPosition).not.toHaveBeenCalled();
    expect(mocks.setSize).toHaveBeenCalled();
  });
  it("shrinks a size saved on a bigger monitor that is gone", async () => {
    await applyWindowGeometry({ width: 5120, height: 2160, x: 6000, y: 0 });
    expect(mocks.setPosition).not.toHaveBeenCalled();
    expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 3440, height: 1392 }));
  });
  it("drops a position on a monitor that is gone", async () => {
    await applyWindowGeometry({ width: 1600, height: 1000, x: 5000, y: 40 });
    expect(mocks.setPosition).not.toHaveBeenCalled();
    expect(mocks.setSize).toHaveBeenCalled();
  });
  it("clamps degenerate saved sizes to the 900x600 floor", async () => {
    await applyWindowGeometry({ width: 72, height: 16, x: 0, y: 0 });
    expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 900, height: 600 }));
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
    mocks.innerSize.mockReset();
    mocks.outerSize.mockReset();
    mocks.outerPosition.mockReset();
    mocks.getSetting.mockResolvedValue({ value: null });
    mocks.innerSize.mockResolvedValue({ width: 1400, height: 900 });
    mocks.outerSize.mockResolvedValue({ width: 1416, height: 909 });
    mocks.outerPosition.mockResolvedValue({ x: 0, y: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips saves during the boot grace window", async () => {
    const unsub = persistWindowGeometry();
    await vi.advanceTimersByTimeAsync(0);
    mocks.handlers.resized();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.saveSetting).not.toHaveBeenCalled();
    unsub();
  });

  it("never persists a degenerate size (CDP 72x16) after grace", async () => {
    const unsub = persistWindowGeometry();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);
    mocks.innerSize.mockResolvedValue({ width: 72, height: 16 });
    mocks.handlers.resized();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.saveSetting).not.toHaveBeenCalled();
    unsub();
  });

  it("persists the position when the window is only moved", async () => {
    const unsub = persistWindowGeometry();
    await vi.advanceTimersByTimeAsync(2000);
    mocks.outerPosition.mockResolvedValue({ x: 321, y: 45 });
    mocks.handlers.moved();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.saveSetting).toHaveBeenCalledWith("window-geometry", expect.stringContaining('"x":321,"y":45'));
    unsub();
  });

  it("persists a sane size after the grace window", async () => {
    const unsub = persistWindowGeometry();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);
    mocks.handlers.resized();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.saveSetting).toHaveBeenCalledWith("window-geometry", expect.stringContaining('"width":1400'));
    unsub();
  });
});
