import { invoke } from "@tauri-apps/api/core";

/**
 * The Boardroom: agents hand in slides, the director judges them on a stage.
 * Agent side and protocol: scripts/present.mjs. Disk side: src-tauri/src/boardroom.rs.
 */
export type Verdict = "accept" | "rework" | "choose";

export interface SlideOption {
  name: string;
  detail: string;
  recommended: boolean;
  picture?: string;
}

export interface Slide {
  id: string;
  project: string;
  kind: "done" | "decision";
  title: string;
  points: string[];
  risk?: string;
  next?: string;
  checked: { state: "yes" | "partly" | "no"; by?: string; note?: string };
  picture?: string;
  before?: string;
  options: SlideOption[];
  /** Flow terminal it was handed in from, when there is one. */
  panel?: string;
  created: number;
  answer: { verdict: Verdict; text: string; at: number } | null;
  /** The agent has collected the answer; it can't be undone any more. */
  received: boolean;
  /** An agent is waiting for the answer right now. */
  listening: boolean;
}

/** The hand-in tool limits length too, but a slide can be written without it. */
const MAX_TEXT = 160;
const text = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, MAX_TEXT) : undefined;

/** Slides are files any program can write: take what is usable, drop the rest. */
export function parseSlide(raw: unknown): Slide | null {
  const r = raw as Record<string, unknown> | null;
  const s = r?.slide as Record<string, unknown> | undefined;
  if (!s || typeof r?.id !== "string") return null;
  const project = text(s.project);
  const title = text(s.title);
  if (!project || !title || (s.kind !== "done" && s.kind !== "decision")) return null;

  const options = (Array.isArray(s.options) ? s.options : []).slice(0, 3).flatMap((o): SlideOption[] => {
    const name = text(o?.name);
    return name
      ? [{ name, detail: text(o.detail) ?? "", recommended: o.recommended === true, picture: text(o.picture) }]
      : [];
  });
  if (s.kind === "decision" && options.length < 2) return null;

  const c = (s.checked ?? {}) as Record<string, unknown>;
  const by = text(c.by);
  // "Checked" only counts when the slide says who checked it.
  const state = c.state === "yes" && by ? "yes" : c.state === "partly" ? "partly" : "no";
  const a = r.answer as Slide["answer"] | undefined;

  return {
    id: r.id,
    project,
    kind: s.kind,
    title,
    points: (Array.isArray(s.points) ? s.points : []).flatMap((p) => text(p) ?? []).slice(0, 4),
    risk: text(s.risk),
    next: text(s.next),
    checked: { state, by, note: text(c.note) },
    picture: text(s.picture),
    before: text(s.before),
    options,
    panel: text(s.panel),
    created: typeof s.created === "number" ? s.created : 0,
    answer: a && typeof a === "object" && text(a.verdict) ? a : null,
    received: r.received === true,
    listening: r.listening === true,
  };
}

/** A terminal came to rest: Flow looks for changes a tool without hooks left unpresented. */
export const checkTerminal = (panel: string) => invoke<void>("cmd_boardroom_check", { panel }).catch(() => {});

export async function listSlides(): Promise<Slide[]> {
  const raw = await invoke<unknown[]>("cmd_boardroom_list");
  return raw.flatMap((r) => parseSlide(r) ?? []);
}

export const sendAnswer = (id: string, verdict: Verdict, answer: string) =>
  invoke<void>("cmd_boardroom_answer", { id, verdict, text: answer });

/** False when the agent already has the answer. */
export const undoAnswer = (id: string) => invoke<boolean>("cmd_boardroom_undo", { id });

export async function loadPicture(id: string, name: string): Promise<string> {
  const bytes = await invoke<ArrayBuffer>("cmd_boardroom_picture", { id, name });
  const ext = name.split(".").pop();
  return URL.createObjectURL(new Blob([bytes], { type: `image/${ext === "jpg" ? "jpeg" : ext}` }));
}

/** Waiting slides: decisions first, because an agent is stuck on them. Then oldest first. */
export function waitingSlides(slides: Slide[]): Slide[] {
  return slides
    .filter((s) => !s.answer)
    .sort((a, b) => Number(b.kind === "decision") - Number(a.kind === "decision") || a.created - b.created);
}

/** One of the director's current projects (at most three), with the folder it lives in. */
export interface Project {
  name: string;
  folder: string;
}

export async function listProjects(): Promise<Project[]> {
  const raw = await invoke<unknown>("cmd_boardroom_projects");
  return (Array.isArray(raw) ? raw : [])
    .flatMap((p) =>
      typeof p?.name === "string" && typeof p?.folder === "string" ? [{ name: p.name, folder: p.folder }] : []
    )
    .slice(0, 3); // the director's rule: never more than three
}

/** "ZERO-MERIDIAN" and "Zero Meridian" are the same project, as in present.mjs. */
export const projectKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface ProjectNews {
  project: Project;
  /** What it did: the newest slide since the last sitting, else the newest at all. */
  latest?: Slide;
  /** The newest slide that has a picture. */
  picture?: Slide;
  /** Slides handed in since the last sitting. */
  fresh: number;
  /** Slides still waiting for an answer. */
  waiting: number;
}

/** The opening slide: one place per current project, in the order the director set. */
export function sinceLastHere(slides: Slide[], projects: Project[], since: number): ProjectNews[] {
  return projects.map((project) => {
    const own = slides.filter((s) => projectKey(s.project) === projectKey(project.name)).sort((a, b) => b.created - a.created);
    return {
      project,
      latest: own[0],
      picture: own.find((s) => s.picture),
      fresh: own.filter((s) => s.created > since).length,
      waiting: own.filter((s) => !s.answer).length,
    };
  });
}

/** What happened, in one line. */
export function newsLine(n: ProjectNews): string {
  if (!n.latest) return "Nothing presented here yet.";
  if (n.fresh === 0) return `Nothing new. Last: ${n.latest.title}`;
  return n.fresh === 1 ? n.latest.title : `${n.latest.title} (and ${n.fresh - 1} more)`;
}

/** What comes next, in one line; empty when nobody said. */
export function nextLine(n: ProjectNews): string {
  if (n.waiting) return n.waiting === 1 ? "your answer" : `your answers (${n.waiting})`;
  const l = n.latest;
  if (l?.answer?.verdict === "rework") return `rework: “${l.answer.text}”`;
  return l?.next ?? "";
}

/** The director's answer in their own terms, for the recap. */
export function answerLabel(s: Slide): string {
  if (!s.answer) return "Not answered yet";
  if (s.answer.verdict === "accept") return "Accepted";
  if (s.answer.verdict === "choose") return s.answer.text;
  return `${s.kind === "decision" ? "Something else" : "Rework"}: “${s.answer.text}”`;
}
