import { describe, it, expect } from "vitest";
import type { LayoutSnapshot } from "@/stores/workspace-store";
import {
  MAX_SCENES,
  WORKSPACE_SCENES_KEY,
  applySceneLayout,
  confirmSceneRecall,
  createNamedScene,
  deleteScene,
  emptyScenesStore,
  essentialPanelMeta,
  layoutForScene,
  parseScenesStore,
  renameScene,
  sceneRecallConfirmMessage,
  serializeScenesStore,
  upsertScene,
} from "./workspace-scenes";

const sampleLayout = (): LayoutSnapshot => ({
  v: 1,
  leftRailOpen: true,
  rightRailOpen: false,
  activeIndex: 0,
  panels: [
    {
      type: "terminal",
      title: "Claude Code",
      x: 40,
      y: 60,
      width: 700,
      height: 420,
      minimized: false,
      zIndex: 10,
      meta: {
        cmd: "claude",
        title: "Claude Code",
        noise: "drop-me",
      } as Record<string, string>,
    },
    {
      type: "chat",
      title: "Chat · deepseek-chat",
      x: 800,
      y: 60,
      width: 480,
      height: 560,
      minimized: false,
      zIndex: 11,
      meta: {
        model: "deepseek-chat",
        conversationId: "conv-1",
      },
    },
    {
      type: "webview",
      title: "chat.z.ai",
      x: 100,
      y: 200,
      width: 900,
      height: 600,
      minimized: true,
      zIndex: 9,
      meta: { url: "https://chat.z.ai" },
    },
  ],
});

describe("workspace-scenes", () => {
  it("exports storage key and cap", () => {
    expect(WORKSPACE_SCENES_KEY).toBe("workspace-scenes");
    expect(MAX_SCENES).toBe(24);
  });

  it("essentialPanelMeta keeps only restore keys", () => {
    expect(essentialPanelMeta(undefined)).toBeUndefined();
    expect(
      essentialPanelMeta({
        cmd: "claude",
        url: "https://x",
        model: "m",
        conversationId: "c",
        title: "T",
        junk: "no",
      } as Record<string, string>)
    ).toEqual({
      cmd: "claude",
      url: "https://x",
      model: "m",
      conversationId: "c",
      title: "T",
    });
    expect(essentialPanelMeta({ junk: "no" } as Record<string, string>)).toBeUndefined();
  });

  it("layoutForScene strips non-essential meta immutably", () => {
    const src = sampleLayout();
    const out = layoutForScene(src);
    expect(out.panels[0].meta).toEqual({ cmd: "claude", title: "Claude Code" });
    expect((src.panels[0].meta as Record<string, string>).noise).toBe("drop-me");
    expect(out).not.toBe(src);
    expect(out.panels).not.toBe(src.panels);
  });

  it("createNamedScene rejects empty names", () => {
    expect(createNamedScene("  ", sampleLayout())).toBeNull();
    const scene = createNamedScene(" Code morning ", sampleLayout());
    expect(scene).not.toBeNull();
    expect(scene!.name).toBe("Code morning");
    expect(scene!.layout.panels).toHaveLength(3);
  });

  it("parse/serialize round-trip and corrupt → empty", () => {
    expect(parseScenesStore(null)).toEqual(emptyScenesStore());
    expect(parseScenesStore("{")).toEqual(emptyScenesStore());
    expect(parseScenesStore(JSON.stringify({ v: 2, scenes: [] }))).toEqual(
      emptyScenesStore()
    );

    const scene = createNamedScene("A", sampleLayout())!;
    const store = { v: 1 as const, scenes: [scene] };
    const raw = serializeScenesStore(store);
    const parsed = parseScenesStore(raw);
    expect(parsed.scenes).toHaveLength(1);
    expect(parsed.scenes[0].name).toBe("A");
    expect(parsed.scenes[0].layout.panels[0].meta).toEqual({
      cmd: "claude",
      title: "Claude Code",
    });
  });

  it("upsert / rename / delete are immutable", () => {
    const base = emptyScenesStore();
    const scene = createNamedScene("One", sampleLayout())!;
    const inserted = upsertScene(base, scene);
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    expect(base.scenes).toHaveLength(0);
    expect(inserted.store.scenes).toHaveLength(1);

    const renamed = renameScene(inserted.store, scene.id, "Two");
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(inserted.store.scenes[0].name).toBe("One");
    expect(renamed.store.scenes[0].name).toBe("Two");

    const updated = upsertScene(renamed.store, {
      ...scene,
      name: "Two",
      layout: layoutForScene({
        ...sampleLayout(),
        leftRailOpen: false,
      }),
      updatedAt: new Date().toISOString(),
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.store.scenes).toHaveLength(1);
    expect(updated.store.scenes[0].layout.leftRailOpen).toBe(false);

    const gone = deleteScene(updated.store, scene.id);
    expect(gone.ok).toBe(true);
    if (!gone.ok) return;
    expect(gone.store.scenes).toHaveLength(0);
    expect(deleteScene(gone.store, scene.id).ok).toBe(false);
  });

  it("enforces MAX_SCENES on insert but allows in-place update", () => {
    let store = emptyScenesStore();
    for (let i = 0; i < MAX_SCENES; i++) {
      const s = createNamedScene(`S${i}`, sampleLayout())!;
      const r = upsertScene(store, s);
      expect(r.ok).toBe(true);
      if (r.ok) store = r.store;
    }
    expect(store.scenes).toHaveLength(MAX_SCENES);
    const overflow = createNamedScene("overflow", sampleLayout())!;
    expect(upsertScene(store, overflow)).toEqual({
      ok: false,
      reason: "max-scenes",
    });

    const first = store.scenes[0];
    const update = upsertScene(store, {
      ...first,
      name: "renamed-in-place",
      updatedAt: new Date().toISOString(),
    });
    expect(update.ok).toBe(true);
    if (update.ok) {
      expect(update.store.scenes).toHaveLength(MAX_SCENES);
      expect(update.store.scenes[0].name).toBe("renamed-in-place");
    }
  });

  it("applySceneLayout returns a hydrate-ready copy", () => {
    const scene = createNamedScene("Apply", sampleLayout())!;
    const layout = applySceneLayout(scene);
    expect(layout.v).toBe(1);
    expect(layout.panels[1].meta).toEqual({
      model: "deepseek-chat",
      conversationId: "conv-1",
    });
    layout.panels[0].title = "mutated";
    expect(scene.layout.panels[0].title).toBe("Claude Code");
  });

  it("confirmSceneRecall Cancel skips; Replace proceeds", () => {
    expect(confirmSceneRecall("Dev", () => false)).toBe(false);
    expect(confirmSceneRecall("Dev", () => true)).toBe(true);
    expect(sceneRecallConfirmMessage("Dev")).toContain("Dev");
    expect(sceneRecallConfirmMessage("Dev")).toContain("ends live");
  });
});
