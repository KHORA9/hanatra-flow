import { invoke } from "@tauri-apps/api/core";
import type { ReviewSide } from "@/lib/review";

export interface ReviewNote {
  id: string;
  task_id: string;
  file: string;
  side: ReviewSide;
  line: number;
  end_line: number | null;
  text: string;
  anchor: string;
  /** 0 or 1 — SQLite has no boolean. */
  resolved: number;
  created_at: string;
}

export const reviewApi = {
  list: (taskId: string) => invoke<ReviewNote[]>("cmd_review_list", { taskId }),
  add: (input: {
    taskId: string;
    file: string;
    side: ReviewSide;
    line: number;
    endLine: number | null;
    text: string;
    anchor: string;
  }) =>
    invoke<ReviewNote>("cmd_review_add", {
      taskId: input.taskId,
      file: input.file,
      side: input.side,
      line: input.line,
      endLine: input.endLine,
      text: input.text,
      anchor: input.anchor,
    }),
  resolve: (id: string, resolved: boolean) =>
    invoke<void>("cmd_review_resolve", { id, resolved }),
  remove: (id: string) => invoke<void>("cmd_review_delete", { id }),
};
