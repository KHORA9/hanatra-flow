import {
  type LayoutPanelSnapshot,
  type LayoutSnapshot,
  parseLayout,
  serializeLayout,
} from "@/stores/workspace-store";

export const WORKSPACE_SCENES_KEY = "workspace-scenes";
export const MAX_SCENES = 24;

/** Meta keys restored on recall — enough for openPanel / hydrate cold-start. */
export const SCENE_META_KEYS = [
  "cmd",
  "cwd",
  "url",
  "model",
  "conversationId",
  "title",
  "siphonGroup",
] as const;

export type SceneMetaKey = (typeof SCENE_META_KEYS)[number];

export interface NamedScene {
  id: string;
  name: string;
  updatedAt: string;
  layout: LayoutSnapshot;
}

export interface ScenesStore {
  v: 1;
  scenes: NamedScene[];
}

export function emptyScenesStore(): ScenesStore {
  return { v: 1, scenes: [] };
}

/** Keep only string essentials; never mutate input. */
export function essentialPanelMeta(
  meta?: Record<string, string>
): Record<string, string> | undefined {
  if (!meta) return undefined;
  const out: Record<string, string> = {};
  for (const key of SCENE_META_KEYS) {
    const v = meta[key];
    if (typeof v === "string" && v.length > 0) out[key] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Snapshot suitable for a named scene — copies panels + essential meta. */
export function layoutForScene(snapshot: LayoutSnapshot): LayoutSnapshot {
  return {
    v: 1,
    leftRailOpen: snapshot.leftRailOpen,
    rightRailOpen: snapshot.rightRailOpen,
    activeIndex: snapshot.activeIndex,
    panels: snapshot.panels.map(
      (p): LayoutPanelSnapshot => ({
        type: p.type,
        title: p.title,
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        minimized: p.minimized,
        zIndex: p.zIndex,
        meta: essentialPanelMeta(p.meta),
      })
    ),
  };
}

function newSceneId(): string {
  return `scene-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createNamedScene(
  name: string,
  layout: LayoutSnapshot,
  now = new Date()
): NamedScene | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  return {
    id: newSceneId(),
    name: trimmed,
    updatedAt: now.toISOString(),
    layout: layoutForScene(layout),
  };
}

export function parseScenesStore(raw: string | null | undefined): ScenesStore {
  if (raw == null || raw === "") return emptyScenesStore();
  try {
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return emptyScenesStore();
    }
    const obj = data as Record<string, unknown>;
    if (obj.v !== 1 || !Array.isArray(obj.scenes)) return emptyScenesStore();

    const scenes: NamedScene[] = [];
    for (const item of obj.scenes) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (typeof row.id !== "string" || !row.id) continue;
      if (typeof row.name !== "string" || !row.name.trim()) continue;
      if (typeof row.updatedAt !== "string") continue;
      const layoutRaw =
        typeof row.layout === "string"
          ? row.layout
          : row.layout != null
            ? JSON.stringify(row.layout)
            : null;
      const layout = parseLayout(layoutRaw);
      if (!layout) continue;
      scenes.push({
        id: row.id,
        name: row.name.trim(),
        updatedAt: row.updatedAt,
        layout: layoutForScene(layout),
      });
      if (scenes.length >= MAX_SCENES) break;
    }
    return { v: 1, scenes };
  } catch {
    return emptyScenesStore();
  }
}

export function serializeScenesStore(store: ScenesStore): string {
  return JSON.stringify({
    v: 1 as const,
    scenes: store.scenes.map((s) => ({
      id: s.id,
      name: s.name,
      updatedAt: s.updatedAt,
      layout: s.layout,
    })),
  });
}

export type SceneMutationResult =
  | { ok: true; store: ScenesStore }
  | { ok: false; reason: "empty-name" | "not-found" | "max-scenes" };

/** Insert or replace by id. New inserts refuse when at MAX_SCENES. */
export function upsertScene(
  store: ScenesStore,
  scene: NamedScene
): SceneMutationResult {
  const name = scene.name.trim();
  if (!name) return { ok: false, reason: "empty-name" };
  const nextScene: NamedScene = {
    id: scene.id,
    name,
    updatedAt: scene.updatedAt,
    layout: layoutForScene(scene.layout),
  };
  const idx = store.scenes.findIndex((s) => s.id === nextScene.id);
  if (idx >= 0) {
    const scenes = store.scenes.map((s, i) => (i === idx ? nextScene : s));
    return { ok: true, store: { v: 1, scenes } };
  }
  if (store.scenes.length >= MAX_SCENES) {
    return { ok: false, reason: "max-scenes" };
  }
  return { ok: true, store: { v: 1, scenes: [...store.scenes, nextScene] } };
}

export function renameScene(
  store: ScenesStore,
  id: string,
  name: string,
  now = new Date()
): SceneMutationResult {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, reason: "empty-name" };
  const idx = store.scenes.findIndex((s) => s.id === id);
  if (idx < 0) return { ok: false, reason: "not-found" };
  const scenes = store.scenes.map((s, i) =>
    i === idx
      ? { ...s, name: trimmed, updatedAt: now.toISOString() }
      : s
  );
  return { ok: true, store: { v: 1, scenes } };
}

export function deleteScene(store: ScenesStore, id: string): SceneMutationResult {
  if (!store.scenes.some((s) => s.id === id)) {
    return { ok: false, reason: "not-found" };
  }
  return {
    ok: true,
    store: { v: 1, scenes: store.scenes.filter((s) => s.id !== id) },
  };
}

export function findScene(store: ScenesStore, id: string): NamedScene | undefined {
  return store.scenes.find((s) => s.id === id);
}

/** Layout to feed hydrateLayout — deep copy, no shared refs. */
export function applySceneLayout(scene: NamedScene): LayoutSnapshot {
  return layoutForScene(scene.layout);
}

/** Message for destructive scene recall confirm. */
export function sceneRecallConfirmMessage(sceneName: string): string {
  return (
    `Recall scene "${sceneName}"?\n\n` +
    "This replaces the current workspace and ends live terminal / webview sessions."
  );
}

/**
 * Confirm before hydrateLayout. Cancel → false (leave live sessions).
 * Inject confirmFn in tests; default is window.confirm.
 */
export function confirmSceneRecall(
  sceneName: string,
  confirmFn: (message: string) => boolean = (msg) => window.confirm(msg)
): boolean {
  return confirmFn(sceneRecallConfirmMessage(sceneName));
}

/** Round-trip helper for tests / callers that need layout JSON. */
export function sceneLayoutJson(scene: NamedScene): string {
  return serializeLayout(applySceneLayout(scene));
}
