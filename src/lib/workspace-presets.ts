import { BUILTIN_TOOLS, findBuiltinTool, type ToolKind } from "./builtin-tools";
import { type CustomTool } from "./workspace-tools";
import { effectiveCliCommand } from "./tool-overrides";

export const WORKSPACE_PRESETS_KEY = "workspace-presets";
export const MAX_PRESETS = 12;

export interface LaunchPreset {
  id: string;
  name: string;
  /** Ordered catalog ids and/or custom workspace-tools ids. */
  toolIds: string[];
}

export interface PresetsStore {
  v: 1;
  presets: LaunchPreset[];
}

export type PresetLaunchStep = {
  type: "terminal" | "webview";
  meta: Record<string, string>;
};

export function emptyPresetsStore(): PresetsStore {
  return { v: 1, presets: [] };
}

export function parsePresetsStore(raw: string | null): PresetsStore {
  if (!raw) return emptyPresetsStore();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return emptyPresetsStore();
    }
    const rec = parsed as { v?: unknown; presets?: unknown };
    if (rec.v !== 1 || !Array.isArray(rec.presets)) return emptyPresetsStore();
    const presets: LaunchPreset[] = [];
    for (const item of rec.presets) {
      if (!item || typeof item !== "object") continue;
      const p = item as Record<string, unknown>;
      const id = typeof p.id === "string" ? p.id.trim() : "";
      const name = typeof p.name === "string" ? p.name.trim() : "";
      if (!id || !name) continue;
      const toolIds = Array.isArray(p.toolIds)
        ? p.toolIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .map((x) => x.trim())
        : [];
      presets.push({ id, name, toolIds });
    }
    return { v: 1, presets: presets.slice(0, MAX_PRESETS) };
  } catch {
    return emptyPresetsStore();
  }
}

export function serializePresetsStore(store: PresetsStore): string {
  return JSON.stringify({
    v: 1,
    presets: store.presets.slice(0, MAX_PRESETS),
  });
}

export function createLaunchPreset(
  name: string,
  toolIds: string[]
): LaunchPreset | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const ids = toolIds.map((x) => x.trim()).filter(Boolean);
  if (ids.length === 0) return null;
  return {
    id: `p-${Date.now()}`,
    name: trimmed,
    toolIds: ids,
  };
}

export function upsertPreset(
  store: PresetsStore,
  preset: LaunchPreset
): { ok: true; store: PresetsStore } | { ok: false; reason: "max-presets" } {
  const idx = store.presets.findIndex((p) => p.id === preset.id);
  if (idx >= 0) {
    const presets = store.presets.map((p, i) => (i === idx ? preset : p));
    return { ok: true, store: { v: 1, presets } };
  }
  if (store.presets.length >= MAX_PRESETS) {
    return { ok: false, reason: "max-presets" };
  }
  return { ok: true, store: { v: 1, presets: [...store.presets, preset] } };
}

export function deletePreset(
  store: PresetsStore,
  id: string
): { ok: true; store: PresetsStore } | { ok: false } {
  if (!store.presets.some((p) => p.id === id)) return { ok: false };
  return {
    ok: true,
    store: { v: 1, presets: store.presets.filter((p) => p.id !== id) },
  };
}

export function renamePreset(
  store: PresetsStore,
  id: string,
  name: string
): { ok: true; store: PresetsStore } | { ok: false } {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false };
  const idx = store.presets.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false };
  const presets = store.presets.map((p, i) =>
    i === idx ? { ...p, name: trimmed } : p
  );
  return { ok: true, store: { v: 1, presets } };
}

type Resolvable = {
  id: string;
  name: string;
  kind: ToolKind;
  target: string;
};

function resolveToolId(
  toolId: string,
  customs: CustomTool[]
): Resolvable | null {
  const builtin = findBuiltinTool(toolId);
  if (builtin) {
    return {
      id: builtin.id,
      name: builtin.name,
      kind: builtin.kind,
      target: builtin.target,
    };
  }
  const custom = customs.find((c) => c.id === toolId);
  if (custom) {
    return {
      id: custom.id,
      name: custom.name,
      kind: custom.kind,
      target: custom.target,
    };
  }
  return null;
}

/**
 * Build sequential openPanel steps for a preset.
 * Missing ids are skipped (do not throw the whole preset).
 */
export function planPresetLaunch(
  preset: LaunchPreset,
  customs: CustomTool[],
  overrides: Record<string, string>
): PresetLaunchStep[] {
  const steps: PresetLaunchStep[] = [];
  for (const toolId of preset.toolIds) {
    const tool = resolveToolId(toolId, customs);
    if (!tool) continue;
    if (tool.kind === "cli") {
      steps.push({
        type: "terminal",
        meta: {
          cmd: effectiveCliCommand(tool.id, tool.target, overrides),
          title: tool.name,
        },
      });
    } else {
      // web + research → webview (same as Deck)
      if (!tool.target) continue;
      steps.push({
        type: "webview",
        meta: { url: tool.target, title: tool.name },
      });
    }
  }
  return steps;
}

/** Catalog ids useful when saving a preset from a prompt (builtins only). */
export function catalogToolIds(): string[] {
  return BUILTIN_TOOLS.map((t) => t.id);
}
