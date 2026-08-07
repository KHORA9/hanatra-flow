import { useState, useEffect, useCallback } from "react";
import { api, invalidateCachedSetting } from "@/lib/api";
import {
  WORKSPACE_RECIPES_KEY,
  MAX_RECIPES,
  type WorkspaceRecipe,
  parseRecipesStore,
  serializeRecipesStore,
  createRecipe,
  upsertRecipe,
  deleteRecipe,
  renameRecipe,
  planRecipeRun,
} from "@/lib/workspace-recipes";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { parseWorkspaceTools } from "@/lib/workspace-tools";
import { Layers, Trash2, Pencil } from "lucide-react";

/**
 * Recipe CRUD + run (Phase 2). Self-contained so it never touches the legacy
 * scenes/presets/rituals internals. Reads/writes the single workspace-recipes
 * kv the boot migration seeds.
 */
export function RecipeManager() {
  const hydrateLayout = useWorkspaceStore((s) => s.hydrateLayout);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const toLayoutSnapshot = useWorkspaceStore((s) => s.toLayoutSnapshot);
  const [recipes, setRecipes] = useState<WorkspaceRecipe[]>([]);
  const [name, setName] = useState("");
  const [toolIds, setToolIds] = useState("");
  const [saveLayout, setSaveLayout] = useState(false);
  const [busy, setBusy] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { value } = await api.getSetting(WORKSPACE_RECIPES_KEY);
        if (!cancelled) setRecipes(parseRecipesStore(value).recipes);
      } catch {
        /* keep empty */
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const persist = useCallback(async (next: WorkspaceRecipe[]) => {
    await api.saveSetting(WORKSPACE_RECIPES_KEY, serializeRecipesStore({ v: 1, recipes: next }));
    invalidateCachedSetting(WORKSPACE_RECIPES_KEY);
    setRecipes(next);
  }, []);


  const saveRecipe = async () => {
    setBusy(true);
    try {
      const recipe = createRecipe(name, {
        layout: saveLayout ? toLayoutSnapshot() : null,
        toolIds: toolIds.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean),
      });
      if (!recipe) return;
      const { value } = await api.getSetting(WORKSPACE_RECIPES_KEY);
      const result = upsertRecipe(parseRecipesStore(value), recipe);
      if (!result.ok) {
        if (result.reason === "max-recipes") window.alert(`Recipe limit reached (${MAX_RECIPES}).`);
        return;
      }
      await persist(result.store.recipes);
      setName("");
      setToolIds("");
      setSaveLayout(false);
    } catch (err) {
      console.warn("[flow] recipe save failed", err);
    } finally {
      setBusy(false);
    }
  };

  const runRecipe = async (recipe: WorkspaceRecipe) => {
    try {
      const [{ value: toolsRaw }, { value: ovrRaw }] = await Promise.all([
        api.getSetting("workspace-tools"),
        api.getSetting("tool-overrides"),
      ]);
      const customs = parseWorkspaceTools(toolsRaw);
      const overrides = JSON.parse(ovrRaw ?? "{}") as Record<string, string>;
      const panels = useWorkspaceStore.getState().panels;
      const plan = planRecipeRun(recipe, panels, customs, overrides);
      if (!plan.ok) {
        window.alert(`Recipe "${recipe.name}" has no layout or tools.`);
        return;
      }
      if (plan.layout) hydrateLayout(plan.layout);
      plan.steps.forEach((step, i) => {
        window.setTimeout(() => openPanel(step.type, step.meta), i * 80);
      });
    } catch (err) {
      console.warn("[flow] recipe run failed", err);
    }
  };

  const removeRecipe = async (id: string) => {
    setBusy(true);
    try {
      const { value } = await api.getSetting(WORKSPACE_RECIPES_KEY);
      const result = deleteRecipe(parseRecipesStore(value), id);
      if (result.ok) await persist(result.store.recipes);
    } catch (err) {
      console.warn("[flow] recipe delete failed", err);
    } finally {
      setBusy(false);
    }
  };

  const commitRename = async (id: string) => {
    setBusy(true);
    try {
      const { value } = await api.getSetting(WORKSPACE_RECIPES_KEY);
      const result = renameRecipe(parseRecipesStore(value), id, renameVal);
      if (result.ok) {
        await persist(result.store.recipes);
        setRenamingId(null);
        setRenameVal("");
      }
    } catch (err) {
      console.warn("[flow] recipe rename failed", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded-lg bg-white/[0.06] p-3">
      <div className="mb-2 flex items-center gap-2">
        <Layers size={12} className="text-[var(--fg-muted)]" />
        <span className="text-[12px] text-[var(--fg)]">Workspace recipes</span>
        <span className="text-[10px] text-[var(--fg-faint)]">
          {loaded ? `${recipes.length}/${MAX_RECIPES}` : "loading…"}
        </span>
      </div>
      <p className="mb-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
        One arrangement: a saved layout, a tool list, or both. Run recalls the
        layout and fills missing tools. Replaces scenes, presets and rituals.
      </p>
      <div className="mb-2 space-y-1.5">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Recipe name"
          className="w-full rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/50 focus:outline-none focus:ring-1 focus:ring-amber-500/20"
          spellCheck={false}
        />
        <input
          value={toolIds}
          onChange={(e) => setToolIds(e.target.value)}
          placeholder="Tool ids (optional): b-claude, b-zai, c-…"
          className="w-full rounded-md bg-white/[0.06] px-2.5 py-1.5 font-mono text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/50 focus:outline-none focus:ring-1 focus:ring-amber-500/20"
          spellCheck={false}
        />
        <label className="flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
          <input
            type="checkbox"
            checked={saveLayout}
            onChange={(e) => setSaveLayout(e.target.checked)}
            className="accent-amber-500"
          />
          Save current layout with this recipe
        </label>
        <button
          onClick={() => void saveRecipe()}
          disabled={busy || !name.trim()}
          className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-400/80 transition-colors hover:bg-amber-500/20 disabled:opacity-30"
        >
          Save recipe
        </button>
      </div>


      {recipes.length === 0 ? (
        <p className="text-[10px] text-[var(--fg-faint)]">No recipes yet. Save one above.</p>
      ) : (
        <div className="space-y-1.5">
          {recipes.map((recipe) => (
            <div
              key={recipe.id}
              className="flex items-center gap-2 rounded-md bg-white/[0.06] px-2 py-1.5"
            >
              {renamingId === recipe.id ? (
                <input
                  autoFocus
                  value={renameVal}
                  onChange={(e) => setRenameVal(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void commitRename(recipe.id);
                    if (e.key === "Escape") { setRenamingId(null); setRenameVal(""); }
                  }}
                  className="min-w-0 flex-1 rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-[var(--fg)] focus:outline-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => void runRecipe(recipe)}
                  className="min-w-0 flex-1 truncate text-left text-[11px] text-[var(--fg)] hover:text-amber-300"
                  title="Run recipe"
                >
                  {recipe.name}
                  <span className="ml-2 text-[9px] text-[var(--fg-faint)]">
                    {recipe.layout ? "layout " : ""}
                    {recipe.toolIds.length ? `${recipe.toolIds.length} tools` : ""}
                  </span>
                </button>
              )}
              {renamingId === recipe.id ? (
                <button
                  type="button"
                  onClick={() => void commitRename(recipe.id)}
                  disabled={busy || !renameVal.trim()}
                  className="shrink-0 text-[10px] text-amber-400/80 disabled:opacity-30"
                >
                  OK
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => { setRenamingId(recipe.id); setRenameVal(recipe.name); }}
                  className="shrink-0 text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
                  title="Rename"
                >
                  <Pencil size={11} />
                </button>
              )}
              <button
                type="button"
                onClick={() => void removeRecipe(recipe.id)}
                disabled={busy}
                className="shrink-0 text-[var(--fg-faint)] hover:text-rose-400/80 disabled:opacity-30"
                title="Delete"
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

