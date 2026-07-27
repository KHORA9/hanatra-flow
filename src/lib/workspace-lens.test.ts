import { describe, it, expect } from "vitest";
import {
  parseWorkspaceLens,
  toolMatchesLens,
  paletteCommandMatchesLens,
  planSoftStart,
  shouldRunSoftStartEnter,
  isEditableKeyTarget,
} from "./workspace-lens";

describe("workspace-lens", () => {
  it("parseWorkspaceLens defaults corrupt to all", () => {
    expect(parseWorkspaceLens(null)).toEqual({ activeId: "all" });
    expect(parseWorkspaceLens("{")).toEqual({ activeId: "all" });
    expect(parseWorkspaceLens(JSON.stringify({ activeId: "code" }))).toEqual({
      activeId: "code",
    });
  });

  it("toolMatchesLens filters by kind", () => {
    expect(toolMatchesLens("cli", "code")).toBe(true);
    expect(toolMatchesLens("web", "code")).toBe(false);
    expect(toolMatchesLens("research", "research")).toBe(true);
    expect(toolMatchesLens("web", "chat")).toBe(true);
    expect(toolMatchesLens("cli", "all")).toBe(true);
  });

  it("paletteCommandMatchesLens keeps deck/settings/layout under every lens", () => {
    expect(paletteCommandMatchesLens("launcher", "code")).toBe(true);
    expect(paletteCommandMatchesLens("settings", "research")).toBe(true);
    expect(paletteCommandMatchesLens("cascade", "chat")).toBe(true);
    expect(paletteCommandMatchesLens("theater", "code")).toBe(true);
    expect(paletteCommandMatchesLens("stage-mode", "code")).toBe(true);
    expect(paletteCommandMatchesLens("edge-snap", "code")).toBe(true);
    expect(paletteCommandMatchesLens("always-on-top", "code")).toBe(true);
    expect(paletteCommandMatchesLens("window-minimize", "research")).toBe(true);
    expect(paletteCommandMatchesLens("atmosphere-pick", "chat")).toBe(true);
    expect(paletteCommandMatchesLens("atmosphere-veil", "code")).toBe(true);
    expect(paletteCommandMatchesLens("scene-save", "code")).toBe(true);
    expect(paletteCommandMatchesLens("scene-recall-abc", "research")).toBe(true);
    expect(paletteCommandMatchesLens("preset-save", "code")).toBe(true);
    expect(paletteCommandMatchesLens("preset-run-p1", "research")).toBe(true);
    expect(paletteCommandMatchesLens("ritual-save", "code")).toBe(true);
    expect(paletteCommandMatchesLens("ritual-run-r1", "research")).toBe(true);
    expect(paletteCommandMatchesLens("custom-c-1", "code")).toBe(true);
    expect(paletteCommandMatchesLens("close-minimized-chrome", "code")).toBe(true);
    expect(paletteCommandMatchesLens("close-all-panels", "research")).toBe(true);
    expect(paletteCommandMatchesLens("cli-claude", "code")).toBe(true);
    expect(paletteCommandMatchesLens("cli-claude", "research")).toBe(false);
    expect(paletteCommandMatchesLens("web-zai", "chat")).toBe(true);
    expect(paletteCommandMatchesLens("research", "research")).toBe(true);
  });

  it("planSoftStart focuses Deck and is idempotent for pack panels", () => {
    expect(planSoftStart("all", [])).toEqual({ focusLauncher: false, steps: [] });
    const empty = planSoftStart("code", [], { claudeCmd: "claude.cmd" });
    expect(empty).toEqual({
      focusLauncher: true,
      steps: [{ type: "terminal", meta: { cmd: "claude.cmd", title: "Claude Code" } }],
    });
    const has = planSoftStart(
      "code",
      [
        { type: "launcher" },
        { type: "terminal", meta: { cmd: "claude.cmd", title: "Claude Code" } },
      ],
      { claudeCmd: "claude.cmd" }
    );
    // Pack already present — still focus/restore Deck (inactive Deck ceiling).
    expect(has).toEqual({ focusLauncher: true, steps: [] });
  });

  it("shouldRunSoftStartEnter allows inactive Deck but protects PTY/typing", () => {
    expect(
      shouldRunSoftStartEnter({
        lens: "code",
        isEditableTarget: false,
        activePanelType: "settings",
      })
    ).toBe(true);
    expect(
      shouldRunSoftStartEnter({
        lens: "code",
        isEditableTarget: false,
        activePanelType: "launcher",
      })
    ).toBe(true);
    expect(
      shouldRunSoftStartEnter({
        lens: "code",
        isEditableTarget: false,
        activePanelType: null,
      })
    ).toBe(true);
    expect(
      shouldRunSoftStartEnter({
        lens: "all",
        isEditableTarget: false,
        activePanelType: "launcher",
      })
    ).toBe(false);
    expect(
      shouldRunSoftStartEnter({
        lens: "code",
        isEditableTarget: true,
        activePanelType: "launcher",
      })
    ).toBe(false);
    expect(
      shouldRunSoftStartEnter({
        lens: "code",
        isEditableTarget: false,
        activePanelType: "terminal",
      })
    ).toBe(false);
  });

  it("isEditableKeyTarget detects inputs", () => {
    const input = document.createElement("input");
    const div = document.createElement("div");
    expect(isEditableKeyTarget(input)).toBe(true);
    expect(isEditableKeyTarget(div)).toBe(false);
    expect(isEditableKeyTarget(null)).toBe(false);
  });
});
