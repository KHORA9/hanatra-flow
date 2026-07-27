export const WORKSPACE_LENS_KEY = "workspace-lens";
export const SOFT_START_STAGGER_MS = 80;

export type LensId = "all" | "code" | "research" | "chat";

const LENS_IDS: LensId[] = ["all", "code", "research", "chat"];

export function parseWorkspaceLens(raw: string | null): { activeId: LensId } {
  if (!raw) return { activeId: "all" };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { activeId: "all" };
    }
    const id = (parsed as { activeId?: unknown }).activeId;
    if (typeof id === "string" && (LENS_IDS as string[]).includes(id)) {
      return { activeId: id as LensId };
    }
    return { activeId: "all" };
  } catch {
    return { activeId: "all" };
  }
}

export function toolMatchesLens(
  kind: "cli" | "web" | "research",
  lens: LensId
): boolean {
  if (lens === "all") return true;
  if (lens === "code") return kind === "cli";
  if (lens === "research") return kind === "research";
  return kind === "web";
}

const ALWAYS_PALETTE = new Set([
  "launcher",
  "settings",
  "focus",
  "glance",
  "theater",
  "stage-mode",
  "edge-snap",
  "always-on-top",
  "window-minimize",
  "window-close",
  "atmosphere-toggle",
  "atmosphere-pick",
  "atmosphere-clear",
  "atmosphere-veil",
  "cascade",
  "siphon-quartet",
  "tile",
  "restore-all",
  "minimize-others",
  "close-minimized-chrome",
  "close-all-panels",
  "soft-code",
  "soft-research",
  "soft-chat",
  "soft-current",
  "scene-save",
  "preset-save",
]);

const CODE_PALETTE = new Set([
  "terminal",
  "cli-claude",
  "cli-opencode",
  "cli-codex",
  "cli-kimi",
  "cli-b-pi",
  "cli-b-cursor",
  "cli-b-hermes",
  "cli-b-ohmypi",
]);
const RESEARCH_PALETTE = new Set(["research"]);
const CHAT_PALETTE = new Set([
  "chat",
  "chat-deepseek",
  "chat-claude",
  "chat-gpt",
  "web-zai",
  "web-qwen",
  "web-deepseek",
]);

export function paletteCommandMatchesLens(commandId: string, lens: LensId): boolean {
  if (lens === "all" || ALWAYS_PALETTE.has(commandId)) return true;
  // Named scenes (save / recall-*) — layout ops, not lens-filtered.
  if (commandId.startsWith("scene-")) return true;
  if (commandId.startsWith("preset-")) return true;
  if (commandId.startsWith("ritual-")) return true;
  // Custom workspace-tools — show under every lens (Deck filter is kind-based; palette
  // keywords still narrow). Kind-aware filtering would need meta on Command.
  if (commandId.startsWith("custom-")) return true;
  if (lens === "code") return CODE_PALETTE.has(commandId);
  if (lens === "research") return RESEARCH_PALETTE.has(commandId);
  return CHAT_PALETTE.has(commandId);
}

export type SoftStartStep = {
  type: "launcher" | "terminal" | "webview" | "chat";
  meta?: Record<string, string>;
};

/** Soft-start plan: always focus/restore Deck, then open missing pack panels. */
export type SoftStartPlan = {
  /** Call `openPanel("launcher")` first (singleton focus/restore or create). */
  focusLauncher: boolean;
  /** Pack opens only — never includes launcher (handled by focusLauncher). */
  steps: SoftStartStep[];
};

type PanelLike = { type: string; meta?: Record<string, string> };

/** True when keydown target would consume Enter for typing. */
export function isEditableKeyTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    !!target.isContentEditable
  );
}

/**
 * Enter soft-start gate (PTY-safe). Deck need not be active — only block when
 * typing in an editable field or when a terminal (xterm) owns the active panel.
 */
export function shouldRunSoftStartEnter(opts: {
  lens: LensId;
  isEditableTarget: boolean;
  activePanelType: string | null | undefined;
}): boolean {
  if (opts.lens === "all") return false;
  if (opts.isEditableTarget) return false;
  // xterm is not an HTML input — Enter must reach the PTY.
  if (opts.activePanelType === "terminal") return false;
  return true;
}

export function planSoftStart(
  lens: LensId,
  panels: PanelLike[],
  opts?: { claudeCmd?: string }
): SoftStartPlan {
  if (lens === "all") return { focusLauncher: false, steps: [] };
  const steps: SoftStartStep[] = [];

  if (lens === "code") {
    const cmd = opts?.claudeCmd ?? "claude";
    const exists = panels.some(
      (p) =>
        p.type === "terminal" &&
        (p.meta?.cmd === cmd || p.meta?.title === "Claude Code")
    );
    if (!exists) {
      steps.push({ type: "terminal", meta: { cmd, title: "Claude Code" } });
    }
  } else if (lens === "research") {
    const url = "https://youtube.com";
    const exists = panels.some((p) => p.type === "webview" && p.meta?.url === url);
    if (!exists) steps.push({ type: "webview", meta: { url } });
  } else if (lens === "chat") {
    if (!panels.some((p) => p.type === "chat")) steps.push({ type: "chat" });
  }
  // Always focus/restore Deck (create if missing) before pack — even when inactive.
  return { focusLauncher: true, steps };
}
