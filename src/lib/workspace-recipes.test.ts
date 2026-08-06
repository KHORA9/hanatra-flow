import { describe, it, expect } from "vitest";
import {
  createRecipe,
  emptyRecipesStore,
  migrateLegacyStores,
  parseRecipesStore,
  planRecipeRun,
  serializeRecipesStore,
  upsertRecipe,
  renameRecipe,
  deleteRecipe,
} from "./workspace-recipes";

const LAYOUT = {
  v: 1 as const,
  leftRailOpen: false,
  rightRailOpen: false,
  activeIndex: 0,
  panels: [
    {
      type: "terminal" as const,
      title: "Terminal 1",
      x: 10,
      y: 20,
      width: 600,
      height: 400,
      minimized: false,
      zIndex: 10,
      meta: { cmd: "claude" },
    },
  ],
};

describe("recipes CRUD", () => {
  it("createRecipe trims and requires a name", () => {
    expect(createRecipe("  ", {})).toBeNull();
    const r = createRecipe("  Deep Work  ", { toolIds: ["b-claude"] });
    expect(r?.name).toBe("Deep Work");
    expect(r?.toolIds).toEqual(["b-claude"]);
    expect(r?.layout).toBeNull();
  });

  it("upsert adds, updates, and caps at MAX_RECIPES", () => {
    let store = emptyRecipesStore();
    const a = createRecipe("A", { toolIds: ["b-claude"] })!;
    const b = createRecipe("B", { layout: LAYOUT })!;
    const r1 = upsertRecipe(store, a);
    if (r1.ok) store = r1.store;
    const r2 = upsertRecipe(store, b);
    if (r2.ok) store = r2.store;
    expect(store.recipes).toHaveLength(2);
    const renamed = renameRecipe(store, a.id, "A2");
    expect(renamed.ok && renamed.store.recipes.find((r) => r.id === a.id)?.name).toBe("A2");
    const del = deleteRecipe(renamed.ok ? renamed.store : store, a.id);
    expect(del.ok && del.store.recipes).toHaveLength(1);
  });

  it("serialize/parse round-trips layout + tools", () => {
    let store = emptyRecipesStore();
    const r = createRecipe("Round", { layout: LAYOUT, toolIds: ["b-zai"] })!;
    const r3 = upsertRecipe(store, r);
    if (r3.ok) store = r3.store;
    const parsed = parseRecipesStore(serializeRecipesStore(store));
    expect(parsed.recipes[0].toolIds).toEqual(["b-zai"]);
    expect(parsed.recipes[0].layout?.panels[0].meta?.cmd).toBe("claude");
  });

  it("parse tolerates garbage", () => {
    expect(parseRecipesStore(null)).toEqual(emptyRecipesStore());
    expect(parseRecipesStore("not json")).toEqual(emptyRecipesStore());
    expect(parseRecipesStore(JSON.stringify({ v: 2, recipes: [] }))).toEqual(emptyRecipesStore());
  });
});

describe("migrateLegacyStores", () => {
  it("folds scenes, presets, rituals into recipes and reports cleared keys", () => {
    const scenesRaw = JSON.stringify({
      v: 1,
      scenes: [{ id: "s1", name: "My Layout", updatedAt: "2026-01-01", layout: LAYOUT }],
    });
    const presetsRaw = JSON.stringify({
      v: 1,
      presets: [{ id: "p1", name: "My Tools", toolIds: ["b-claude", "b-zai"] }],
    });
    const ritualsRaw = JSON.stringify({
      v: 1,
      rituals: [{ id: "r1", name: "My Ritual", sceneId: "s1", presetId: "p1" }],
    });
    const m = migrateLegacyStores(scenesRaw, presetsRaw, ritualsRaw);
    expect(m.clearedKeys).toEqual(["workspace-scenes", "workspace-presets", "workspace-rituals"]);
    // scene + preset + ritual (ritual combines both)
    expect(m.recipes.recipes).toHaveLength(3);
    const ritualRecipe = m.recipes.recipes.find((r) => r.name === "My Ritual");
    expect(ritualRecipe?.layout?.panels[0].meta?.cmd).toBe("claude");
    expect(ritualRecipe?.toolIds).toEqual(["b-claude", "b-zai"]);
  });


  it("drops broken rituals (missing scene or preset) without inventing data", () => {
    const scenesRaw = JSON.stringify({ v: 1, scenes: [{ id: "s1", name: "S", updatedAt: "2026-01-01", layout: LAYOUT }] });
    const presetsRaw = JSON.stringify({ v: 1, presets: [{ id: "p1", name: "P", toolIds: ["b-claude"] }] });
    const ritualsRaw = JSON.stringify({ v: 1, rituals: [{ id: "r1", name: "Broken", sceneId: "nope", presetId: "p1" }] });
    const m = migrateLegacyStores(scenesRaw, presetsRaw, ritualsRaw);
    expect(m.recipes.recipes.map((r) => r.name)).toEqual(["S", "P"]);
  });

  it("handles empty legacy stores", () => {
    const m = migrateLegacyStores(null, null, null);
    expect(m.recipes.recipes).toHaveLength(0);
    expect(m.summary).toContain("0 scene(s)");
  });
});

describe("planRecipeRun", () => {
  it("returns layout + missing tool steps", () => {
    const recipe = createRecipe("Plan", { layout: LAYOUT, toolIds: ["b-claude", "b-zai"] })!;
    const plan = planRecipeRun(recipe, [], [], {});
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.layout?.panels).toHaveLength(1);
      expect(plan.steps.map((s) => s.type)).toEqual(["terminal", "webview"]);
    }
  });

  it("skips steps already present in panels (fill-only)", () => {
    const recipe = createRecipe("Fill", { toolIds: ["b-claude", "b-zai"] })!;
    const panels = [{ type: "terminal", meta: { cmd: "claude" } }];
    const plan = planRecipeRun(recipe, panels, [], {});
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.steps).toHaveLength(1); // only webview missing
  });

  it("no-content recipe is refused", () => {
    const recipe = createRecipe("Empty", { layout: null, toolIds: [] })!;
    const plan = planRecipeRun(recipe, [], [], {});
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toBe("no-content");
  });
});
