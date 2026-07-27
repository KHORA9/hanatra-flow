import { describe, it, expect } from "vitest";
import {
  parsePresetsStore,
  serializePresetsStore,
  createLaunchPreset,
  upsertPreset,
  deletePreset,
  planPresetLaunch,
  MAX_PRESETS,
  emptyPresetsStore,
} from "./workspace-presets";

describe("workspace-presets", () => {
  it("parsePresetsStore returns empty for null/corrupt", () => {
    expect(parsePresetsStore(null)).toEqual(emptyPresetsStore());
    expect(parsePresetsStore("{")).toEqual(emptyPresetsStore());
    expect(parsePresetsStore("[]")).toEqual(emptyPresetsStore());
  });

  it("round-trips serialize/parse", () => {
    const preset = createLaunchPreset("Code pair", ["b-claude", "b-zai"])!;
    const store = { v: 1 as const, presets: [preset] };
    expect(parsePresetsStore(serializePresetsStore(store))).toEqual(store);
  });

  it("upsert enforces max presets", () => {
    let store = emptyPresetsStore();
    for (let i = 0; i < MAX_PRESETS; i++) {
      const p = createLaunchPreset(`P${i}`, ["b-claude"])!;
      p.id = `p-${i}`;
      const r = upsertPreset(store, p);
      expect(r.ok).toBe(true);
      if (r.ok) store = r.store;
    }
    const extra = createLaunchPreset("Overflow", ["b-claude"])!;
    expect(upsertPreset(store, extra)).toEqual({ ok: false, reason: "max-presets" });
  });

  it("deletePreset removes by id", () => {
    const p = createLaunchPreset("X", ["b-shell"])!;
    const store = { v: 1 as const, presets: [p] };
    expect(deletePreset(store, p.id).ok).toBe(true);
    expect(deletePreset(store, "missing").ok).toBe(false);
  });

  it("planPresetLaunch skips missing ids and resolves overrides", () => {
    const preset = createLaunchPreset("Mix", [
      "b-claude",
      "missing-id",
      "b-qwen",
      "c-1",
    ])!;
    const steps = planPresetLaunch(
      preset,
      [{ id: "c-1", name: "My Site", kind: "web", target: "https://example.com" }],
      { "b-claude": "claude.cmd" }
    );
    expect(steps).toEqual([
      { type: "terminal", meta: { cmd: "claude.cmd", title: "Claude Code" } },
      { type: "webview", meta: { url: "https://chat.qwen.ai", title: "Qwen Chat" } },
      { type: "webview", meta: { url: "https://example.com", title: "My Site" } },
    ]);
  });

  it("createLaunchPreset rejects empty name or ids", () => {
    expect(createLaunchPreset("", ["b-claude"])).toBeNull();
    expect(createLaunchPreset("X", [])).toBeNull();
  });
});
