import { type ToolKind } from "./builtin-tools";

/** Settings kv for custom Deck/Palette tools (same shape Deck persists). */
export const WORKSPACE_TOOLS_KEY = "workspace-tools";

export interface CustomTool {
  id: string;
  name: string;
  kind: ToolKind;
  target: string;
}

/** Parse custom tools JSON; corrupt / wrong shape → []. */
export function parseWorkspaceTools(raw: string | null): CustomTool[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: CustomTool[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id.trim() : "";
      const name = typeof rec.name === "string" ? rec.name.trim() : "";
      const kind = rec.kind;
      const target = typeof rec.target === "string" ? rec.target.trim() : "";
      if (!id || !name) continue;
      if (kind !== "cli" && kind !== "web" && kind !== "research") continue;
      // CLI may have empty target (plain shell style); web/research need a URL.
      if (kind !== "cli" && !target) continue;
      out.push({ id, name, kind, target });
    }
    return out;
  } catch {
    return [];
  }
}

/** Palette command id for a custom tool (lens filter treats custom-* as always-on). */
export function paletteIdForCustom(tool: CustomTool): string {
  return `custom-${tool.id}`;
}
