import { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Key, Check, Loader2, Folder, Terminal, Clapperboard, Trash2, Pencil, Film, Layers, Rocket } from "lucide-react";
import { api, invalidateCachedSetting } from "@/lib/api";
import {
  TOOL_OVERRIDES_KEY,
  BUILTIN_CLI_TOOLS,
  parseToolOverrides,
  effectiveCliCommand,
  applyCliOverride,
  firstPathToken,
} from "@/lib/tool-overrides";
import {
  WORKSPACE_SCENES_KEY,
  MAX_SCENES,
  type NamedScene,
  applySceneLayout,
  confirmSceneRecall,
  createNamedScene,
  deleteScene,
  parseScenesStore,
  renameScene,
  serializeScenesStore,
  upsertScene,
} from "@/lib/workspace-scenes";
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
  WORKSPACE_TOOLS_KEY,
  parseWorkspaceTools,
} from "@/lib/workspace-tools";
import { SOFT_START_STAGGER_MS } from "@/lib/workspace-lens";
import {
  WORKSPACE_ATMOSPHERE_KEY,
  ATMOSPHERE_OPACITY_MAX,
  ATMOSPHERE_OPACITY_MIN,
  activePlaylistTracks,
  addToAtmospherePlaylist,
  namedPlaylistEntries,
  selectAtmospherePlaylist,
  serializeAtmospherePrefs,
  type AtmospherePrefs,
} from "@/lib/workspace-atmosphere";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { RecipeManager } from "@/components/RecipeManager";
import { AboutPanel } from "@/components/AboutPanel";
import { PhoneAccessSection } from "@/components/panels/PhoneAccessSection";
import { loadSettingsState, probeCliPaths } from "@/lib/settings-load";

const PROVIDERS = [
  { id: "openai", name: "OpenAI", env: "OPENAI_API_KEY", models: "GPT-4o, GPT-4o Mini" },
  { id: "anthropic", name: "Anthropic", env: "ANTHROPIC_API_KEY", models: "Claude Sonnet 4, Haiku" },
  { id: "deepseek", name: "DeepSeek", env: "DEEPSEEK_API_KEY", models: "DeepSeek V3, R1" },
];

type Status = "empty" | "saved" | "saving";
type KeyState = { draft: string; isSet: boolean; status: Status };
type PathStatus = "checking" | "found" | "missing" | "skipped";

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function SettingsPanelContent() {
  const hydrateLayout = useWorkspaceStore((s) => s.hydrateLayout);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const toLayoutSnapshot = useWorkspaceStore((s) => s.toLayoutSnapshot);
  const atmosphere = useWorkspaceStore((s) => s.atmosphere);
  const setAtmosphere = useWorkspaceStore((s) => s.setAtmosphere);
  // Keys are write-only: the backend reports whether one is stored, never the
  // value, so `draft` is always a fresh entry that replaces what is on disk.
  const [keys, setKeys] = useState<Record<string, KeyState>>(() => {
    const initial: Record<string, KeyState> = {};
    PROVIDERS.forEach((p) => { initial[p.id] = { draft: "", isSet: false, status: "empty" }; });
    return initial;
  });
  const [loading, setLoading] = useState(true);
  const [cwd, setCwd] = useState("");
  const [cwdStatus, setCwdStatus] = useState<Status>("empty");
  const [cliRows, setCliRows] = useState<
    { id: string; name: string; cmd: string; pathStatus: PathStatus; resolved?: string }[]
  >([]);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [editingCliId, setEditingCliId] = useState<string | null>(null);
  const [editCliVal, setEditCliVal] = useState("");
  const [cliSaveStatus, setCliSaveStatus] = useState<Status>("empty");
  const [scenes, setScenes] = useState<NamedScene[]>([]);
  const [presets, setPresets] = useState<LaunchPreset[]>([]);
  const [presetName, setPresetName] = useState("");
  const [presetIds, setPresetIds] = useState("");
  const [presetBusy, setPresetBusy] = useState(false);
  const [rituals, setRituals] = useState<RitualPack[]>([]);
  const [ritualName, setRitualName] = useState("");
  const [ritualSceneId, setRitualSceneId] = useState("");
  const [ritualPresetId, setRitualPresetId] = useState("");
  const [ritualBusy, setRitualBusy] = useState(false);
  const [sceneDraft, setSceneDraft] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  const [sceneBusy, setSceneBusy] = useState(false);

  // Load existing keys from the backend settings table on mount.
  // All loads + probes fire in PARALLEL — the first-open freeze was a serial
  // await chain (9 settings round-trips + 8 sync `where.exe` IPC spawns).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const state = await loadSettingsState(api);

      if (!cancelled) {
        setKeys(Object.fromEntries(
          Object.entries(state.providerKeys).map(([id, k]) => [
            id,
            { draft: "", isSet: k.isSet, status: k.status },
          ])
        ));
        setCwd(state.cwd);
        setCwdStatus(state.cwd ? "saved" : "empty");
        setOverrides(state.overrides);
        setCliRows(state.cliRows);
        setScenes(state.scenes);
        setPresets(state.presets);
        setRituals(state.rituals);
        setLoading(false);
      }

      // PATH probe (Tauri only) — soft UI, never blocks Settings.
      if (!cancelled && IS_TAURI) {
        const probed = await probeCliPaths(
          { which: (bin) => invoke<string | null>("cmd_which", { bin }) },
          state.cliRows
        );
        if (!cancelled) {
          setCliRows(
            state.cliRows.map((row) => {
              const hit = probed[row.id];
              if (hit === "skipped") return { ...row, pathStatus: "skipped" as PathStatus };
              return {
                ...row,
                pathStatus: (hit ? "found" : "missing") as PathStatus,
                resolved: hit ?? undefined,
              };
            })
          );
        }
      } else if (!cancelled) {
        setCliRows(state.cliRows.map((r) => ({ ...r, pathStatus: "skipped" as PathStatus })));
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const reprobeCliRows = async (
    rows: { id: string; name: string; cmd: string; pathStatus: PathStatus; resolved?: string }[]
  ) => {
    if (!IS_TAURI) {
      setCliRows(rows.map((r) => ({ ...r, pathStatus: "skipped" as PathStatus })));
      return;
    }
    const probed = await Promise.all(
      rows.map(async (row) => {
        const token = firstPathToken(row.cmd);
        if (!token) return { ...row, pathStatus: "skipped" as PathStatus };
        try {
          const path = await invoke<string | null>("cmd_which", { bin: token });
          return {
            ...row,
            pathStatus: (path ? "found" : "missing") as PathStatus,
            resolved: path ?? undefined,
          };
        } catch {
          return { ...row, pathStatus: "missing" as PathStatus };
        }
      })
    );
    setCliRows(probed);
  };

  const startCliEdit = (id: string, cmd: string) => {
    setEditingCliId(id);
    setEditCliVal(cmd);
    setCliSaveStatus("empty");
  };

  const saveCliOverride = async (id: string) => {
    const builtin = BUILTIN_CLI_TOOLS.find((t) => t.id === id);
    if (!builtin) return;
    const next = applyCliOverride(overrides, id, editCliVal, builtin.target);
    setCliSaveStatus("saving");
    try {
      await api.saveSetting(TOOL_OVERRIDES_KEY, JSON.stringify(next));
      invalidateCachedSetting(TOOL_OVERRIDES_KEY);
      setOverrides(next);
      const rows = BUILTIN_CLI_TOOLS.map((t) => ({
        id: t.id,
        name: t.name,
        cmd: effectiveCliCommand(t.id, t.target, next),
        pathStatus: "checking" as PathStatus,
      }));
      setCliRows(rows);
      setEditingCliId(null);
      setEditCliVal("");
      setCliSaveStatus("saved");
      await reprobeCliRows(rows);
    } catch {
      setCliSaveStatus("empty");
    }
  };

  const saveKey = async (id: string, value: string) => {
    setKeys((prev) => ({ ...prev, [id]: { draft: value, isSet: prev[id]?.isSet ?? false, status: "saving" } }));
    try {
      await api.saveSetting(`provider-key-${id}`, value);
      // Clear the draft on success so the plaintext key stops living in the DOM.
      setKeys((prev) => ({ ...prev, [id]: { draft: "", isSet: true, status: "saved" } }));
    } catch {
      setKeys((prev) => ({ ...prev, [id]: { draft: value, isSet: prev[id]?.isSet ?? false, status: "empty" } }));
    }
  };

  const saveCwd = async (value: string) => {
    setCwdStatus("saving");
    try {
      await api.saveSetting("terminal-cwd", value.trim());
      setCwdStatus("saved");
    } catch {
      setCwdStatus("empty");
    }
  };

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

  const runLaunchPreset = useCallback(
    async (preset: LaunchPreset) => {
      let customs = parseWorkspaceTools(null);
      let ovr = overrides;
      try {
        const [{ value: toolsRaw }, { value: ovrRaw }] = await Promise.all([
          api.getSetting(WORKSPACE_TOOLS_KEY),
          api.getSetting(TOOL_OVERRIDES_KEY),
        ]);
        customs = parseWorkspaceTools(toolsRaw);
        ovr = parseToolOverrides(ovrRaw);
      } catch {
        /* use in-memory overrides */
      }
      const steps = planPresetLaunch(preset, customs, ovr);
      steps.forEach((step, i) => {
        window.setTimeout(() => openPanel(step.type, step.meta), i * SOFT_START_STAGGER_MS);
      });
    },
    [openPanel, overrides]
  );

  const saveLaunchPreset = async () => {
    const toolIds = presetIds.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    const preset = createLaunchPreset(presetName, toolIds);
    if (!preset) return;
    setPresetBusy(true);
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
      setPresetName("");
      setPresetIds("");
    } catch (err) {
      console.warn("[flow] preset save failed", err);
    } finally {
      setPresetBusy(false);
    }
  };

  const removeLaunchPreset = async (id: string) => {
    setPresetBusy(true);
    try {
      const { value } = await api.getSetting(WORKSPACE_PRESETS_KEY);
      const result = deletePreset(parsePresetsStore(value), id);
      if (!result.ok) return;
      await persistPresets(result.store.presets);
    } catch (err) {
      console.warn("[flow] preset delete failed", err);
    } finally {
      setPresetBusy(false);
    }
  };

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
      let customs = parseWorkspaceTools(null);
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
    [scenes, presets, overrides, hydrateLayout, openPanel]
  );

  const saveRitualPack = async () => {
    const ritual = createRitualPack(ritualName, ritualSceneId, ritualPresetId);
    if (!ritual) return;
    setRitualBusy(true);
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
      setRitualName("");
      setRitualSceneId("");
      setRitualPresetId("");
    } catch (err) {
      console.warn("[flow] ritual save failed", err);
    } finally {
      setRitualBusy(false);
    }
  };

  const removeRitual = async (id: string) => {
    setRitualBusy(true);
    try {
      const { value } = await api.getSetting(WORKSPACE_RITUALS_KEY);
      const result = deleteRitual(parseRitualsStore(value), id);
      if (!result.ok) return;
      await persistRituals(result.store.rituals);
    } catch (err) {
      console.warn("[flow] ritual delete failed", err);
    } finally {
      setRitualBusy(false);
    }
  };

  const persistAtmosphere = useCallback(
    (next: AtmospherePrefs) => {
      setAtmosphere(next);
      api
        .saveSetting(WORKSPACE_ATMOSPHERE_KEY, serializeAtmospherePrefs(next))
        .catch((err) => console.warn("[flow] atmosphere save failed", err));
    },
    [setAtmosphere]
  );

  const pickAtmosphereFile = async () => {
    try {
      const selected = await open({
        multiple: true,
        filters: [{ name: "Video", extensions: ["mp4"] }],
      });
      if (selected == null) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      const newPaths = paths.map((p) => (typeof p === "string" ? p : String(p)));
      const tracks = activePlaylistTracks(atmosphere);
      const added = newPaths.filter((p) => !tracks.includes(p));
      if (added.length === 0) return;
      // Append to the active playlist — named playlists also update the map.
      if (atmosphere.playlistName) {
        persistAtmosphere(addToAtmospherePlaylist(atmosphere, atmosphere.playlistName, added));
      } else {
        const playlist = [...tracks, ...added];
        persistAtmosphere({
          ...atmosphere,
          playlist,
          playlistIndex: tracks.length,
          path: atmosphere.path ?? added[0],
          enabled: true,
        });
      }
    } catch (err) {
      console.warn("[flow] atmosphere pick failed", err);
    }
  };

  /** Pick a folder and add every allowed video inside as a new named playlist. */
  const pickAtmosphereFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
      });
      if (selected == null) return;
      const dir = typeof selected === "string" ? selected : String(selected);
      const paths = await invoke<string[]>("cmd_list_media_dir", { dir });
      if (!paths || paths.length === 0) return;
      const name = dir.split(/[\\/]/).filter(Boolean).pop() || "folder";
      const next = addToAtmospherePlaylist(atmosphere, name, paths);
      persistAtmosphere({ ...next, enabled: true });
    } catch (err) {
      console.warn("[flow] atmosphere folder pick failed", err);
    }
  };

  const selectPlaylist = (name: string) => {
    persistAtmosphere(selectAtmospherePlaylist(atmosphere, name));
  };

  const saveCurrentAsScene = async () => {
    const scene = createNamedScene(sceneDraft, toLayoutSnapshot());
    if (!scene) return;
    setSceneBusy(true);
    try {
      const { value } = await api.getSetting(WORKSPACE_SCENES_KEY);
      const result = upsertScene(parseScenesStore(value), scene);
      if (!result.ok) {
        if (result.reason === "max-scenes") {
          window.alert(`Scene limit reached (${MAX_SCENES}).`);
        }
        return;
      }
      await persistScenes(result.store.scenes);
      setSceneDraft("");
    } catch (err) {
      console.warn("[flow] scene save failed", err);
    } finally {
      setSceneBusy(false);
    }
  };

  const recallNamedScene = (scene: NamedScene) => {
    if (!confirmSceneRecall(scene.name)) return;
    hydrateLayout(applySceneLayout(scene));
  };

  const commitRename = async (id: string) => {
    setSceneBusy(true);
    try {
      const { value } = await api.getSetting(WORKSPACE_SCENES_KEY);
      const result = renameScene(parseScenesStore(value), id, renameVal);
      if (!result.ok) return;
      await persistScenes(result.store.scenes);
      setRenamingId(null);
      setRenameVal("");
    } catch (err) {
      console.warn("[flow] scene rename failed", err);
    } finally {
      setSceneBusy(false);
    }
  };

  const removeNamedScene = async (id: string) => {
    setSceneBusy(true);
    try {
      const { value } = await api.getSetting(WORKSPACE_SCENES_KEY);
      const result = deleteScene(parseScenesStore(value), id);
      if (!result.ok) return;
      await persistScenes(result.store.scenes);
    } catch (err) {
      console.warn("[flow] scene delete failed", err);
    } finally {
      setSceneBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto scrollbar-ghost p-4">
      <div className="mb-4">
        <h3 className="text-[13px] font-medium text-[var(--fg)]">API Keys</h3>
        <p className="mt-0.5 text-[11px] text-[var(--fg-faint)]">
          Stored on this machine and used by the chat panel to route messages.
          Write-only — a saved key is never displayed again, only replaced.
        </p>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 px-1 text-[11px] text-[var(--fg-faint)]">
          <Loader2 size={11} className="animate-spin" /> loading keys
        </div>
      ) : (
        <div className="space-y-3">
          {PROVIDERS.map((p) => {
            const state: KeyState = keys[p.id] || { draft: "", isSet: false, status: "empty" };
            return (
              <div key={p.id} className="rounded-lg bg-white/[0.06] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Key size={12} className="text-[var(--fg-muted)]" />
                    <span className="text-[12px] text-[var(--fg)]">{p.name}</span>
                    <span className="text-[10px] text-[var(--fg-faint)]">{p.models}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {state.isSet && (
                      <span className="text-[10px] text-[var(--fg-faint)]">stored</span>
                    )}
                    {state.isSet && <Check size={11} className="text-emerald-400/70" />}
                    {state.status === "saving" && <Loader2 size={11} className="animate-spin text-[var(--fg-muted)]" />}
                  </div>
                </div>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={state.draft}
                    onChange={(e) =>
                      setKeys((prev) => ({
                        ...prev,
                        [p.id]: { draft: e.target.value, isSet: prev[p.id]?.isSet ?? false, status: "empty" },
                      }))
                    }
                    placeholder={state.isSet ? "â€¢â€¢â€¢â€¢â€¢â€¢â€¢â€¢ — paste a new key to replace" : p.env}
                    className="flex-1 rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/50 focus:outline-none focus:ring-1 focus:ring-peach-500/20"
                  />
                  <button
                    onClick={() => saveKey(p.id, state.draft)}
                    disabled={!state.draft || state.status === "saving"}
                    className="rounded-md bg-peach-500/10 px-2.5 py-1.5 text-[11px] text-peach-400/80 transition-colors hover:bg-peach-500/20 disabled:opacity-30"
                  >
                    {state.isSet ? "Replace" : "Save"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Default working directory for terminals */}
      <div className="mt-4 rounded-lg bg-white/[0.06] p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Folder size={12} className="text-[var(--fg-muted)]" />
            <span className="text-[12px] text-[var(--fg)]">Terminal working directory</span>
          </div>
          {cwdStatus === "saved" && <Check size={11} className="text-emerald-400/70" />}
          {cwdStatus === "saving" && <Loader2 size={11} className="animate-spin text-[var(--fg-muted)]" />}
        </div>
        <div className="flex gap-2">
          <input
            value={cwd}
            onChange={(e) => { setCwd(e.target.value); setCwdStatus("empty"); }}
            onKeyDown={(e) => { if (e.key === "Enter") saveCwd(cwd); }}
            placeholder="e.g. D:\HANATRA  (leave empty for default)"
            className="flex-1 rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/50 focus:outline-none focus:ring-1 focus:ring-peach-500/20"
            spellCheck={false}
          />
          <button
            onClick={() => saveCwd(cwd)}
            disabled={cwdStatus === "saving"}
            className="rounded-md bg-peach-500/10 px-2.5 py-1.5 text-[11px] text-peach-400/80 transition-colors hover:bg-peach-500/20 disabled:opacity-30"
          >
            Save
          </button>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
          New terminals (and CLI agents) start in this directory instead of your home folder.
        </p>
      </div>

      {/* CLI launch commands — edit tool-overrides (shared with Deck / Palette) */}
      <div className="mt-4 rounded-lg bg-white/[0.06] p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal size={12} className="text-[var(--fg-muted)]" />
            <span className="text-[12px] text-[var(--fg)]">CLI launch commands</span>
          </div>
          {cliSaveStatus === "saved" && <Check size={11} className="text-emerald-400/70" />}
          {cliSaveStatus === "saving" && <Loader2 size={11} className="animate-spin text-[var(--fg-muted)]" />}
        </div>
        <p className="mb-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
          Override the PATH command for each builtin CLI. Same `tool-overrides` kv Deck and Palette read.
          Clear the field (or restore the catalog default) to remove an override.
        </p>
        <div className="space-y-1.5">
          {cliRows.map((row) => (
            <div
              key={row.id}
              className="group flex items-center gap-2 rounded-md bg-white/[0.06] px-2 py-1.5"
            >
              <span className="w-24 shrink-0 truncate text-[11px] text-[var(--fg)]">{row.name}</span>
              {editingCliId === row.id ? (
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <input
                    autoFocus
                    value={editCliVal}
                    onChange={(e) => {
                      setEditCliVal(e.target.value);
                      setCliSaveStatus("empty");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void saveCliOverride(row.id);
                      if (e.key === "Escape") {
                        setEditingCliId(null);
                        setEditCliVal("");
                      }
                    }}
                    placeholder="command on your PATH"
                    className="min-w-0 flex-1 rounded bg-white/[0.06] px-1.5 py-1 font-mono text-[10px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    onClick={() => void saveCliOverride(row.id)}
                    disabled={cliSaveStatus === "saving"}
                    className="shrink-0 text-emerald-400/70 hover:text-emerald-400 disabled:opacity-30"
                    title="Save override"
                  >
                    <Check size={12} />
                  </button>
                </div>
              ) : (
                <>
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-[10px] text-[var(--fg-muted)]"
                    title={row.resolved || row.cmd}
                  >
                    {row.cmd || "(empty)"}
                  </span>
                  <button
                    type="button"
                    onClick={() => startCliEdit(row.id, row.cmd)}
                    className="shrink-0 text-[var(--fg-faint)] opacity-0 transition-opacity hover:text-peach-400/80 group-hover:opacity-100"
                    title="Edit launch command"
                  >
                    <Pencil size={11} />
                  </button>
                </>
              )}
              {row.pathStatus === "checking" && (
                <Loader2 size={10} className="shrink-0 animate-spin text-[var(--fg-faint)]" />
              )}
              {row.pathStatus === "found" && (
                <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-emerald-400/80">
                  found
                </span>
              )}
              {row.pathStatus === "missing" && (
                <span className="shrink-0 rounded bg-peach-500/10 px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-peach-400/80">
                  missing
                </span>
              )}
              {row.pathStatus === "skipped" && (
                <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-[var(--fg-faint)]">
                  n/a
                </span>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Atmosphere — local MP4 background */}
      <div className="mt-4 rounded-lg bg-white/[0.06] p-3">
        <div className="mb-2 flex items-center gap-2">
          <Film size={12} className="text-[var(--fg-muted)]" />
          <span className="text-[12px] text-[var(--fg)]">Atmosphere video</span>
        </div>
        <p className="mb-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
          Local MP4 as the workspace background. Panels stay interactive glass over it.
          Native embeds stay opaque (WebView2 HWND ceiling).
        </p>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
            <input
              type="checkbox"
              checked={atmosphere.enabled}
              onChange={(e) =>
                persistAtmosphere({ ...atmosphere, enabled: e.target.checked })
              }
              className="accent-peach-500"
            />
            Enable
          </label>
          <button
            type="button"
            onClick={() => void pickAtmosphereFile()}
            className="rounded-md bg-peach-500/10 px-2.5 py-1.5 text-[11px] text-peach-400/80 transition-colors hover:bg-peach-500/20"
          >
            Add videos…
          </button>
          <button
            type="button"
            onClick={() => void pickAtmosphereFolder()}
            className="rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg-muted)] transition-colors hover:text-[var(--fg)]"
          >
            Add folder…
          </button>
          <button
            type="button"
            onClick={() =>
              persistAtmosphere({
                ...atmosphere,
                path: null,
                playlist: [],
                playlistIndex: 0,
                playlistName: "",
                playlists: {},
                enabled: false,
              })
            }
            disabled={!atmosphere.path && atmosphere.playlist.length === 0}
            className="rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg-muted)] transition-colors hover:text-[var(--fg)] disabled:opacity-30"
          >
            Clear
          </button>
        </div>
        {namedPlaylistEntries(atmosphere).length > 0 && (
          <select
            value={atmosphere.playlistName || ""}
            onChange={(e) => selectPlaylist(e.target.value)}
            className="mb-2 w-full rounded-md bg-white/[0.06] px-2 py-1.5 text-[11px] text-[var(--fg-muted)] outline-none accent-peach-500"
          >
            <option value="">Legacy list</option>
            {namedPlaylistEntries(atmosphere).map((entry) => (
              <option key={entry.name} value={entry.name}>
                {entry.name} ({entry.paths.length})
              </option>
            ))}
          </select>
        )}
        {activePlaylistTracks(atmosphere).length > 0 && (
          <p
            className="mb-2 truncate font-mono text-[10px] text-[var(--fg-faint)]"
            title={activePlaylistTracks(atmosphere).join("\n")}
          >
            {activePlaylistTracks(atmosphere).length} video
            {activePlaylistTracks(atmosphere).length === 1 ? "" : "s"} — track{" "}
            {Math.min(atmosphere.playlistIndex + 1, activePlaylistTracks(atmosphere).length)} of{" "}
            {activePlaylistTracks(atmosphere).length}
          </p>
        )}
        <label className="mb-1 block text-[10px] text-[var(--fg-faint)]">
          Opacity {atmosphere.opacity.toFixed(2)}
        </label>
        <input
          type="range"
          min={ATMOSPHERE_OPACITY_MIN}
          max={ATMOSPHERE_OPACITY_MAX}
          step={0.01}
          value={atmosphere.opacity}
          onChange={(e) =>
            persistAtmosphere({
              ...atmosphere,
              opacity: Number(e.target.value),
            })
          }
          className="mb-2 w-full accent-peach-500"
        />
        <label className="mb-1 block text-[10px] text-[var(--fg-faint)]">
          Volume {Math.round(atmosphere.volume * 100)}%
        </label>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={atmosphere.volume}
          onChange={(e) =>
            persistAtmosphere({
              ...atmosphere,
              volume: Number(e.target.value),
            })
          }
          className="mb-2 w-full accent-peach-500"
        />
        <label className="flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
          <input
            type="checkbox"
            checked={atmosphere.muted}
            onChange={(e) =>
              persistAtmosphere({ ...atmosphere, muted: e.target.checked })
            }
            className="accent-peach-500"
          />
          Mute
        </label>
        <label className="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
          <input
            type="checkbox"
            checked={atmosphere.shuffle}
            onChange={(e) =>
              persistAtmosphere({ ...atmosphere, shuffle: e.target.checked })
            }
            className="accent-peach-500"
          />
          Shuffle playlist
        </label>
        <label className="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
          <input
            type="checkbox"
            checked={atmosphere.loop}
            onChange={(e) =>
              persistAtmosphere({ ...atmosphere, loop: e.target.checked })
            }
            className="accent-peach-500"
          />
          Loop current video
        </label>
        <label className="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
          <input
            type="checkbox"
            checked={atmosphere.veilEmbeds}
            onChange={(e) =>
              persistAtmosphere({ ...atmosphere, veilEmbeds: e.target.checked })
            }
            className="accent-peach-500"
          />
          Cinema veil on web embeds
        </label>
        <p className="text-[10px] text-[var(--fg-faint)]">
          Inactive web panels show atmosphere; only the focused web panel is live.
        </p>
      </div>

      <RecipeManager />

      {/* Launch presets (legacy) */}
      <div className="mt-4 rounded-lg bg-white/[0.06] p-3">
        <div className="mb-2 flex items-center gap-2">
          <Layers size={12} className="text-[var(--fg-muted)]" />
          <span className="text-[12px] text-[var(--fg)]">Launch presets</span>
          <span className="text-[10px] text-[var(--fg-faint)]">
            {presets.length}/{MAX_PRESETS}
          </span>
        </div>
        <p className="mb-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
          Ordered catalog / custom tool ids â†’ sequential launches. Not layout scenes.
          Example ids: b-claude, b-zai, c-…
        </p>
        <div className="mb-2 space-y-1.5">
          <input
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="Preset name"
            className="w-full rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/50 focus:outline-none focus:ring-1 focus:ring-peach-500/20"
            spellCheck={false}
          />
          <div className="flex gap-2">
            <input
              value={presetIds}
              onChange={(e) => setPresetIds(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveLaunchPreset();
              }}
              placeholder="b-claude, b-zai"
              className="flex-1 rounded-md bg-white/[0.06] px-2.5 py-1.5 font-mono text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/50 focus:outline-none focus:ring-1 focus:ring-peach-500/20"
              spellCheck={false}
            />
            <button
              onClick={() => void saveLaunchPreset()}
              disabled={
                presetBusy ||
                !presetName.trim() ||
                !presetIds.trim() ||
                presets.length >= MAX_PRESETS
              }
              className="rounded-md bg-peach-500/10 px-2.5 py-1.5 text-[11px] text-peach-400/80 transition-colors hover:bg-peach-500/20 disabled:opacity-30"
            >
              Save
            </button>
          </div>
        </div>
        {presets.length === 0 ? (
          <p className="text-[10px] text-[var(--fg-faint)]">No presets yet — save here or from the palette.</p>
        ) : (
          <div className="space-y-1.5">
            {presets.map((preset) => (
              <div
                key={preset.id}
                className="flex items-center gap-2 rounded-md bg-white/[0.06] px-2 py-1.5"
              >
                <button
                  type="button"
                  onClick={() => void runLaunchPreset(preset)}
                  className="min-w-0 flex-1 truncate text-left text-[11px] text-[var(--fg)] hover:text-peach-300"
                  title="Run preset"
                >
                  {preset.name}
                  <span className="ml-2 font-mono text-[9px] text-[var(--fg-faint)]">
                    {preset.toolIds.join(", ")}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void removeLaunchPreset(preset.id)}
                  disabled={presetBusy}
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

      {/* Ritual packs — scene + preset composition */}
      <div className="mt-4 mb-4 rounded-lg border border-[var(--line)] p-3">
        <div className="mb-2 flex items-center gap-2">
          <Rocket size={12} className="text-[var(--fg-muted)]" />
          <span className="text-[12px] text-[var(--fg)]">Ritual packs</span>
          <span className="text-[10px] text-[var(--fg-faint)]">
            {rituals.length}/{MAX_RITUALS} Â· confirm â†’ scene â†’ missing preset tools
          </span>
        </div>
        <p className="mb-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
          Lenses and soft-start packs stay separate; rituals replace via scene then fill
          missing preset tools.
        </p>
        <div className="mb-2 flex flex-wrap gap-2">
          <input
            value={ritualName}
            onChange={(e) => setRitualName(e.target.value)}
            placeholder="Name"
            className="min-w-[8rem] flex-1 rounded-md border border-[var(--line-strong)] bg-black/20 px-2 py-1 text-[11px] text-[var(--fg)]"
          />
          <select
            value={ritualSceneId}
            onChange={(e) => setRitualSceneId(e.target.value)}
            className="rounded-md border border-[var(--line-strong)] bg-black/20 px-2 py-1 text-[11px] text-[var(--fg)]"
          >
            <option value="">Scene…</option>
            {scenes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            value={ritualPresetId}
            onChange={(e) => setRitualPresetId(e.target.value)}
            className="rounded-md border border-[var(--line-strong)] bg-black/20 px-2 py-1 text-[11px] text-[var(--fg)]"
          >
            <option value="">Preset…</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={
              ritualBusy ||
              !ritualName.trim() ||
              !ritualSceneId ||
              !ritualPresetId ||
              rituals.length >= MAX_RITUALS
            }
            onClick={() => { void saveRitualPack(); }}
            className="rounded-md bg-peach-500/20 px-2 py-1 text-[11px] text-peach-200 disabled:opacity-40"
          >
            Save
          </button>
        </div>
        <ul className="space-y-1">
          {rituals.map((r) => (
            <li
              key={r.id}
              className="flex items-center justify-between gap-2 text-[11px] text-[#c8c6c3]"
            >
              <span>{r.name}</span>
              <span className="flex gap-1">
                <button
                  type="button"
                  onClick={() => { void runRitual(r); }}
                  className="rounded px-1.5 py-0.5 text-peach-300/90 hover:bg-white/[0.06]"
                >
                  Run
                </button>
                <button
                  type="button"
                  disabled={ritualBusy}
                  onClick={() => { void removeRitual(r.id); }}
                  className="rounded px-1.5 py-0.5 text-[var(--fg-muted)] hover:bg-white/[0.06] disabled:opacity-30"
                >
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      </div>

      {/* Named scenes — replace layout snapshots (independent of lenses) */}
      <div className="mt-4 rounded-lg bg-white/[0.06] p-3">
        <div className="mb-2 flex items-center gap-2">
          <Clapperboard size={12} className="text-[var(--fg-muted)]" />
          <span className="text-[12px] text-[var(--fg)]">Named scenes</span>
          <span className="text-[10px] text-[var(--fg-faint)]">
            {scenes.length}/{MAX_SCENES}
          </span>
        </div>
        <p className="mb-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
          Save / recall panel layouts. Recall replaces the current workspace (ends live
          PTY / webview sessions). Lenses and soft-start packs stay separate.
        </p>
        <div className="mb-2 flex gap-2">
          <input
            value={sceneDraft}
            onChange={(e) => setSceneDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void saveCurrentAsScene();
            }}
            placeholder="Scene name"
            className="flex-1 rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/50 focus:outline-none focus:ring-1 focus:ring-peach-500/20"
            spellCheck={false}
          />
          <button
            onClick={() => void saveCurrentAsScene()}
            disabled={sceneBusy || !sceneDraft.trim() || scenes.length >= MAX_SCENES}
            className="rounded-md bg-peach-500/10 px-2.5 py-1.5 text-[11px] text-peach-400/80 transition-colors hover:bg-peach-500/20 disabled:opacity-30"
          >
            Save
          </button>
        </div>
        {scenes.length === 0 ? (
          <p className="text-[10px] text-[var(--fg-faint)]">No scenes yet — save from here or the palette.</p>
        ) : (
          <div className="space-y-1.5">
            {scenes.map((scene) => (
              <div
                key={scene.id}
                className="flex items-center gap-2 rounded-md bg-white/[0.06] px-2 py-1.5"
              >
                {renamingId === scene.id ? (
                  <input
                    autoFocus
                    value={renameVal}
                    onChange={(e) => setRenameVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void commitRename(scene.id);
                      if (e.key === "Escape") {
                        setRenamingId(null);
                        setRenameVal("");
                      }
                    }}
                    className="min-w-0 flex-1 rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-[var(--fg)] focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => recallNamedScene(scene)}
                    className="min-w-0 flex-1 truncate text-left text-[11px] text-[var(--fg)] hover:text-peach-300"
                    title="Recall (replaces layout)"
                  >
                    {scene.name}
                    <span className="ml-2 text-[9px] text-[var(--fg-faint)]">
                      {scene.layout.panels.length} panels
                    </span>
                  </button>
                )}
                {renamingId === scene.id ? (
                  <button
                    type="button"
                    onClick={() => void commitRename(scene.id)}
                    disabled={sceneBusy || !renameVal.trim()}
                    className="shrink-0 text-[10px] text-peach-400/80 disabled:opacity-30"
                  >
                    OK
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingId(scene.id);
                      setRenameVal(scene.name);
                    }}
                    className="shrink-0 text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
                    title="Rename"
                  >
                    <Pencil size={11} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void removeNamedScene(scene.id)}
                  disabled={sceneBusy}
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

      <PhoneAccessSection />

      <div className="mt-4 rounded-lg bg-white/[0.06] p-3">
        <p className="text-[10px] leading-relaxed text-[var(--fg-faint)]">
      <AboutPanel />
          Keys are persisted in the local database and never leave your machine except to call
          the provider you configured. Environment variables (e.g. {PROVIDERS.map((p) => p.env).join(", ")})
          are used as a fallback when no key is set here.
        </p>
      </div>
    </div>
  );
}
