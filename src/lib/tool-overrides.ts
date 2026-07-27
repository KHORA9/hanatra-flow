import { builtinToolsByKind } from "./builtin-tools";

/** Settings kv key for CLI launch command overrides (Deck + Palette share this). */
export const TOOL_OVERRIDES_KEY = "tool-overrides";

/** Settings PATH probe + Palette CLI ids — derived from BUILTIN_TOOLS. */
export const BUILTIN_CLI_TOOLS = builtinToolsByKind("cli").map((t) => ({
  id: t.id,
  name: t.name,
  target: t.target,
}));


export function parseToolOverrides(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function effectiveCliCommand(
  toolId: string,
  builtinTarget: string,
  overrides: Record<string, string>
): string {
  return overrides[toolId] ?? builtinTarget;
}

/** Apply or clear one override. Empty / catalog-default removes the key. */
export function applyCliOverride(
  overrides: Record<string, string>,
  toolId: string,
  command: string,
  builtinTarget: string
): Record<string, string> {
  const trimmed = command.trim();
  const next = { ...overrides };
  if (!trimmed || trimmed === builtinTarget) delete next[toolId];
  else next[toolId] = trimmed;
  return next;
}

/** First PATH token of a launch command (strips args). */
export function firstPathToken(cmd: string): string {
  const trimmed = cmd.trim();
  if (!trimmed) return "";
  // Quoted path: "C:\Program Files\bin\x.cmd" --flag
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    if (end > 1) return trimmed.slice(1, end);
  }
  return trimmed.split(/\s+/)[0] ?? "";
}
