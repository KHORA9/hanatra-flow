export type ToolKind = "cli" | "web" | "research";

export interface BuiltinTool {
  id: string;
  name: string;
  kind: ToolKind;
  target: string;
  builtin: true;
}

/** Canonical Qwen web chat host — Deck + Palette + quick links must agree. */
export const QWEN_CHAT_URL = "https://chat.qwen.ai";

/**
 * Single source of truth for Command Deck builtins.
 * Palette CLI/web launches and Settings PATH probe derive from this list.
 */
export const BUILTIN_TOOLS: readonly BuiltinTool[] = [
  { id: "b-claude", name: "Claude Code", kind: "cli", target: "claude", builtin: true },
  { id: "b-opencode", name: "opencode", kind: "cli", target: "opencode", builtin: true },
  { id: "b-codex", name: "Codex", kind: "cli", target: "codex", builtin: true },
  { id: "b-kimi", name: "Kimi Code", kind: "cli", target: "kimi", builtin: true },
  { id: "b-pi", name: "Pi Coding Agent", kind: "cli", target: "pi", builtin: true },
  { id: "b-cursor", name: "Cursor Agent", kind: "cli", target: "cursor-agent", builtin: true },
  { id: "b-hermes", name: "Hermes Agent", kind: "cli", target: "hermes", builtin: true },
  { id: "b-antigravity", name: "Antigravity", kind: "cli", target: "agy", builtin: true },
  { id: "b-freebuff", name: "Freebuff", kind: "cli", target: "freebuff", builtin: true },
  { id: "b-ohmypi", name: "Oh My Pi", kind: "cli", target: "omp", builtin: true },
  { id: "b-shell", name: "Plain Shell", kind: "cli", target: "", builtin: true },
  { id: "b-zai", name: "chat.z.ai", kind: "web", target: "https://chat.z.ai", builtin: true },
  { id: "b-qwen", name: "Qwen Chat", kind: "web", target: QWEN_CHAT_URL, builtin: true },
  { id: "b-deepseek", name: "DeepSeek", kind: "web", target: "https://chat.deepseek.com", builtin: true },
  { id: "b-youtube", name: "YouTube", kind: "research", target: "https://youtube.com", builtin: true },
  { id: "b-google", name: "Google", kind: "research", target: "https://www.google.com", builtin: true },
];

export function builtinToolsByKind(kind: ToolKind): BuiltinTool[] {
  return BUILTIN_TOOLS.filter((t) => t.kind === kind);
}

export function findBuiltinTool(id: string): BuiltinTool | undefined {
  return BUILTIN_TOOLS.find((t) => t.id === id);
}

/** Stable Palette command ids for lens filtering (workspace-lens CODE/CHAT sets). */
export function paletteIdForBuiltin(tool: BuiltinTool): string {
  if (tool.kind === "cli") {
    const legacy: Record<string, string> = {
      "b-claude": "cli-claude",
      "b-opencode": "cli-opencode",
      "b-codex": "cli-codex",
      "b-kimi": "cli-kimi",
    };
    return legacy[tool.id] ?? `cli-${tool.id}`;
  }
  if (tool.kind === "web") {
    const legacy: Record<string, string> = {
      "b-zai": "web-zai",
      "b-qwen": "web-qwen",
      "b-deepseek": "web-deepseek",
    };
    return legacy[tool.id] ?? `web-${tool.id}`;
  }
  return `research-${tool.id}`;
}
