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

export const tasksApi = {
  list: (repo: string) => invoke<TaskWorktree[]>("cmd_task_list", { repo }),
  create: (repo: string, name: string, base: string, shareDeps: boolean) =>
    invoke<TaskWorktree>("cmd_task_create", {
      repo,
      name,
      base: base.trim() || null,
      shareDeps,
    }),
  status: (id: string) => invoke<TaskStatus>("cmd_task_status", { id }),
  /** All changes since the task's cut point, committed or not. */
  changes: (id: string) => invoke<TaskChanges>("cmd_task_changes", { id }),
  diff: (id: string, file: string) => invoke<TaskDiff>("cmd_task_diff", { id, file }),
  remove: (id: string, force = false) => invoke<string>("cmd_task_remove", { id, force }),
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
