import { describe, it, expect } from "vitest";
import { computeWebviewSurface } from "./webview-surface";
import { defaultAtmospherePrefs } from "./workspace-atmosphere";
import type { PanelState } from "@/stores/workspace-store";

function panel(partial: Partial<PanelState> & Pick<PanelState, "id">): PanelState {
  return {
    type: "webview",
    title: "t",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    minimized: false,
    zIndex: 1,
    meta: {},
    ...partial,
  };
}

describe("computeWebviewSurface", () => {
  const base = {
    glanceMode: false,
    commandPaletteOpen: false,
    theaterMode: false,
    activePanelId: "a",
    atmosphere: defaultAtmospherePrefs(),
  };

  it("is live for a visible unobscured embed", () => {
    const p = panel({ id: "a" });
    expect(computeWebviewSurface({ panel: p, panels: [p], ...base })).toBe(true);
  });

  it("hides when palette or glance is open", () => {
    const p = panel({ id: "a" });
    expect(
      computeWebviewSurface({
        panel: p,
        panels: [p],
        ...base,
        commandPaletteOpen: true,
      })
    ).toBe(false);
    expect(
      computeWebviewSurface({
        panel: p,
        panels: [p],
        ...base,
        glanceMode: true,
      })
    ).toBe(false);
  });

  it("hides minimized panels", () => {
    const p = panel({ id: "a", minimized: true });
    expect(computeWebviewSurface({ panel: p, panels: [p], ...base })).toBe(false);
  });

  it("ducks an embed overlapped by a settling panel (drag-over-webview z-clip)", () => {
    const p = panel({ id: "a", x: 200, y: 200, width: 400, height: 300 });
    const mover = panel({ id: "b", x: 100, y: 100, width: 500, height: 400 });
    // Overlap -> duck.
    expect(
      computeWebviewSurface({
        panel: p,
        panels: [p, mover],
        ...base,
        settlingPanelId: "b",
      })
    ).toBe(false);
    // No overlap -> stays live.
    const far = panel({ id: "b", x: 1000, y: 800, width: 300, height: 200 });
    expect(
      computeWebviewSurface({
        panel: p,
        panels: [p, far],
        ...base,
        settlingPanelId: "b",
      })
    ).toBe(true);
    // A panel settling itself does not duck itself.
    expect(
      computeWebviewSurface({
        panel: p,
        panels: [p, mover],
        ...base,
        settlingPanelId: "a",
      })
    ).toBe(true);
  });

  it("ducks embeds under an open rail", () => {
    const under = panel({ id: "a", x: 10, y: 200, width: 300, height: 300 });
    expect(
      computeWebviewSurface({
        panel: under,
        panels: [under],
        ...base,
        leftRailOpen: true,
      })
    ).toBe(false);
    const clear = panel({ id: "a", x: 600, y: 200, width: 300, height: 300 });
    expect(
      computeWebviewSurface({
        panel: clear,
        panels: [clear],
        ...base,
        leftRailOpen: true,
      })
    ).toBe(true);
    // Right rail with viewport: embed near right edge ducks.
    expect(
      computeWebviewSurface({
        panel: panel({ id: "a", x: 1200, y: 200, width: 300, height: 300 }),
        panels: [panel({ id: "a", x: 1200, y: 200, width: 300, height: 300 })],
        ...base,
        rightRailOpen: true,
        viewport: { width: 1600, height: 900 },
      })
    ).toBe(false);
  });

  it("ducks embeds under the Stage letterbox bands", () => {
    const top = panel({ id: "a", x: 100, y: 10, width: 300, height: 300 });
    expect(
      computeWebviewSurface({
        panel: top,
        panels: [top],
        ...base,
        stageMode: true,
        viewport: { width: 1600, height: 900 },
      })
    ).toBe(false);
    const mid = panel({ id: "a", x: 100, y: 300, width: 300, height: 300 });
    expect(
      computeWebviewSurface({
        panel: mid,
        panels: [mid],
        ...base,
        stageMode: true,
        viewport: { width: 1600, height: 900 },
      })
    ).toBe(true);
  });
});
