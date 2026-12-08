import { create } from "zustand";
import { api } from "@/lib/api";
import { tasksApi, type TaskStatus, type TaskWorktree } from "@/lib/tasks";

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

  /** Resolve the project folder once, then list its task workspaces. */
  init: () => Promise<void>;
  refresh: () => Promise<void>;
  refreshStatus: (id: string) => Promise<void>;
  create: (name: string, base: string, shareDeps: boolean) => Promise<TaskWorktree | null>;
  remove: (id: string, force?: boolean) => Promise<boolean>;
  clearError: () => void;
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

  create: async (name, base, shareDeps) => {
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
      const task = await tasksApi.create(repo, trimmed, base, shareDeps);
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

  remove: async (id, force = false) => {
    set({ removing: id, error: null });
    try {
      await tasksApi.remove(id, force);
      set((s) => {
        const statuses = { ...s.statuses };
        delete statuses[id];
        return { tasks: s.tasks.filter((t) => t.id !== id), statuses };
      });
      return true;
    } catch (e) {
      set({ error: String(e) });
      return false;
    } finally {
      set({ removing: null });
    }
  },

  clearError: () => set({ error: null }),
}));

// Dev/smoke hook — same pattern as the workspace store so a browser-driven
// check can seed tasks without the native runtime.
if (typeof window !== "undefined") {
  (window as unknown as { __HANATRA_FLOW_TASK_STORE__: typeof useTaskStore }).__HANATRA_FLOW_TASK_STORE__ =
    useTaskStore;
}
