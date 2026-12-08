import { invoke } from "@tauri-apps/api/core";

/** One task workspace: a real git worktree with its own folder and branch. */
export interface TaskWorktree {
  id: string;
  repo: string;
  name: string;
  slug: string;
  path: string;
  branch: string;
  base: string;
  created_at: string;
  /** 1 when the repo's node_modules was junctioned into this folder. */
  shared_deps: number;
}

export interface ChangedFile {
  path: string;
  /** Two-char git porcelain code: "M ", " M", "??", "R ", … */
  code: string;
}

export interface TaskChanges {
  files: ChangedFile[];
  /** The backend hit its 500-file safety cap. */
  truncated: boolean;
}

export interface TaskStatus {
  id: string;
  branch: string;
  ahead: number | null;
  behind: number | null;
  upstream: string | null;
  dirty: boolean;
  changed: ChangedFile[];
  changed_truncated: boolean;
  missing: boolean;
  error: string | null;
}

export interface TaskDiff {
  file: string;
  diff: string;
  truncated: boolean;
}

/** What happened to a task's branch on removal (mirrors the Rust enum). */
export type BranchOutcome =
  | { kind: "removed" }
  | { kind: "kept_by_choice" }
  | { kind: "has_commits"; count: number }
  | { kind: "only_copy"; count: number }
  | { kind: "checked_out_elsewhere" }
  | { kind: "current_branch" }
  | { kind: "not_found" }
  | { kind: "moved" }
  | { kind: "check_failed"; reason: string };

export interface RemoveResult {
  folder_removed: boolean;
  branch: string;
  branch_outcome: BranchOutcome;
}

/** Longest task note, matching the backend limit. */
export const MAX_BRIEF_CHARS = 2000;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** One plain sentence about the branch after a removal. */
export function branchOutcomeText(result: RemoveResult): string {
  const o = result.branch_outcome;
  switch (o.kind) {
    case "removed":
      return "Task and its branch removed.";
    case "kept_by_choice":
      return "Task removed. Its branch is kept.";
    case "has_commits":
      return `Task removed. Branch kept: it has ${plural(o.count, "saved change")} of its own.`;
    case "only_copy":
      return `Task removed. Branch kept: it is the only copy of ${plural(o.count, "older saved change")}.`;
    case "checked_out_elsewhere":
      return "Task removed. Branch kept: it is open in another folder.";
    case "current_branch":
      return "Task removed. Branch kept: your project is on it right now.";
    case "not_found":
      return "Task removed. Its branch was already gone.";
    case "moved":
      return "Task removed. Branch kept: it changed while removing.";
    case "check_failed":
      return `Task removed. Branch kept: Flow couldn't confirm it was safe (${o.reason}).`;
  }
}

export const tasksApi = {
  list: (repo: string) => invoke<TaskWorktree[]>("cmd_task_list", { repo }),
  create: (repo: string, name: string, base: string, shareDeps: boolean, brief = "") =>
    invoke<TaskWorktree>("cmd_task_create", {
      repo,
      name,
      base: base.trim() || null,
      shareDeps,
      brief: brief.trim() || null,
    }),
  status: (id: string) => invoke<TaskStatus>("cmd_task_status", { id }),
  /** All changes since the task's cut point, committed or not. */
  changes: (id: string) => invoke<TaskChanges>("cmd_task_changes", { id }),
  diff: (id: string, file: string) => invoke<TaskDiff>("cmd_task_diff", { id, file }),
  remove: (id: string, force = false, deleteBranch = false) =>
    invoke<RemoveResult>("cmd_task_remove", { id, force, deleteBranch }),
};

/** Porcelain code → a short human label. */
export function changeLabel(code: string): string {
  const x = code[0] ?? " ";
  const y = code[1] ?? " ";
  if (code === "??") return "new";
  if (x === "R") return "renamed";
  if (x === "C") return "copied";
  if (x === "A") return "added";
  if (x === "D" || y === "D") return "deleted";
  if (x === "U" || y === "U" || code === "UU") return "conflict";
  if (y === "M" || x === "M") return "modified";
  if (x === "T" || y === "T") return "type";
  return "changed";
}
