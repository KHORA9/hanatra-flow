import { create } from "zustand";
import { api } from "@/lib/api";
import {
  branchOutcomeText,
  tasksApi,
  type RemoveResult,
  type TaskStatus,
  type TaskWorktree,
} from "@/lib/tasks";

/** The folder terminals already open in — task workspaces use the same root. */
const CWD_SETTING = "terminal-cwd";

interface TaskState {
  repo: string | null;
  tasks: TaskWorktree[];
  statuses: Record<string, TaskStatus>;
  /** Bumped on every status read so base-aware review lists always refresh. */
  statusVersion: number;
  loading: boolean;
  creating: boolean;
  removing: string | null;
  error: string | null;
  /** A plain, non-error message after a removal (what happened to the branch). */
  notice: string | null;

  /** Resolve the project folder once, then list its task workspaces. */
  init: () => Promise<void>;
  refresh: () => Promise<void>;
  refreshStatus: (id: string) => Promise<void>;
  create: (
    name: string,
    base: string,
    shareDeps: boolean,
    brief?: string
  ) => Promise<TaskWorktree | null>;
  remove: (id: string, force?: boolean, deleteBranch?: boolean) => Promise<RemoveResult | null>;
  /** Pick up tasks made elsewhere (the tablet) without re-reading every status. */
  syncList: () => Promise<void>;
  clearError: () => void;
  clearNotice: () => void;
}

export const useTaskStore = create<TaskState>((set, get) => ({
  repo: null,
  tasks: [],
  statuses: {},
  statusVersion: 0,
  loading: false,
  creating: false,
  removing: null,
  error: null,
  notice: null,

  init: async () => {
    if (get().repo) {
      await get().refresh();
      return;
    }
    let repo = "";
    try {
      const { value } = await api.getSetting(CWD_SETTING);
      repo = (value || "").trim();
    } catch {
      /* no setting — shown as an actionable error below */
    }
    if (!repo) {
      set({ error: "Set a project folder in Settings first — task spaces are cut from it." });
      return;
    }
    set({ repo });
    await get().refresh();
  },

  refresh: async () => {
    const repo = get().repo;
    if (!repo) return;
    set({ loading: true });
    try {
      const tasks = await tasksApi.list(repo);
      set({ tasks, error: null });
      await Promise.all(tasks.map((t) => get().refreshStatus(t.id)));
    } catch (e) {
      set({ error: String(e) });
    } finally {
      set({ loading: false });
    }
  },

  refreshStatus: async (id) => {
    try {
      const status = await tasksApi.status(id);
      set((s) => ({
        statuses: { ...s.statuses, [id]: status },
        statusVersion: s.statusVersion + 1,
      }));
    } catch (e) {
      set({ error: String(e) });
    }
  },

  create: async (name, base, shareDeps, brief = "") => {
    const repo = get().repo;
    if (!repo) {
      set({ error: "Set a project folder in Settings first." });
      return null;
    }
    const trimmed = name.trim();
    if (!trimmed) {
      set({ error: "Give this task a name." });
      return null;
    }
    set({ creating: true, error: null });
    try {
      const task = await tasksApi.create(repo, trimmed, base, shareDeps, brief);
      set((s) => ({ tasks: [task, ...s.tasks] }));
      await get().refreshStatus(task.id);
      return task;
    } catch (e) {
      set({ error: String(e) });
      return null;
    } finally {
      set({ creating: false });
    }
  },

  remove: async (id, force = false, deleteBranch = false) => {
    set({ removing: id, error: null, notice: null });
    try {
      const result = await tasksApi.remove(id, force, deleteBranch);
      set((s) => {
        const statuses = { ...s.statuses };
        delete statuses[id];
        return {
          tasks: s.tasks.filter((t) => t.id !== id),
          statuses,
          notice: deleteBranch ? branchOutcomeText(result) : null,
        };
      });
      return result;
    } catch (e) {
      set({ error: String(e) });
      return null;
    } finally {
      set({ removing: null });
    }
  },

  syncList: async () => {
    const repo = get().repo;
    const busy = () => get().loading || get().creating || Boolean(get().removing);
    if (!repo || busy()) return;
    const before = get().tasks;
    try {
      const listed = await tasksApi.list(repo);
      // A create or remove that landed while this list was in flight wins:
      // never overwrite it with the older answer.
      if (busy() || get().tasks !== before) return;
      const known = new Set(get().tasks.map((t) => t.id));
      const same =
        listed.length === known.size && listed.every((t) => known.has(t.id));
      if (same) return;
      const fresh = listed.filter((t) => !get().statuses[t.id]);
      set({ tasks: listed });
      await Promise.all(fresh.map((t) => get().refreshStatus(t.id)));
    } catch {
      /* a missed poll is retried on the next tick */
    }
  },

  clearError: () => set({ error: null }),
  clearNotice: () => set({ notice: null }),
}));

// Dev/smoke hook — same pattern as the workspace store so a browser-driven
// check can seed tasks without the native runtime.
if (typeof window !== "undefined") {
  (window as unknown as { __HANATRA_FLOW_TASK_STORE__: typeof useTaskStore }).__HANATRA_FLOW_TASK_STORE__ =
    useTaskStore;
}
