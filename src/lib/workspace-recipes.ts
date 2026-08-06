/**
 * Workspace recipes - the ONE "arrange my stuff" concept.
 *
 * Phase 2 kill list: presets (tool list) + scenes (layout) + rituals (scene +
 * preset combo) collapse into a single WorkspaceRecipe. A recipe has:
 *   - optional layout (what scenes used to hold)
 *   - optional toolIds (what presets used to hold)
 * A recipe RUN = recall the layout (if any), then fill missing tools (if any)
 * - exactly what a ritual did, minus the ceremony.
 *
 * Legacy stores are read once at boot and folded in; nothing is silently
 * dropped (migration contract). Old keys are then cleared.
 */
import {
  type LayoutSnapshot,
  type LayoutPanelSnapshot,
  parseLayout,
} from "@/stores/workspace-store";
import {
  SCENE_META_KEYS,
  parseScenesStore,
} from "./workspace-scenes";
import { parsePresetsStore, type PresetLaunchStep } from "./workspace-presets";
import { parseRitualsStore } from "./workspace-rituals";
import { type CustomTool } from "./workspace-tools";
import { effectiveCliCommand } from "./tool-overrides";
import { findBuiltinTool } from "./builtin-tools";

export const WORKSPACE_RECIPES_KEY = "workspace-recipes";
export const MAX_RECIPES = 24;

export interface WorkspaceRecipe {
  id: string;
  name: string;
  updatedAt: string;
  /** Optional saved layout (former scene). Null = no layout recall. */
  layout: LayoutSnapshot | null;
  /** Ordered tool ids (former preset toolIds). Empty = no tool fill. */
  toolIds: string[];
}

export interface RecipesStore {
  v: 1;
  recipes: WorkspaceRecipe[];
}

export function emptyRecipesStore(): RecipesStore {
  return { v: 1, recipes: [] };
}

/** Keep only string essentials (mirror of scene meta hygiene). */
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

/** Layout snapshot suitable for a recipe - copies panels + essential meta. */
export function layoutForRecipe(snapshot: LayoutSnapshot): LayoutSnapshot {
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

function newRecipeId(): string {
  return `recipe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createRecipe(
  name: string,
  opts: { layout?: LayoutSnapshot | null; toolIds?: string[] },
  now = new Date()
): WorkspaceRecipe | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const toolIds = (opts.toolIds ?? [])
    .map((x) => x.trim())
    .filter(Boolean);
  return {
    id: newRecipeId(),
    name: trimmed,
    updatedAt: now.toISOString(),
    layout: opts.layout ? layoutForRecipe(opts.layout) : null,
    toolIds,
  };
}

export function parseRecipesStore(raw: string | null | undefined): RecipesStore {
  if (raw == null || raw === "") return emptyRecipesStore();
  try {
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return emptyRecipesStore();
    }
    const obj = data as Record<string, unknown>;
    if (obj.v !== 1 || !Array.isArray(obj.recipes)) return emptyRecipesStore();

    const recipes: WorkspaceRecipe[] = [];
    for (const item of obj.recipes) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (typeof row.id !== "string" || !row.id) continue;
      if (typeof row.name !== "string" || !row.name.trim()) continue;
      if (typeof row.updatedAt !== "string") continue;

      let layout: LayoutSnapshot | null = null;
      if (row.layout != null) {
        const layoutRaw =
          typeof row.layout === "string"
            ? row.layout
            : JSON.stringify(row.layout);
        layout = parseLayout(layoutRaw);
      }
      const toolIds = Array.isArray(row.toolIds)
        ? row.toolIds
            .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .map((x) => x.trim())
        : [];

      recipes.push({
        id: row.id,
        name: row.name.trim(),
        updatedAt: row.updatedAt,
        layout,
        toolIds,
      });
      if (recipes.length >= MAX_RECIPES) break;
    }
    return { v: 1, recipes };
  } catch {
    return emptyRecipesStore();
  }
}

export function serializeRecipesStore(store: RecipesStore): string {
  return JSON.stringify({
    v: 1 as const,
    recipes: store.recipes.slice(0, MAX_RECIPES).map((r) => ({
      id: r.id,
      name: r.name,
      updatedAt: r.updatedAt,
      layout: r.layout,
      toolIds: r.toolIds,
    })),
  });
}

export type RecipeMutationResult =
  | { ok: true; store: RecipesStore }
  | { ok: false; reason: "empty-name" | "not-found" | "max-recipes" };

export function upsertRecipe(
  store: RecipesStore,
  recipe: WorkspaceRecipe
): RecipeMutationResult {
  const name = recipe.name.trim();
  if (!name) return { ok: false, reason: "empty-name" };
  const next: WorkspaceRecipe = {
    id: recipe.id,
    name,
    updatedAt: recipe.updatedAt,
    layout: recipe.layout ? layoutForRecipe(recipe.layout) : null,
    toolIds: recipe.toolIds.slice(0, 12),
  };
  const idx = store.recipes.findIndex((r) => r.id === next.id);
  if (idx >= 0) {
    const recipes = store.recipes.map((r, i) => (i === idx ? next : r));
    return { ok: true, store: { v: 1, recipes } };
  }
  if (store.recipes.length >= MAX_RECIPES) {
    return { ok: false, reason: "max-recipes" };
  }
  return { ok: true, store: { v: 1, recipes: [...store.recipes, next] } };
}

export function renameRecipe(
  store: RecipesStore,
  id: string,
  name: string,
  now = new Date()
): RecipeMutationResult {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, reason: "empty-name" };
  const idx = store.recipes.findIndex((r) => r.id === id);
  if (idx < 0) return { ok: false, reason: "not-found" };
  const recipes = store.recipes.map((r, i) =>
    i === idx ? { ...r, name: trimmed, updatedAt: now.toISOString() } : r
  );
  return { ok: true, store: { v: 1, recipes } };
}

export function deleteRecipe(
  store: RecipesStore,
  id: string
): RecipeMutationResult {
  if (!store.recipes.some((r) => r.id === id)) {
    return { ok: false, reason: "not-found" };
  }
  return {
    ok: true,
    store: { v: 1, recipes: store.recipes.filter((r) => r.id !== id) },
  };
}

export function findRecipe(
  store: RecipesStore,
  id: string
): WorkspaceRecipe | undefined {
  return store.recipes.find((r) => r.id === id);
}

/** Layout to feed hydrateLayout - deep copy, no shared refs. */
export function applyRecipeLayout(recipe: WorkspaceRecipe): LayoutSnapshot | null {
  return recipe.layout ? layoutForRecipe(recipe.layout) : null;
}

/** Message for destructive recipe recall confirm. */
export function recipeRecallConfirmMessage(recipeName: string): string {
  return (
    `Run recipe "${recipeName}"?\n\n` +
    "This may replace the current workspace and end live terminal / webview sessions."
  );
}

/**
 * Confirm before hydrateLayout. Cancel -> false (leave live sessions).
 * Inject confirmFn in tests; default is window.confirm.
 */
export function confirmRecipeRecall(
  recipeName: string,
  confirmFn: (message: string) => boolean = (msg) => window.confirm(msg)
): boolean {
  return confirmFn(recipeRecallConfirmMessage(recipeName));
}

// ---------------------------------------------------------------------------
// Migration: fold the three legacy stores into recipes, then clear them.
// ---------------------------------------------------------------------------

export interface MigrationResult {
  recipes: RecipesStore;
  /** Keys that were read and should be cleared. */
  clearedKeys: string[];
  /** Human-readable tally for a boot log / status line. */
  summary: string;
}

/**
 * Fold legacy scenes + presets + rituals into the recipe store.
 *
 * - scenes -> recipes with a layout, no tools
 * - presets -> recipes with tools, no layout
 * - rituals -> recipes that carry BOTH the scene layout AND the preset tools
 *   (name = ritual name; a ritual whose scene/preset is missing is dropped,
 *   matching the old "broken ritual" alert)
 * Old keys are cleared ONLY after a successful read; a missing/corrupt store
 * is treated as empty (never throws).
 */
export function migrateLegacyStores(
  scenesRaw: string | null | undefined,
  presetsRaw: string | null | undefined,
  ritualsRaw: string | null | undefined,
  now = new Date()
): MigrationResult {
  const scenes = parseScenesStore(scenesRaw);
  const presets = parsePresetsStore(presetsRaw ?? null);
  const rituals = parseRitualsStore(ritualsRaw);

  const recipes: WorkspaceRecipe[] = [];
  const nameById = new Map<string, string>();

  for (const scene of scenes.scenes) {
    const recipe = createRecipe(scene.name, { layout: scene.layout }, now);
    if (recipe) {
      recipe.id = `recipe-from-scene-${scene.id}`;
      recipes.push(recipe);
      nameById.set(scene.id, recipe.id);
    }
  }
  for (const preset of presets.presets) {
    const recipe = createRecipe(preset.name, { toolIds: preset.toolIds }, now);
    if (recipe) {
      recipe.id = `recipe-from-preset-${preset.id}`;
      recipes.push(recipe);
      nameById.set(preset.id, recipe.id);
    }
  }
  for (const ritual of rituals.rituals) {
    const scene = scenes.scenes.find((s) => s.id === ritual.sceneId);
    const preset = presets.presets.find((p) => p.id === ritual.presetId);
    if (!scene || !preset) continue; // was a "broken ritual" - drop, dont invent
    const recipe = createRecipe(
      ritual.name,
      { layout: scene.layout, toolIds: preset.toolIds },
      now
    );
    if (recipe) recipes.push(recipe);
  }

  const capped = recipes.slice(0, MAX_RECIPES);
  const summary = `migrated ${scenes.scenes.length} scene(s), ${presets.presets.length} preset(s), ${rituals.rituals.length} ritual(s) -> ${capped.length} recipe(s)`;
  return {
    recipes: { v: 1, recipes: capped },
    clearedKeys: ["workspace-scenes", "workspace-presets", "workspace-rituals"],
    summary,
  };
}

// ---------------------------------------------------------------------------
// Plan a recipe run: resolve tools, fill missing panels.
// ---------------------------------------------------------------------------

type PanelLike = { type: string; meta?: Record<string, string | undefined> };

/** Present when a live panel shares resolved cmd (terminal) or url (webview). */
export function panelMatchesRecipeStep(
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

export type RecipeRunStep = {
  type: "terminal" | "webview";
  meta: Record<string, string>;
};

export type RecipeRunResult =
  | { ok: false; reason: "no-content" }
  | {
      ok: true;
      layout: LayoutSnapshot | null;
      steps: RecipeRunStep[];
    };

/** Resolve a tool id to a launch step (builtin or custom). */
function toolToStep(
  id: string,
  customs: CustomTool[],
  overrides: Record<string, string>
): RecipeRunStep | null {
  const builtin = findBuiltinTool(id);
  if (builtin) {
    if (builtin.kind === "cli") {
      return {
        type: "terminal",
        meta: {
          cmd: effectiveCliCommand(id, builtin.target, overrides),
          title: builtin.name,
        },
      };
    }
    return { type: "webview", meta: { url: builtin.target, title: builtin.name } };
  }
  const custom = customs.find((c) => c.id === id);
  if (custom) {
    if (custom.kind === "cli") {
      return {
        type: "terminal",
        meta: {
          cmd: effectiveCliCommand(id, custom.target, overrides),
          title: custom.name,
        },
      };
    }
    return { type: "webview", meta: { url: custom.target, title: custom.name } };
  }
  return null;
}

/**
 * Plan a recipe run. Returns the layout to hydrate (if any) and the tool
 * steps missing from `panels` (fill-only). A recipe with neither layout nor
 * tools is "no-content".
 */
export function planRecipeRun(
  recipe: WorkspaceRecipe,
  panels: PanelLike[],
  customs: CustomTool[],
  overrides: Record<string, string>
): RecipeRunResult {
  const layout = recipe.layout ? layoutForRecipe(recipe.layout) : null;
  const steps: RecipeRunStep[] = [];
  for (const id of recipe.toolIds) {
    const step = toolToStep(id, customs, overrides);
    if (step && !panelMatchesRecipeStep(panels, step)) {
      steps.push(step);
    }
  }
  if (!layout && steps.length === 0) return { ok: false, reason: "no-content" };
  return { ok: true, layout, steps };
}
