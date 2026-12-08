import { invoke } from "@tauri-apps/api/core";

/** One job on the Tonight list (src-tauri/src/night.rs). */
export interface NightJob {
  id: string;
  project: string;
  task: string;
  done: string;
  status: "waiting" | "queued" | "running" | "ready" | "kept" | "discarded" | "failed";
  createdAt: number;
  summary: string | null;
  error: string | null;
  changedFiles: number | null;
  slideId: string | null;
  finishedAt: number | null;
}

export interface Tonight {
  jobs: NightJob[];
  projects: string[];
  startHour: number;
  maxJobs: number;
  lockReady: boolean;
}

export const tonight = () => invoke<Tonight>("cmd_night_tonight");
export const addNightJob = (project: string, task: string, done: string) => invoke<NightJob>("cmd_night_add", { project, task, done });
export const removeNightJob = (id: string) => invoke<void>("cmd_night_remove", { id });
export const startNightNow = () => invoke<void>("cmd_night_start_now");

/** What a job's state means, in the director's words. */
export function statusLabel(job: NightJob): { icon: string; text: string; tone: "wait" | "work" | "you" | "done" | "bad" } {
  switch (job.status) {
    case "waiting":
      return { icon: "⏳", text: "Waiting for tonight", tone: "wait" };
    case "queued":
      return { icon: "🌙", text: "Handed to the night shift", tone: "work" };
    case "running":
      return { icon: "🌙", text: "Working on it", tone: "work" };
    case "ready":
      return { icon: "✅", text: "Ready for you in the Boardroom", tone: "you" };
    case "failed":
      return job.slideId
        ? { icon: "⚠️", text: "Didn't get done: see the Boardroom", tone: "bad" }
        : { icon: "⚠️", text: "Couldn't start", tone: "bad" };
    case "kept":
      return { icon: "📦", text: "Kept to one side, ready to add when you say", tone: "done" };
    case "discarded":
      return { icon: "🗑️", text: "Thrown away", tone: "done" };
  }
}

/** Jobs that still count toward tonight's limit. */
export const openJobs = (jobs: NightJob[]) => jobs.filter((j) => ["waiting", "queued", "running"].includes(j.status)).length;

/** "01:00" */
export const startTime = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
