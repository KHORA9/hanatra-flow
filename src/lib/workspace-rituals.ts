import {
  type LaunchPreset,
  type PresetLaunchStep,
  type PresetsStore,
  planPresetLaunch,
} from "./workspace-presets";
import {
  type NamedScene,
  type ScenesStore,
  findScene,
} from "./workspace-scenes";
import { type CustomTool } from "./workspace-tools";

export const WORKSPACE_RITUALS_KEY = "workspace-rituals";
export const MAX_RITUALS = 12;

export interface RitualPack {
  id: string;
  name: string;
  sceneId: string;
  presetId: string;
}

export interface RitualsStore {
  v: 1;
  rituals: RitualPack[];
}

export function emptyRitualsStore(): RitualsStore {
  return { v: 1, rituals: [] };
}

export function createRitualPack(
  name: string,
  sceneId: string,
  presetId: string
): RitualPack | null {
  const n = name.trim();
  const s = sceneId.trim();
  const p = presetId.trim();
  if (!n || !s || !p) return null;
  return {
    id: `r-${Date.now()}`,
    name: n,
    sceneId: s,
    presetId: p,
  };
}

export function parseRitualsStore(raw: string | null | undefined): RitualsStore {
  if (raw == null || raw === "") return emptyRitualsStore();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return emptyRitualsStore();
    }
    const rec = parsed as { v?: unknown; rituals?: unknown };
    if (rec.v !== 1 || !Array.isArray(rec.rituals)) return emptyRitualsStore();
    const rituals: RitualPack[] = [];
    for (const item of rec.rituals) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const id = typeof row.id === "string" ? row.id.trim() : "";
      const name = typeof row.name === "string" ? row.name.trim() : "";
      const sceneId = typeof row.sceneId === "string" ? row.sceneId.trim() : "";
      const presetId =
        typeof row.presetId === "string" ? row.presetId.trim() : "";
      if (!id || !name || !sceneId || !presetId) continue;
      rituals.push({ id, name, sceneId, presetId });
      if (rituals.length >= MAX_RITUALS) break;
    }
    return { v: 1, rituals };
  } catch {
    return emptyRitualsStore();
  }
}

export function serializeRitualsStore(store: RitualsStore): string {
  return JSON.stringify({
    v: 1 as const,
    rituals: store.rituals.slice(0, MAX_RITUALS),
  });
}

export function upsertRitual(
  store: RitualsStore,
  ritual: RitualPack
):
  | { ok: true; store: RitualsStore }
  | { ok: false; reason: "empty-name" | "missing-refs" | "max-rituals" } {
  const name = ritual.name.trim();
  const sceneId = ritual.sceneId.trim();
  const presetId = ritual.presetId.trim();
  if (!name) return { ok: false, reason: "empty-name" };
  if (!sceneId || !presetId) return { ok: false, reason: "missing-refs" };
  const next: RitualPack = {
    id: ritual.id,
    name,
    sceneId,
    presetId,
  };
  const idx = store.rituals.findIndex((r) => r.id === next.id);
  if (idx >= 0) {
    const rituals = store.rituals.map((r, i) => (i === idx ? next : r));
    return { ok: true, store: { v: 1, rituals } };
  }
  if (store.rituals.length >= MAX_RITUALS) {
    return { ok: false, reason: "max-rituals" };
  }
  return { ok: true, store: { v: 1, rituals: [...store.rituals, next] } };
}

export function deleteRitual(
  store: RitualsStore,
  id: string
): { ok: true; store: RitualsStore } | { ok: false } {
  if (!store.rituals.some((r) => r.id === id)) return { ok: false };
  return {
    ok: true,
    store: { v: 1, rituals: store.rituals.filter((r) => r.id !== id) },
  };
}

export function findRitual(
  store: RitualsStore,
  id: string
): RitualPack | undefined {
  return store.rituals.find((r) => r.id === id);
}

type PanelLike = { type: string; meta?: Record<string, string | undefined> };

/** Present when live panel shares resolved cmd (terminal) or url (webview). */
export function panelMatchesPresetStep(
  panels: PanelLike[],
  step: PresetLaunchStep
): boolean {
  if (step.type === "terminal") {
    const cmd = step.meta.cmd;
    if (!cmd) return false;
    return panels.some((p) => p.type === "terminal" && p.meta?.cmd === cmd);
  }
  const url = step.meta.url;
  if (!url) return false;
  return panels.some((p) => p.type === "webview" && p.meta?.url === url);
}

export type RitualRunResult =
  | { ok: false; reason: "missing-scene" | "missing-preset" }
  | {
      ok: true;
      scene: NamedScene;
      preset: LaunchPreset;
      steps: PresetLaunchStep[];
    };

/**
 * Resolve ritual FKs, plan preset launches, keep steps missing from panels.
 * Call with panels **after** hydrateLayout when running a ritual.
 */
export function planRitualRun(
  ritual: RitualPack,
  scenes: ScenesStore,
  presets: PresetsStore,
  panels: PanelLike[],
  customs: CustomTool[],
  overrides: Record<string, string>
): RitualRunResult {
  const scene = findScene(scenes, ritual.sceneId);
  if (!scene) return { ok: false, reason: "missing-scene" };
  const preset = presets.presets.find((p) => p.id === ritual.presetId);
  if (!preset) return { ok: false, reason: "missing-preset" };
  const all = planPresetLaunch(preset, customs, overrides);
  const steps = all.filter((step) => !panelMatchesPresetStep(panels, step));
  return { ok: true, scene, preset, steps };
}
