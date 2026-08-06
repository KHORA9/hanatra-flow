import {
  TOOL_OVERRIDES_KEY,
  BUILTIN_CLI_TOOLS,
  parseToolOverrides,
  effectiveCliCommand,
  firstPathToken,
} from "./tool-overrides";
import {
  WORKSPACE_SCENES_KEY,
  parseScenesStore,
} from "./workspace-scenes";
import {
  WORKSPACE_PRESETS_KEY,
  parsePresetsStore,
} from "./workspace-presets";
import {
  WORKSPACE_RITUALS_KEY,
  parseRitualsStore,
} from "./workspace-rituals";

export interface SettingFetch {
  getSetting(key: string): Promise<{ value: string | null; is_set?: boolean }>;
}

export interface CliPathProbe {
  which(bin: string): Promise<string | null>;
}

export interface SettingsLoadResult {
  providerKeys: Record<string, { isSet: boolean; status: "saved" | "empty" }>;
  cwd: string;
  overrides: Record<string, string>;
  scenes: ReturnType<typeof parseScenesStore>["scenes"];
  presets: ReturnType<typeof parsePresetsStore>["presets"];
  rituals: ReturnType<typeof parseRitualsStore>["rituals"];
  cliRows: { id: string; name: string; cmd: string; pathStatus: "checking" }[];
}

/**
 * Load every Settings panel value in ONE parallel batch.
 *
 * The first-open freeze root cause: the panel used to await 9 settings
 * round-trips serially and then run 8 `cmd_which` probes serially — each
 * `where.exe` spawn used to run on the UI thread (sync Tauri command). The
 * contract here is that this function fires every load immediately and
 * awaits one combined promise, so wall time is max(one slow load), not the
 * sum of all of them.
 */
export async function loadSettingsState(
  fetch: SettingFetch
): Promise<SettingsLoadResult> {
  const [keyResults, cwdResult, ovrResult, scenesResult, presetsResult, ritualsResult] =
    await Promise.all([
      Promise.all(
        [
          { id: "openai", key: "provider-key-openai" },
          { id: "anthropic", key: "provider-key-anthropic" },
          { id: "deepseek", key: "provider-key-deepseek" },
        ].map(async ({ id, key }) => {
          const status: "saved" | "empty" = "empty";
          try {
            const { is_set } = await fetch.getSetting(key);
            return { id, isSet: !!is_set, status: (is_set ? "saved" : "empty") as "saved" | "empty" };
          } catch {
            return { id, isSet: false, status };
          }
        })
      ),
      fetch.getSetting("terminal-cwd").catch(() => ({ value: null as string | null })),
      fetch.getSetting(TOOL_OVERRIDES_KEY).catch(() => ({ value: null as string | null })),
      fetch.getSetting(WORKSPACE_SCENES_KEY).catch(() => ({ value: null as string | null })),
      fetch.getSetting(WORKSPACE_PRESETS_KEY).catch(() => ({ value: null as string | null })),
      fetch.getSetting(WORKSPACE_RITUALS_KEY).catch(() => ({ value: null as string | null })),
    ]);

  const providerKeys: SettingsLoadResult["providerKeys"] = {};
  for (const r of keyResults) {
    providerKeys[r.id] = { isSet: r.isSet, status: r.status };
  }
  const overrides = parseToolOverrides(ovrResult?.value ?? null);
  const cliRows = BUILTIN_CLI_TOOLS.map((t) => ({
    id: t.id,
    name: t.name,
    cmd: effectiveCliCommand(t.id, t.target, overrides),
    pathStatus: "checking" as const,
  }));

  return {
    providerKeys,
    cwd: cwdResult?.value || "",
    overrides,
    scenes: parseScenesStore(scenesResult?.value ?? null).scenes,
    presets: parsePresetsStore(presetsResult?.value ?? null).presets,
    rituals: parseRitualsStore(ritualsResult?.value ?? null).rituals,
    cliRows,
  };
}

/**
 * Probe each CLI row's PATH command in PARALLEL (async IPC, one spawn each).
 * The freeze fix: these used to run one-after-another while each `where.exe`
 * spawn blocked the UI thread; now they are concurrent non-blocking awaits.
 */
export async function probeCliPaths(
  probe: CliPathProbe,
  rows: { id: string; cmd: string }[]
): Promise<Record<string, string | null | "skipped">> {
  const entries: [string, string | null | "skipped"][] = await Promise.all(
    rows.map(async (row) => {
      const token = firstPathToken(row.cmd);
      if (!token) return [row.id, "skipped" as const];
      try {
        const path = await probe.which(token);
        return [row.id, path];
      } catch {
        return [row.id, null];
      }
    })
  );
  return Object.fromEntries(entries);
}
