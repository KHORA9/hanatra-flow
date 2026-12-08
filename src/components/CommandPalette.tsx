import { useState, useEffect, useRef, useCallback, useMemo, memo } from "react";
import { motion } from "framer-motion";
import {
  api,
  cachedSettingValue,
  invalidateCachedSetting,
} from "@/lib/api";
import {
  TOOL_OVERRIDES_KEY,
  BUILTIN_CLI_TOOLS,
  parseToolOverrides,
  effectiveCliCommand,
} from "@/lib/tool-overrides";
import {
  BUILTIN_TOOLS,
  paletteIdForBuiltin,
} from "@/lib/builtin-tools";
import {
  WORKSPACE_LENS_KEY,
  SOFT_START_STAGGER_MS,
  type LensId,
  parseWorkspaceLens,
  paletteCommandMatchesLens,
  toolMatchesLens,
} from "@/lib/workspace-lens";
import {
  WORKSPACE_TOOLS_KEY,
  parseWorkspaceTools,
  paletteIdForCustom,
  type CustomTool,
} from "@/lib/workspace-tools";
import {
  WORKSPACE_PRESETS_KEY,
  MAX_PRESETS,
  type LaunchPreset,
  parsePresetsStore,
  serializePresetsStore,
  createLaunchPreset,
  upsertPreset,
  deletePreset,
  planPresetLaunch,
} from "@/lib/workspace-presets";
import {
  WORKSPACE_SCENES_KEY,
  MAX_SCENES,
  type NamedScene,
  applySceneLayout,
  confirmSceneRecall,
  createNamedScene,
  deleteScene,
  parseScenesStore,
  serializeScenesStore,
  upsertScene,
} from "@/lib/workspace-scenes";
import {
  WORKSPACE_RITUALS_KEY,
  MAX_RITUALS,
  type RitualPack,
  parseRitualsStore,
  serializeRitualsStore,
  createRitualPack,
  upsertRitual,
  deleteRitual,
  planRitualRun,
} from "@/lib/workspace-rituals";
import {
  WORKSPACE_RECIPES_KEY,
  type WorkspaceRecipe,
  parseRecipesStore,
  planRecipeRun,
} from "@/lib/workspace-recipes";
import {
  WORKSPACE_EDGE_SNAP_KEY,
  serializeEdgeSnapEnabled,
} from "@/lib/edge-snap";
import {
  WORKSPACE_ALWAYS_ON_TOP_KEY,
  WORKSPACE_ATMOSPHERE_KEY,
  activePlaylistTracks,
  addToAtmospherePlaylist,
  serializeAlwaysOnTop,
  serializeAtmospherePrefs,
} from "@/lib/workspace-atmosphere";
import {
  applyAlwaysOnTop,
  closeMainWindow,
  minimizeMainWindow,
} from "@/lib/window-chrome";
import { getMotionPresets, prefersReducedMotion } from "@/lib/motion";
import { rankByScore, scoreCommand } from "@/lib/fuzzy-match";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { Terminal, MessageSquare, Globe, BookOpen, Search, Zap, Eye, Settings, Rocket, LayoutGrid, Columns2, Maximize2, Minimize2, PanelTopClose, XCircle, Aperture, Clapperboard, Magnet, Pin, Film, VolumeX, Layers, Folder, RefreshCw, Radar, Presentation, PanelsTopLeft } from "lucide-react";
import { useBoardroomStore } from "@/stores/boardroom-store";
import { jumpToNextAlert } from "@/stores/radar-store";

interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  action: () => void;
  keywords: string;
}

/**
 * Memo'd row: hovering re-renders only the two affected rows (prev/next
 * selection), not the whole list â€” kills the 277-event/6s pointerover storm
 * (P1-5).
 */
const PaletteRow = memo(function PaletteRow({
  cmd,
  selected,
  onHover,
  onPick,
}: {
  cmd: Command;
  selected: boolean;
  onHover: () => void;
  onPick: () => void;
}) {
  return (
    <button
      onClick={onPick}
      onMouseEnter={onHover}
      className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors ${
        selected ? "bg-peach-400/10 glow-soft" : ""
      }`}
    >
      <span className={selected ? "text-peach-400/80" : "text-[var(--fg-faint)]"}>
        {cmd.icon}
      </span>
      <span className={`flex-1 text-[12px] ${selected ? "text-[var(--fg)]" : "text-[var(--fg-muted)]"}`}>
        {cmd.label}
      </span>
      {cmd.hint && <span className="text-[10px] text-[var(--fg-faint)]">{cmd.hint}</span>}
    </button>
  );
});

export function CommandPalette({ restored = false }: { restored?: boolean }) {
  const setCommandPalette = useWorkspaceStore((s) => s.setCommandPalette);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const hydrateLayout = useWorkspaceStore((s) => s.hydrateLayout);
  const toggleFocusMode = useWorkspaceStore((s) => s.toggleFocusMode);
  const toggleGlance = useWorkspaceStore((s) => s.toggleGlance);
  const toggleTheaterMode = useWorkspaceStore((s) => s.toggleTheaterMode);
  const toggleStageMode = useWorkspaceStore((s) => s.toggleStageMode);
  const toggleEdgeSnap = useWorkspaceStore((s) => s.toggleEdgeSnap);
  const edgeSnapEnabled = useWorkspaceStore((s) => s.edgeSnapEnabled);
  const cascadePanels = useWorkspaceStore((s) => s.cascadePanels);
  const arrangePanelsSmart = useWorkspaceStore((s) => s.arrangePanelsSmart);
  const ensureSiphonQuartet = useWorkspaceStore((s) => s.ensureSiphonQuartet);
  const tilePanels2 = useWorkspaceStore((s) => s.tilePanels2);
  const restoreAllPanels = useWorkspaceStore((s) => s.restoreAllPanels);
  const minimizeOthers = useWorkspaceStore((s) => s.minimizeOthers);
  const closeMinimizedChrome = useWorkspaceStore((s) => s.closeMinimizedChrome);
  const closeAllPanels = useWorkspaceStore((s) => s.closeAllPanels);
  const atmosphere = useWorkspaceStore((s) => s.atmosphere);
  const setAtmosphere = useWorkspaceStore((s) => s.setAtmosphere);
  const alwaysOnTop = useWorkspaceStore((s) => s.alwaysOnTop);
  const setAlwaysOnTop = useWorkspaceStore((s) => s.setAlwaysOnTop);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [lens, setLens] = useState<LensId>("all");
  const [customTools, setCustomTools] = useState<CustomTool[]>([]);
  const [presets, setPresets] = useState<LaunchPreset[]>([]);
  const [scenes, setScenes] = useState<NamedScene[]>([]);
  const [rituals, setRituals] = useState<RitualPack[]>([]);
  const [recipes, setRecipes] = useState<WorkspaceRecipe[]>([]);
  const [searchResults, setSearchResults] = useState<{ id: string; content: string; conversation_id: string }[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const summon = getMotionPresets(prefersReducedMotion()).summon;
  const glance = getMotionPresets(prefersReducedMotion()).glance;

  useEffect(() => { inputRef.current?.focus(); }, []);

  // P1-5: settings load through a module-level promise cache so every open of
  // the palette is render-only â€” no 6 parallel HTTP round-trips on the hot
  // path. CRUD actions invalidate their key after saving.
  useEffect(() => {
    let mounted = true;
    void cachedSettingValue(TOOL_OVERRIDES_KEY, parseToolOverrides, {})
      .then((v) => { if (mounted) setOverrides(v as Record<string, string>); });
    // Lens is user-facing mode state â€” always read fresh so an external
    // change (Settings/smoke) reflects immediately, not after the TTL.
    void api.getSetting(WORKSPACE_LENS_KEY)
      .then(({ value }) => { if (mounted) setLens(parseWorkspaceLens(value).activeId); })
      .catch(() => {});
    void cachedSettingValue(WORKSPACE_TOOLS_KEY, parseWorkspaceTools, [])
      .then((v) => { if (mounted) setCustomTools(v as CustomTool[]); });
    void cachedSettingValue(WORKSPACE_PRESETS_KEY, (raw) => parsePresetsStore(raw).presets, [])
      .then((v) => { if (mounted) setPresets(v as LaunchPreset[]); });
    void cachedSettingValue(WORKSPACE_SCENES_KEY, (raw) => parseScenesStore(raw).scenes, [])
      .then((v) => { if (mounted) setScenes(v as NamedScene[]); });
    void cachedSettingValue(WORKSPACE_RITUALS_KEY, (raw) => parseRitualsStore(raw).rituals, [])
      .then((v) => { if (mounted) setRituals(v as RitualPack[]); });
    void cachedSettingValue(WORKSPACE_RECIPES_KEY, (raw) => parseRecipesStore(raw).recipes, [])
      .then((v) => { if (mounted) setRecipes(v as WorkspaceRecipe[]); });
    return () => { mounted = false; };
  }, []);

  const cliCmd = (id: string, fallback: string) =>
    effectiveCliCommand(id, fallback, overrides);

  const cliLaunchCommands: Command[] = BUILTIN_CLI_TOOLS.filter((t) => t.id !== "b-shell").map(
    (t) => {
      const builtin = BUILTIN_TOOLS.find((b) => b.id === t.id)!;
      return {
        id: paletteIdForBuiltin(builtin),
        label: `Launch ${t.name}`,
        hint: "CLI",
        icon: <Terminal size={14} />,
        action: () =>
          openPanel("terminal", {
            cmd: cliCmd(t.id, t.target),
            title: t.name,
          }),
        keywords: `${t.name} cli agent ${t.id}`,
      };
    }
  );

  const webLaunchCommands: Command[] = BUILTIN_TOOLS.filter((t) => t.kind === "web").map((t) => ({
    id: paletteIdForBuiltin(t),
    label: `Open ${t.name}`,
    icon: <Globe size={14} />,
    action: () => openPanel("webview", { url: t.target }),
    keywords: `${t.name} web browser chat ${t.id}`,
  }));

  const customLaunchCommands: Command[] = customTools
    .filter((t) => toolMatchesLens(t.kind, lens))
    .map((t) => {
      const isCli = t.kind === "cli";
      return {
        id: paletteIdForCustom(t),
        label: isCli ? `Launch ${t.name}` : `Open ${t.name}`,
        hint: "Custom",
        icon: isCli ? <Terminal size={14} /> : t.kind === "research" ? <BookOpen size={14} /> : <Globe size={14} />,
        action: () => {
          if (isCli) {
            openPanel("terminal", {
              cmd: cliCmd(t.id, t.target),
              title: t.name,
            });
          } else {
            openPanel("webview", { url: t.target });
          }
        },
        keywords: `${t.name} custom ${t.kind} ${t.id} ${t.target}`,
      };
    });

  const persistScenes = useCallback(async (next: NamedScene[]) => {
    await api.saveSetting(
      WORKSPACE_SCENES_KEY,
      serializeScenesStore({ v: 1, scenes: next })
    );
    invalidateCachedSetting(WORKSPACE_SCENES_KEY);
    setScenes(next);
  }, []);

  const persistPresets = useCallback(async (next: LaunchPreset[]) => {
    await api.saveSetting(
      WORKSPACE_PRESETS_KEY,
      serializePresetsStore({ v: 1, presets: next })
    );
    invalidateCachedSetting(WORKSPACE_PRESETS_KEY);
    setPresets(next);
  }, []);

  const runPreset = useCallback(
    (preset: LaunchPreset) => {
      const steps = planPresetLaunch(preset, customTools, overrides);
      steps.forEach((step, i) => {
        window.setTimeout(() => openPanel(step.type, step.meta), i * SOFT_START_STAGGER_MS);
      });
    },
    [customTools, overrides, openPanel]
  );

  const savePreset = useCallback(async () => {
    const name = window.prompt("Save launch preset asâ€¦");
    if (name == null) return;
    const idsRaw = window.prompt(
      "Tool ids (comma-separated catalog or custom ids)\ne.g. b-claude,b-zai,c-123"
    );
    if (idsRaw == null) return;
    const toolIds = idsRaw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    const preset = createLaunchPreset(name, toolIds);
    if (!preset) {
      window.alert("Need a name and at least one tool id.");
      return;
    }
    try {
      const { value } = await api.getSetting(WORKSPACE_PRESETS_KEY);
      const result = upsertPreset(parsePresetsStore(value), preset);
      if (!result.ok) {
        if (result.reason === "max-presets") {
          window.alert(`Preset limit reached (${MAX_PRESETS}).`);
        }
        return;
      }
      await persistPresets(result.store.presets);
    } catch (err) {
      console.warn("[flow] preset save failed", err);
    }
  }, [persistPresets]);

  const removePreset = useCallback(
    async (id: string) => {
      try {
        const { value } = await api.getSetting(WORKSPACE_PRESETS_KEY);
        const result = deletePreset(parsePresetsStore(value), id);
        if (!result.ok) return;
        await persistPresets(result.store.presets);
      } catch (err) {
        console.warn("[flow] preset delete failed", err);
      }
    },
    [persistPresets]
  );

  const toggleSnapPersist = useCallback(() => {
    toggleEdgeSnap();
    const on = useWorkspaceStore.getState().edgeSnapEnabled;
    api
      .saveSetting(WORKSPACE_EDGE_SNAP_KEY, serializeEdgeSnapEnabled(on))
      .catch((err) => console.warn("[flow] edge-snap save failed", err));
  }, [toggleEdgeSnap]);

  const persistAtmosphere = useCallback(
    (next: typeof atmosphere) => {
      setAtmosphere(next);
      invalidateCachedSetting(WORKSPACE_ATMOSPHERE_KEY);
      api
        .saveSetting(WORKSPACE_ATMOSPHERE_KEY, serializeAtmospherePrefs(next))
        .catch((err) => console.warn("[flow] atmosphere save failed", err));
    },
    [setAtmosphere]
  );

  const toggleAlwaysOnTopPersist = useCallback(() => {
    const next = !useWorkspaceStore.getState().alwaysOnTop;
    setAlwaysOnTop(next);
    void applyAlwaysOnTop(next);
    invalidateCachedSetting(WORKSPACE_ALWAYS_ON_TOP_KEY);
    api
      .saveSetting(WORKSPACE_ALWAYS_ON_TOP_KEY, serializeAlwaysOnTop(next))
      .catch((err) => console.warn("[flow] always-on-top save failed", err));
  }, [setAlwaysOnTop]);

  const pickAtmosphereMp4 = useCallback(async () => {
    try {
      const selected = await open({
        multiple: true,
        filters: [{ name: "Video", extensions: ["mp4"] }],
      });
      if (selected == null) return;
      const cur = useWorkspaceStore.getState().atmosphere;
      const paths = Array.isArray(selected) ? selected : [selected];
      const added = paths
        .map((p) => (typeof p === "string" ? p : String(p)))
        .filter((p) => !activePlaylistTracks(cur).includes(p));
      if (added.length === 0) return;
      if (cur.playlistName) {
        persistAtmosphere(addToAtmospherePlaylist(cur, cur.playlistName, added));
      } else {
        const tracks = activePlaylistTracks(cur);
        const playlist = [...tracks, ...added];
        persistAtmosphere({
          ...cur,
          playlist,
          playlistIndex: tracks.length,
          path: cur.path ?? added[0],
          enabled: true,
        });
      }
    } catch (err) {
      console.warn("[flow] atmosphere pick failed", err);
    }
  }, [persistAtmosphere]);

  /** Pick a folder and add every allowed video inside as a new named playlist. */
  const pickAtmosphereFolder = useCallback(async () => {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (selected == null) return;
      const dir = typeof selected === "string" ? selected : String(selected);
      const paths = await invoke<string[]>("cmd_list_media_dir", { dir });
      if (!paths || paths.length === 0) return;
      const cur = useWorkspaceStore.getState().atmosphere;
      const name = dir.split(/[\\/]/).filter(Boolean).pop() || "folder";
      persistAtmosphere({ ...addToAtmospherePlaylist(cur, name, paths), enabled: true });
    } catch (err) {
      console.warn("[flow] atmosphere folder pick failed", err);
    }
  }, [persistAtmosphere]);

  const saveScene = useCallback(async () => {
    const name = window.prompt("Save scene asâ€¦");
    if (name == null) return;
    const scene = createNamedScene(
      name,
      useWorkspaceStore.getState().toLayoutSnapshot()
    );
    if (!scene) return;
    try {
      const { value } = await api.getSetting(WORKSPACE_SCENES_KEY);
      const result = upsertScene(parseScenesStore(value), scene);
      if (!result.ok) {
        if (result.reason === "max-scenes") {
          window.alert(`Scene limit reached (${MAX_SCENES}). Delete one in Settings.`);
        }
        return;
      }
      await persistScenes(result.store.scenes);
    } catch (err) {
      console.warn("[flow] scene save failed", err);
    }
  }, [persistScenes]);

  const recallScene = useCallback(
    (scene: NamedScene) => {
      // Replace live layout â€” ends current PTY/webview sessions (documented ceiling).
      if (!confirmSceneRecall(scene.name)) return;
      hydrateLayout(applySceneLayout(scene));
    },
    [hydrateLayout]
  );

  const removeScene = useCallback(
    async (id: string) => {
      try {
        const { value } = await api.getSetting(WORKSPACE_SCENES_KEY);
        const result = deleteScene(parseScenesStore(value), id);
        if (!result.ok) return;
        await persistScenes(result.store.scenes);
      } catch (err) {
        console.warn("[flow] scene delete failed", err);
      }
    },
    [persistScenes]
  );

  const persistRituals = useCallback(async (next: RitualPack[]) => {
    await api.saveSetting(
      WORKSPACE_RITUALS_KEY,
      serializeRitualsStore({ v: 1, rituals: next })
    );
    invalidateCachedSetting(WORKSPACE_RITUALS_KEY);
    setRituals(next);
  }, []);

  const runRitual = useCallback(
    async (ritual: RitualPack) => {
      let scenesStore = { v: 1 as const, scenes };
      let presetsStore = { v: 1 as const, presets };
      let customs = customTools;
      let ovr = overrides;
      try {
        const [sc, pr, toolsRaw, ovrRaw] = await Promise.all([
          api.getSetting(WORKSPACE_SCENES_KEY),
          api.getSetting(WORKSPACE_PRESETS_KEY),
          api.getSetting(WORKSPACE_TOOLS_KEY),
          api.getSetting(TOOL_OVERRIDES_KEY),
        ]);
        scenesStore = parseScenesStore(sc.value);
        presetsStore = parsePresetsStore(pr.value);
        customs = parseWorkspaceTools(toolsRaw.value);
        ovr = parseToolOverrides(ovrRaw.value);
      } catch {
        /* use in-memory */
      }

      const pre = planRitualRun(
        ritual,
        scenesStore,
        presetsStore,
        [],
        customs,
        ovr
      );
      if (!pre.ok) {
        window.alert(
          `Ritual "${ritual.name}" is broken: missing ${
            pre.reason === "missing-scene" ? "scene" : "preset"
          }.`
        );
        return;
      }

      if (!confirmSceneRecall(ritual.name)) return;

      hydrateLayout(applySceneLayout(pre.scene));
      const panels = useWorkspaceStore.getState().panels;
      const planned = planRitualRun(
        ritual,
        scenesStore,
        presetsStore,
        panels,
        customs,
        ovr
      );
      if (!planned.ok) {
        window.alert(
          `Ritual "${ritual.name}" is broken: missing ${
            planned.reason === "missing-scene" ? "scene" : "preset"
          }.`
        );
        return;
      }
      planned.steps.forEach((step, i) => {
        window.setTimeout(
          () => openPanel(step.type, step.meta),
          i * SOFT_START_STAGGER_MS
        );
      });
    },
    [scenes, presets, customTools, overrides, hydrateLayout, openPanel]
  );

  const saveRitual = useCallback(async () => {
    const name = window.prompt("Save ritual asâ€¦");
    if (name == null) return;
    if (scenes.length === 0 || presets.length === 0) {
      window.alert("Need at least one named scene and one launch preset.");
      return;
    }
    const sceneList = scenes.map((s, i) => `${i + 1}. ${s.name} (${s.id})`).join("\n");
    const scenePick = window.prompt(`Scene number or id:\n${sceneList}`);
    if (scenePick == null) return;
    const scene =
      scenes.find((s) => s.id === scenePick.trim()) ??
      scenes[Number(scenePick.trim()) - 1];
    const presetList = presets
      .map((p, i) => `${i + 1}. ${p.name} (${p.id})`)
      .join("\n");
    const presetPick = window.prompt(`Preset number or id:\n${presetList}`);
    if (presetPick == null) return;
    const preset =
      presets.find((p) => p.id === presetPick.trim()) ??
      presets[Number(presetPick.trim()) - 1];
    if (!scene || !preset) {
      window.alert("Invalid scene or preset pick.");
      return;
    }
    const ritual = createRitualPack(name, scene.id, preset.id);
    if (!ritual) {
      window.alert("Need a name, scene, and preset.");
      return;
    }
    try {
      const { value } = await api.getSetting(WORKSPACE_RITUALS_KEY);
      const result = upsertRitual(parseRitualsStore(value), ritual);
      if (!result.ok) {
        if (result.reason === "max-rituals") {
          window.alert(`Ritual limit reached (${MAX_RITUALS}).`);
        }
        return;
      }
      await persistRituals(result.store.rituals);
    } catch (err) {
      console.warn("[flow] ritual save failed", err);
    }
  }, [scenes, presets, persistRituals]);

  const removeRitual = useCallback(
    async (id: string) => {
      try {
        const { value } = await api.getSetting(WORKSPACE_RITUALS_KEY);
        const result = deleteRitual(parseRitualsStore(value), id);
        if (!result.ok) return;
        await persistRituals(result.store.rituals);
      } catch (err) {
        console.warn("[flow] ritual delete failed", err);
      }
    },
    [persistRituals]
  );

  const runRecipeFromPalette = useCallback(
    async (recipe: WorkspaceRecipe) => {
      try {
        const [{ value: toolsRaw }, { value: ovrRaw }] = await Promise.all([
          api.getSetting(WORKSPACE_TOOLS_KEY),
          api.getSetting(TOOL_OVERRIDES_KEY),
        ]);
        const customs = parseWorkspaceTools(toolsRaw);
        const overrides = parseToolOverrides(ovrRaw);
        const panels = useWorkspaceStore.getState().panels;
        const plan = planRecipeRun(recipe, panels, customs, overrides);
        if (!plan.ok) {
          window.alert(`Recipe "${recipe.name}" has no layout or tools.`);
          return;
        }
        if (plan.layout) hydrateLayout(plan.layout);
        plan.steps.forEach((step, i) => {
          window.setTimeout(() => openPanel(step.type, step.meta), i * SOFT_START_STAGGER_MS);
        });
      } catch (err) {
        console.warn("[flow] recipe run failed", err);
      }
    },
    [hydrateLayout, openPanel]
  );
  const commands: Command[] = useMemo(() => [
    { id: "session-state", label: restored ? "Session: restored workspace" : "Session: fresh boot", hint: restored ? "Saved layout loaded" : "No saved layout", icon: <Eye size={14} />, action: () => {}, keywords: "session boot restore cold fresh workspace" },
    { id: "launcher", label: "Open Command Deck", hint: "All tools", icon: <Rocket size={14} />, action: () => openPanel("launcher"), keywords: "launcher deck tools home hub unified" },
    { id: "task-space", label: "New Task", hint: "Create a task workspace", icon: <PanelsTopLeft size={14} />, action: () => openPanel("task", { title: "Task Space" }), keywords: "task tasks workspace branch create new" },
    { id: "terminal", label: "Open Terminal", hint: "Bare shell", icon: <Terminal size={14} />, action: () => openPanel("terminal"), keywords: "terminal shell cli" },
    ...cliLaunchCommands,
    { id: "chat", label: "Open API Chat", hint: "AI conversation", icon: <MessageSquare size={14} />, action: () => openPanel("chat"), keywords: "chat ai ask talk conversation" },
    { id: "chat-deepseek", label: "Chat with DeepSeek", icon: <Zap size={14} />, action: () => openPanel("chat", { model: "deepseek-chat" }), keywords: "deepseek chat ai" },
    { id: "chat-claude", label: "Chat with Claude", icon: <Zap size={14} />, action: () => openPanel("chat", { model: "claude-sonnet-4-20250514" }), keywords: "claude anthropic chat ai" },
    { id: "chat-gpt", label: "Chat with GPT-4o", icon: <Zap size={14} />, action: () => openPanel("chat", { model: "gpt-4o" }), keywords: "gpt openai chat ai" },
    ...webLaunchCommands,
    ...customLaunchCommands,
    { id: "research", label: "Open Research", hint: "Quick links", icon: <BookOpen size={14} />, action: () => openPanel("research"), keywords: "research bookmarks links articles" },
    { id: "mission", label: "Mission Control", hint: "Amina live feed + project portfolio", icon: <Radar size={14} />, action: () => openPanel("mission"), keywords: "mission control amina ai os narrator live feed activity health monitor portfolio projects vram" },
    { id: "settings", label: "Settings", hint: "API keys", icon: <Settings size={14} />, action: () => openPanel("settings"), keywords: "settings api keys config providers" },
    { id: "check-updates", label: "Check for updates", hint: "About / updates", icon: <RefreshCw size={14} />, action: () => openPanel("settings"), keywords: "update updates check upgrade version about" },
    { id: "cascade", label: "Tile 2Ã—2", hint: "Quadrant layout", icon: <LayoutGrid size={14} />, action: () => cascadePanels(), keywords: "tile 2x2 cascade layout arrange stack quadrants four grid" },
    { id: "arrange", label: "Auto-arrange panels", hint: "Smart sort for the current count", icon: <LayoutGrid size={14} />, action: () => arrangePanelsSmart(), keywords: "auto arrange sort smart layout tidy organize grid" },
    {
      id: "siphon-quartet",
      label: "Siphon Quartet",
      hint: "4 coding stack",
      icon: <Layers size={14} />,
      action: () => ensureSiphonQuartet(),
      keywords: "cascade siphon agents coding tabs quartet stack ghost",
    },
    { id: "tile", label: "Tile panels 2-up", hint: "Layout", icon: <Columns2 size={14} />, action: () => tilePanels2(), keywords: "tile layout grid two columns" },
    { id: "restore-all", label: "Restore all panels", hint: "Layout", icon: <Maximize2 size={14} />, action: () => restoreAllPanels(), keywords: "restore all unminimize" },
    { id: "minimize-others", label: "Minimize others", hint: "Layout", icon: <Minimize2 size={14} />, action: () => minimizeOthers(), keywords: "minimize others focus only" },
    {
      id: "close-minimized-chrome",
      label: "Dismiss minimized chrome",
      hint: "Deck / Settings / Research",
      icon: <PanelTopClose size={14} />,
      action: () => closeMinimizedChrome(),
      keywords: "dismiss chrome dock brand empty launcher settings research clear pills",
    },
    {
      id: "close-all-panels",
      label: "Close all panels (ends sessions)",
      hint: "Kills PTY / webview",
      icon: <XCircle size={14} />,
      action: () => closeAllPanels(),
      keywords: "close all panels clear workspace ends sessions kill pty webview brand empty",
    },
    { id: "focus", label: "Focus Mode", hint: "Ctrl+Shift+F", icon: <Eye size={14} />, action: () => toggleFocusMode(), keywords: "focus zen calm hide" },
    { id: "theater", label: "Ambient Theater", hint: "Ctrl+Shift+T", icon: <Aperture size={14} />, action: () => toggleTheaterMode(), keywords: "theater ambient spotlight dim cinema" },
    {
      id: "boardroom",
      label: "Open the Boardroom",
      hint: "Work to judge and earlier answers",
      icon: <Presentation size={14} />,
      action: () => { useBoardroomStore.getState().open(); },
      keywords: "boardroom present slides answers judge decide review agents",
    },
    {
      id: "radar-jump",
      label: "Jump to agent that needs you",
      hint: "Ctrl+Shift+J",
      icon: <Radar size={14} />,
      action: () => { jumpToNextAlert(); },
      keywords: "radar agent needs attention waiting error finished alert jump",
    },
    {
      id: "stage-mode",
      label: "Cinematic",
      hint: "Ctrl+Shift+S",
      icon: <Clapperboard size={14} />,
      action: () => toggleStageMode(),
      keywords: "cinematic stage theater island scale letterbox immersion focus",
    },
    {
      id: "edge-snap",
      label: edgeSnapEnabled ? "Snap to edges: On" : "Snap to edges: Off",
      hint: "Ultrawide magnets",
      icon: <Magnet size={14} />,
      action: () => toggleSnapPersist(),
      keywords: "snap edges half third ultrawide magnet dock tile",
    },
    {
      id: "always-on-top",
      label: alwaysOnTop ? "Always on top: On" : "Always on top: Off",
      hint: "Ctrl+Shift+A",
      icon: <Pin size={14} />,
      action: () => toggleAlwaysOnTopPersist(),
      keywords: "always on top pin overlay window sticky",
    },
    {
      id: "window-minimize",
      label: "Minimize window",
      hint: "Frameless",
      icon: <Minimize2 size={14} />,
      action: () => { void minimizeMainWindow(); },
      keywords: "minimize window frameless overlay",
    },
    {
      id: "window-close",
      label: "Close window",
      hint: "Quit Flow",
      icon: <XCircle size={14} />,
      action: () => { void closeMainWindow(); },
      keywords: "close window quit exit frameless",
    },
    {
      id: "atmosphere-toggle",
      label: atmosphere.enabled ? "Atmosphere video: On" : "Atmosphere video: Off",
      hint: "Background MP4",
      icon: <Film size={14} />,
      action: () => {
        const cur = useWorkspaceStore.getState().atmosphere;
        persistAtmosphere({ ...cur, enabled: !cur.enabled });
      },
      keywords: "atmosphere video background mp4 ambient overlay",
    },
    {
      id: "atmosphere-pick",
      label: "Add atmosphere videos…",
      hint: "Local files",
      icon: <Film size={14} />,
      action: () => { void pickAtmosphereMp4(); },
      keywords: "atmosphere pick choose add video mp4 file dialog playlist",
    },
    {
      id: "atmosphere-pick-folder",
      label: "Add folder as playlist…",
      hint: "Named playlist from folder",
      icon: <Folder size={14} />,
      action: () => { void pickAtmosphereFolder(); },
      keywords: "atmosphere folder directory playlist add videos scan",
    },
    {
      id: "atmosphere-clear",
      label: "Clear atmosphere video",
      hint: "Remove playlist",
      icon: <VolumeX size={14} />,
      action: () => {
        const cur = useWorkspaceStore.getState().atmosphere;
        persistAtmosphere({
          ...cur,
          path: null,
          playlist: [],
          playlistIndex: 0,
          playlistName: "",
          playlists: {},
          enabled: false,
        });
      },
      keywords: "atmosphere clear remove video path playlist",
    },
    {
      id: "atmosphere-veil",
      label: atmosphere.veilEmbeds ? "Cinema veil: On" : "Cinema veil: Off",
      hint: "Web embeds",
      icon: <Film size={14} />,
      action: () => {
        const cur = useWorkspaceStore.getState().atmosphere;
        persistAtmosphere({ ...cur, veilEmbeds: !cur.veilEmbeds });
      },
      keywords: "cinema veil embed atmosphere video hwnd",
    },
    { id: "glance", label: "Glance", hint: "Overview", icon: <Search size={14} />, action: () => toggleGlance(), keywords: "glance overview panels" },
    {
      id: "scene-save",
      label: "Save sceneâ€¦",
      hint: "Named layout",
      icon: <Clapperboard size={14} />,
      action: () => { void saveScene(); },
      keywords: "scene save snapshot named layout workspace",
    },
    {
      id: "preset-save",
      label: "Save launch presetâ€¦",
      hint: "Catalog ids",
      icon: <Layers size={14} />,
      action: () => { void savePreset(); },
      keywords: "preset save launch profile tools catalog",
    },
    ...recipes.map((r) => ({
      id: `recipe-run-${r.id}`,
      label: `Run recipe: ${r.name}`,
      hint: `${r.toolIds.length} tools${r.layout ? " + layout" : ""}`,
      icon: <Layers size={14} />,
      action: () => { void runRecipeFromPalette(r); },
      keywords: `recipe run ${r.name.toLowerCase()}`,
    })),
    ...presets.map((p) => ({
      id: `preset-run-${p.id}`,
      label: `Run preset: ${p.name}`,
      hint: `${p.toolIds.length} tools`,
      icon: <Layers size={14} />,
      action: () => runPreset(p),
      keywords: `preset run launch ${p.name.toLowerCase()} ${p.toolIds.join(" ")}`,
    })),
    ...presets.map((p) => ({
      id: `preset-delete-${p.id}`,
      label: `Delete preset: ${p.name}`,
      hint: "Settings kv",
      icon: <XCircle size={14} />,
      action: () => { void removePreset(p.id); },
      keywords: `preset delete remove ${p.name.toLowerCase()}`,
    })),
    ...scenes.map((s) => ({
      id: `scene-recall-${s.id}`,
      label: `Recall scene: ${s.name}`,
      hint: "Replaces layout",
      icon: <Clapperboard size={14} />,
      action: () => recallScene(s),
      keywords: `scene recall restore ${s.name.toLowerCase()}`,
    })),
    ...scenes.map((s) => ({
      id: `scene-delete-${s.id}`,
      label: `Delete scene: ${s.name}`,
      hint: "Settings kv",
      icon: <XCircle size={14} />,
      action: () => { void removeScene(s.id); },
      keywords: `scene delete remove ${s.name.toLowerCase()}`,
    })),
    {
      id: "ritual-save",
      label: "Save ritualâ€¦",
      hint: "Scene + preset",
      icon: <Rocket size={14} />,
      action: () => { void saveRitual(); },
      keywords: "ritual pack save scene preset",
    },
    ...rituals.map((r) => ({
      id: `ritual-run-${r.id}`,
      label: `Run ritual: ${r.name}`,
      hint: "Confirm â†’ scene â†’ missing tools",
      icon: <Rocket size={14} />,
      action: () => { void runRitual(r); },
      keywords: `ritual run pack ${r.name}`,
    })),
    ...rituals.map((r) => ({
      id: `ritual-delete-${r.id}`,
      label: `Delete ritual: ${r.name}`,
      hint: "Remove pack",
      icon: <XCircle size={14} />,
      action: () => { void removeRitual(r.id); },
      keywords: `ritual delete ${r.name}`,
    })),
  ], [
    cliLaunchCommands, webLaunchCommands, customLaunchCommands,
    lens, cascadePanels, ensureSiphonQuartet, tilePanels2,
    restoreAllPanels, minimizeOthers, closeMinimizedChrome, closeAllPanels,
    toggleFocusMode, toggleTheaterMode, toggleStageMode, toggleSnapPersist,
    toggleAlwaysOnTopPersist, persistAtmosphere, pickAtmosphereMp4,
    toggleGlance, saveScene, savePreset, presets, runPreset, removePreset,
    scenes, recallScene, removeScene, saveRitual, runRitual, rituals, removeRitual,
    recipes, runRecipeFromPalette,
    edgeSnapEnabled, alwaysOnTop, atmosphere, openPanel,
  ]);

  const lensFiltered = useMemo(
    () => commands.filter((c) => paletteCommandMatchesLens(c.id, lens)),
    [commands, lens]
  );
  // Scored fuzzy filter (replaces substring-only): exact > prefix > word
  // prefix > subsequence > keyword, stable by original order on ties.
  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return lensFiltered;
    return rankByScore(lensFiltered, (c) =>
      scoreCommand(q, c.label, c.keywords)
    );
  }, [lensFiltered, query]);

  // Universal search: ">term" queries the FTS5 chat index (Phase 4).
  useEffect(() => {
    let cancelled = false;
    const q = query.trim();
    if (!q.startsWith(">")) { setSearchResults([]); return; }
    const term = q.slice(1).trim();
    if (!term) { setSearchResults([]); return; }
    const t = setTimeout(() => {
      void api.searchMessages(term).then(({ results }) => {
        if (!cancelled) setSearchResults(results);
      }).catch(() => { if (!cancelled) setSearchResults([]); });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query]);

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSelected((i) => Math.min(i + 1, filtered.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSelected((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" && filtered[selected]) { filtered[selected].action(); setCommandPalette(false); }
    else if (e.key === "Escape") { setCommandPalette(false); }
  };

  // z-[9999]: overlays must stay above FloatingPanel. Panel nextZ is unbounded;
  // WorkspaceCanvas also uses isolate so panel z cannot escape that layer.
  return (
    <motion.div
      initial={glance.initial}
      animate={glance.animate}
      exit={glance.exit}
      transition={glance.transition}
      className="fixed inset-0 z-[9999] flex items-start justify-center pt-[15vh]"
      data-flow-overlay="command-palette"
      onClick={() => setCommandPalette(false)}
    >
      <motion.div
        initial={summon.initial}
        animate={summon.animate}
        exit={summon.exit}
        transition={summon.transition}
        className="w-full max-w-md overflow-hidden rounded-xl panel-shadow"
        style={{ background: "rgba(13,13,19,0.94)", backdropFilter: "blur(24px)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Input */}
        <div className="flex items-center gap-3 px-4 py-3">
          <Search size={15} className="text-[var(--fg-faint)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSelected(0); }}
            onKeyDown={handleKey}
            placeholder="Type a command... or >search messages"
            className="flex-1 bg-transparent text-[13px] text-[var(--fg)] placeholder:text-[var(--fg-faint)] focus:outline-none focus-visible:outline-none"
          />
          <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[var(--fg-faint)]">esc</kbd>
        </div>

        {/* Results */}
        <div className="max-h-72 overflow-y-auto scrollbar-ghost border-t border-[var(--line)] p-1.5">
          {query.trim().startsWith(">") ? (
            searchResults.length === 0 ? (
              <p className="px-3 py-6 text-center text-[11px] text-[var(--fg-faint)]">No message matches</p>
            ) : (
              searchResults.map((r) => (
                <button
                  key={r.id}
                  onClick={() => { openPanel("chat", { conversationId: r.conversation_id }); setCommandPalette(false); }}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-white/[0.06]"
                >
                  <Search size={14} className="text-[var(--fg-faint)]" />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--fg-muted)]">{r.content}</span>
                </button>
              ))
            )
          ) : filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-[11px] text-[var(--fg-faint)]">No matches</p>
          ) : (
            filtered.map((cmd, i) => (
              <PaletteRow
                key={cmd.id}
                cmd={cmd}
                selected={i === selected}
                onHover={() => { if (i !== selected) setSelected(i); }}
                onPick={() => { cmd.action(); setCommandPalette(false); }}
              />
            ))
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
