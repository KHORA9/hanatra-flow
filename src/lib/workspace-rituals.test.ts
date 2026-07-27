import { describe, it, expect } from "vitest";
import {
  WORKSPACE_RITUALS_KEY,
  MAX_RITUALS,
  emptyRitualsStore,
  parseRitualsStore,
  serializeRitualsStore,
  createRitualPack,
  upsertRitual,
  deleteRitual,
  panelMatchesPresetStep,
  planRitualRun,
} from "./workspace-rituals";
import { createLaunchPreset } from "./workspace-presets";
import type { NamedScene } from "./workspace-scenes";
import type { LayoutSnapshot } from "@/stores/workspace-store";

const emptyLayout = (): LayoutSnapshot => ({
  v: 1,
  leftRailOpen: true,
  rightRailOpen: true,
  activeIndex: 0,
  panels: [],
});

const sampleScene = (id: string, name: string): NamedScene => ({
  id,
  name,
  updatedAt: "2026-07-23T00:00:00.000Z",
  layout: emptyLayout(),
});

describe("workspace-rituals", () => {
  it("exports kv key and max 12", () => {
    expect(WORKSPACE_RITUALS_KEY).toBe("workspace-rituals");
    expect(MAX_RITUALS).toBe(12);
  });

  it("parseRitualsStore returns empty for null/corrupt", () => {
    expect(parseRitualsStore(null)).toEqual(emptyRitualsStore());
    expect(parseRitualsStore("{")).toEqual(emptyRitualsStore());
    expect(parseRitualsStore("[]")).toEqual(emptyRitualsStore());
  });

  it("round-trips serialize/parse", () => {
    const ritual = createRitualPack("Morning", "scene-1", "p-1")!;
    const store = { v: 1 as const, rituals: [ritual] };
    expect(parseRitualsStore(serializeRitualsStore(store))).toEqual(store);
  });

  it("createRitualPack rejects empty name or missing ids", () => {
    expect(createRitualPack("", "s", "p")).toBeNull();
    expect(createRitualPack("X", "", "p")).toBeNull();
    expect(createRitualPack("X", "s", "")).toBeNull();
  });

  it("upsert enforces max rituals", () => {
    let store = emptyRitualsStore();
    for (let i = 0; i < MAX_RITUALS; i++) {
      const r = createRitualPack(`R${i}`, `s-${i}`, `p-${i}`)!;
      r.id = `r-${i}`;
      const result = upsertRitual(store, r);
      expect(result.ok).toBe(true);
      if (result.ok) store = result.store;
    }
    const extra = createRitualPack("Overflow", "s-x", "p-x")!;
    expect(upsertRitual(store, extra)).toEqual({
      ok: false,
      reason: "max-rituals",
    });
  });

  it("deleteRitual removes by id", () => {
    const r = createRitualPack("X", "s", "p")!;
    const store = { v: 1 as const, rituals: [r] };
    expect(deleteRitual(store, r.id).ok).toBe(true);
    expect(deleteRitual(store, "missing").ok).toBe(false);
  });

  it("panelMatchesPresetStep matches cmd and url", () => {
    const panels = [
      { type: "terminal", meta: { cmd: "claude.cmd", title: "Claude Code" } },
      { type: "webview", meta: { url: "https://chat.qwen.ai", title: "Qwen" } },
    ];
    expect(
      panelMatchesPresetStep(panels, {
        type: "terminal",
        meta: { cmd: "claude.cmd", title: "Claude Code" },
      })
    ).toBe(true);
    expect(
      panelMatchesPresetStep(panels, {
        type: "webview",
        meta: { url: "https://chat.qwen.ai", title: "Qwen" },
      })
    ).toBe(true);
    expect(
      panelMatchesPresetStep(panels, {
        type: "terminal",
        meta: { cmd: "opencode", title: "OpenCode" },
      })
    ).toBe(false);
  });

  it("planRitualRun fails on missing scene or preset", () => {
    const ritual = createRitualPack("Broken", "scene-missing", "p-1")!;
    const preset = createLaunchPreset("Code", ["b-claude"])!;
    preset.id = "p-1";
    expect(
      planRitualRun(
        ritual,
        { v: 1, scenes: [] },
        { v: 1, presets: [preset] },
        [],
        [],
        {}
      )
    ).toEqual({ ok: false, reason: "missing-scene" });

    const scene = sampleScene("scene-1", "Dev");
    ritual.sceneId = "scene-1";
    ritual.presetId = "p-missing";
    expect(
      planRitualRun(
        ritual,
        { v: 1, scenes: [scene] },
        { v: 1, presets: [preset] },
        [],
        [],
        {}
      )
    ).toEqual({ ok: false, reason: "missing-preset" });
  });

  it("planRitualRun returns only missing steps after catalog resolve", () => {
    const scene = sampleScene("scene-1", "Dev");
    const preset = createLaunchPreset("Mix", ["b-claude", "missing-id", "b-qwen"])!;
    preset.id = "p-1";
    const ritual = createRitualPack("Morning", "scene-1", "p-1")!;
    const panels = [
      { type: "terminal", meta: { cmd: "claude.cmd", title: "Claude Code" } },
    ];
    const result = planRitualRun(
      ritual,
      { v: 1, scenes: [scene] },
      { v: 1, presets: [preset] },
      panels,
      [],
      { "b-claude": "claude.cmd" }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scene.id).toBe("scene-1");
    expect(result.preset.id).toBe("p-1");
    // b-claude present (cmd match) → skipped; missing-id skipped by planPresetLaunch;
    // b-qwen missing → one webview step
    expect(result.steps).toEqual([
      {
        type: "webview",
        meta: { url: "https://chat.qwen.ai", title: "Qwen Chat" },
      },
    ]);
  });
});
