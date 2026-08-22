import { invoke } from "@tauri-apps/api/core";

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface NarratorFeedLine {
  ts: string;
  kind: string;
  type: string;
  text: string;
}

export interface NarratorScoreboard {
  backend_up?: boolean;
  checked_at?: string;
  brain?: string;
  auto_tick?: boolean | null;
  executing?: number | null;
  executing_now?: number;
  awaiting_your_approval?: number | null;
  blocked?: number | null;
  queued_backlog?: number;
  down_reason?: string;
  vram_used_gb?: number;
  vram_total_gb?: number;
  vram_pct?: number;
  vram_state?: "ok" | "tight" | "full";
  engines_on_card?: number;
  brain_signal_stale?: boolean;
}

export interface NarratorProject {
  project: string;
  status: "Active" | "Inactive" | "Archived";
  open_tasks: number;
  blockers: number;
  last_updated: string;
}

/**
 * Read-only proxy into the Human-Layer narrator (loopback :8721) via the
 * Rust-side path-whitelisted command — the webview CSP stays tight.
 */
export async function narratorFetch(path: string): Promise<string> {
  if (!IS_TAURI) throw new Error("narrator requires the Tauri runtime");
  return invoke<string>("cmd_narrator_fetch", { path });
}

export async function getNarratorFeed(): Promise<NarratorFeedLine[]> {
  const raw = await narratorFetch("/feed");
  const parsed = JSON.parse(raw) as { lines?: unknown };
  if (!Array.isArray(parsed.lines)) return [];
  return parsed.lines as NarratorFeedLine[];
}

export async function getNarratorScoreboard(): Promise<NarratorScoreboard> {
  const raw = await narratorFetch("/scoreboard");
  return JSON.parse(raw) as NarratorScoreboard;
}

export async function getNarratorNow(): Promise<string> {
  return narratorFetch("/now");
}

export async function getPortfolio(): Promise<NarratorProject[]> {
  const raw = await narratorFetch("/portfolio");
  const parsed = JSON.parse(raw) as { projects?: unknown };
  if (!Array.isArray(parsed.projects)) return [];
  return parsed.projects as NarratorProject[];
}

/** Deliver an operator note into Amina's memory lane via the narrator. */
export async function postOperatorNote(text: string): Promise<void> {
  if (!IS_TAURI) throw new Error("narrator requires the Tauri runtime");
  await invoke<string>("cmd_narrator_post_note", { text });
}
