import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { nextLine, projectKey, type ProjectNews, type Slide } from "@/lib/boardroom";

/** What src-tauri/src/vitals.rs measures: the computer, the graphics card, AI use, the projects. */
export interface Pulse {
  name: string;
  /** Milliseconds since 1970: newest commit or uncommitted file. */
  lastChange: number | null;
  /** Flow window ids whose agent touched the project lately; "outside" = outside Flow. */
  agents: string[];
}

export interface Vitals {
  cpu: number | null;
  memUsedGb: number;
  memTotalGb: number;
  gpu: number | null;
  vramGb: number | null;
  /** Null until Flow has read today's logs once. */
  aiTokens: number | null;
  aiReplies: number | null;
  projects: Pulse[];
  /** The night-shift measure (src-tauri/src/measure.rs). Null until read once. */
  week: Week | null;
}

/** Last 7 days: Claude Code agent hours against a person's active minutes at this computer. */
export interface Week {
  agentHours: number;
  activeMinutes: number;
  todayAgentHours: number;
  todayActiveMinutes: number;
  /** First day with active time on record, e.g. "2026-12-08". */
  measuringSince: string | null;
}

/** Below this much active time the ratio would be noise. */
const MIN_ACTIVE_MINUTES = 60;

/** Hours as the bar shows them: "104 h", "3.5 h", "25 min". */
export function hoursText(h: number): string {
  if (h < 1) return `${Math.round(h * 60)} min`;
  return h < 10 ? `${h.toFixed(1)} h` : `${Math.round(h)} h`;
}

/**
 * The one number the night shift must raise: minutes of agent work per minute
 * of the person's active time. Null until there is enough active time to mean something.
 */
export function workPerMinute(w: Week | null): number | null {
  if (!w || w.activeMinutes < MIN_ACTIVE_MINUTES) return null;
  return (w.agentHours * 60) / w.activeMinutes;
}

const POLL_MS = 2000;

/** The latest vitals, refreshed every 2 s while the window is visible. */
export function useVitals(): Vitals | null {
  const [v, setV] = useState<Vitals | null>(null);
  useEffect(() => {
    let alive = true;
    const pull = () => {
      if (document.hidden) return;
      invoke<Vitals | null>("cmd_vitals")
        .then((next) => alive && next && setV(next))
        .catch(() => {});
    };
    pull();
    const timer = setInterval(pull, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return v;
}

/** "ZERO MERIDIAN" -> "ZM", "TENANT" -> "TEN": fits the slim bar. */
export function shortName(name: string): string {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean);
  if (words.length > 1) return words.map((w) => w[0]).join("").slice(0, 3).toUpperCase();
  return (words[0] ?? "").slice(0, 3).toUpperCase();
}

/** "now", "4m", "2h", "3d": how long ago, short. */
export function agoShort(at: number | null, now: number): string {
  if (!at) return "–";
  const m = Math.max(0, Math.floor((now - at) / 60000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** "just now", "12 min ago", "3 hours ago", "2 days ago". */
export function agoLong(at: number | null, now: number): string {
  if (!at) return "no changes found";
  const m = Math.max(0, Math.floor((now - at) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return h === 1 ? "an hour ago" : `${h} hours ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** 8_012_345 -> "8.0M", 650_000 -> "650K", 900 -> "900". */
export function compact(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

/** Flow's own slide for changes nobody presented (scripts/gate.mjs report). */
const flowMade = (s: Slide) => s.points[0]?.startsWith("Flow made this slide") ?? false;

/** The next step: answers owed first, else the newest slide an agent made. */
export function projectNext(news: ProjectNews, slides: Slide[]): string {
  if (news.waiting) return nextLine(news);
  const latest = slides
    .filter((s) => projectKey(s.project) === projectKey(news.project.name) && !flowMade(s))
    .sort((a, b) => b.created - a.created)[0];
  return latest ? nextLine({ ...news, latest }) : "";
}

/** Agent ids as words: open windows by their titles, the rest counted. */
export function agentNames(agents: string[], titles: Record<string, string>): string[] {
  const names: string[] = [];
  let gone = 0;
  for (const a of agents) {
    if (a === "outside") names.push("one outside Flow");
    else if (titles[a]) names.push(titles[a]);
    else gone++;
  }
  if (gone) names.push(gone === 1 ? "a closed window" : `${gone} closed windows`);
  return names;
}
