import type { PanelState } from "@/stores/workspace-store";
import { projectKey, type Project, type Slide } from "@/lib/boardroom";

/**
 * Which windows belong to which project. Terminals all start in one default
 * folder, so the only reliable link is a slide: it says which window handed it in.
 */
export const PROJECT_WINDOWS_KEY = "boardroom-project-windows";
/** Flow runs at most four terminals at once; a project brings back two. */
export const WINDOWS_PER_PROJECT = 2;
export const MAX_TERMINALS = 4;
/**
 * Window ids are counted again from the start each time Flow opens, so an id
 * only means the same window within one run.
 */
export const RUN = Date.now();

export interface WindowNote {
  panelId: string;
  title: string;
  cmd?: string;
  seen: number;
  /** The Flow run the id belongs to. */
  run?: number;
}
export type WindowNotes = Record<string, WindowNote[]>;

export function readNotes(): WindowNotes {
  try {
    const raw = JSON.parse(localStorage.getItem(PROJECT_WINDOWS_KEY) ?? "{}") as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as WindowNotes) : {};
  } catch {
    return {};
  }
}

function writeNotes(notes: WindowNotes) {
  try {
    localStorage.setItem(PROJECT_WINDOWS_KEY, JSON.stringify(notes));
  } catch {
    /* full or blocked: the windows are simply not remembered */
  }
}

/** Remember every open window that has presented, under its project. */
export function rememberWindows(slides: Slide[], panels: PanelState[], now = Date.now(), run = RUN): void {
  const notes = readNotes();
  let changed = false;
  for (const s of slides) {
    // A slide from an earlier run names a window id that now belongs to another window.
    const panel = s.panel && s.created >= run ? panels.find((p) => p.id === s.panel && p.type === "terminal") : undefined;
    if (!panel) continue;
    const key = projectKey(s.project);
    const list = (notes[key] ?? []).filter((n) => n.panelId !== panel.id);
    const old = notes[key]?.find((n) => n.panelId === panel.id);
    if (old && old.run === run && old.title === panel.title && old.cmd === panel.meta?.cmd) continue;
    notes[key] = [{ panelId: panel.id, title: panel.title, cmd: panel.meta?.cmd, seen: now, run }, ...list]
      .sort((a, b) => b.seen - a.seen)
      .slice(0, WINDOWS_PER_PROJECT);
    changed = true;
  }
  if (changed) writeNotes(notes);
}

export const hasWindows = (project: Project) => (readNotes()[projectKey(project.name)] ?? []).length > 0;

export interface WindowOps {
  panels: () => PanelState[];
  /** Brings an open window to the front. */
  bringForward: (panelId: string) => void;
  /** Opens a terminal and returns its id. */
  openTerminal: (meta: Record<string, string>) => string | undefined;
}

/**
 * Bring a project's windows back: to the front when they are still open, else
 * opened again in the project's folder. With none remembered, one Claude there.
 */
export function reopenWindows(project: Project, ops: WindowOps, run = RUN): number {
  const key = projectKey(project.name);
  const notes = readNotes();
  const list = notes[key] ?? [];
  const wanted = list.length ? list : [{ panelId: "", title: project.name, cmd: "claude", seen: Date.now() }];
  let shown = 0;
  const kept = wanted.flatMap((n): WindowNote[] => {
    const open = ops
      .panels()
      .find((p) => n.run === run && p.id === n.panelId && p.type === "terminal" && p.meta?.cmd === n.cmd);
    if (open) {
      ops.bringForward(open.id);
      shown++;
      return [n];
    }
    // Flow's limit: what does not fit stays remembered for another time.
    if (ops.panels().filter((p) => p.type === "terminal").length >= MAX_TERMINALS) return [n];
    const meta: Record<string, string> = { title: n.title, cwd: project.folder };
    if (n.cmd) meta.cmd = n.cmd;
    const id = ops.openTerminal(meta);
    if (!id) return [n];
    shown++;
    // A second click must find these, not open them all again.
    return [{ ...n, panelId: id, run, seen: Date.now() }];
  });
  notes[key] = kept;
  writeNotes(notes);
  return shown;
}
