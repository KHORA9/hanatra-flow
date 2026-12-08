import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  status: vi.fn(),
  diff: vi.fn(),
  remove: vi.fn(),
  getSetting: vi.fn(),
}));

vi.mock("@/lib/tasks", () => ({
  tasksApi: {
    list: mocks.list,
    create: mocks.create,
    status: mocks.status,
    diff: mocks.diff,
    remove: mocks.remove,
  },
}));

vi.mock("@/lib/api", () => ({
  api: { getSetting: mocks.getSetting },
}));

import { useTaskStore } from "./task-store";
import type { TaskStatus, TaskWorktree } from "@/lib/tasks";

const task: TaskWorktree = {
  id: "t1",
  repo: "D:/proj",
  name: "Login fix",
  slug: "login-fix",
  path: "D:/proj-tasks/login-fix",
  branch: "flow/task/login-fix",
  base: "HEAD",
  created_at: "2026-12-07T00:00:00Z",
  shared_deps: 0,
};

const status: TaskStatus = {
  id: "t1",
  branch: "flow/task/login-fix",
  ahead: 1,
  behind: 0,
  upstream: "origin/flow/task/login-fix",
  dirty: true,
  changed: [{ path: "src/App.tsx", code: " M" }],
  changed_truncated: false,
  missing: false,
  error: null,
};

const reset = () =>
  useTaskStore.setState({
    repo: null,
    tasks: [],
    statuses: {},
    statusVersion: 0,
    loading: false,
    creating: false,
    removing: null,
    error: null,
  });

describe("task-store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reset();
  });

  it("reads the project folder, lists tasks and loads each status", async () => {
    mocks.getSetting.mockResolvedValue({ value: "D:/proj" });
    mocks.list.mockResolvedValue([task]);
    mocks.status.mockResolvedValue(status);

    await useTaskStore.getState().init();

    expect(mocks.getSetting).toHaveBeenCalledWith("terminal-cwd");
    expect(mocks.list).toHaveBeenCalledWith("D:/proj");
    expect(useTaskStore.getState().tasks).toHaveLength(1);
    expect(useTaskStore.getState().statuses.t1?.ahead).toBe(1);
    expect(useTaskStore.getState().statuses.t1?.changed[0].path).toBe("src/App.tsx");
    expect(useTaskStore.getState().statusVersion).toBe(1);
  });

  it("explains what is missing when no project folder is set", async () => {
    mocks.getSetting.mockResolvedValue({ value: "" });

    await useTaskStore.getState().init();

    expect(useTaskStore.getState().repo).toBeNull();
    expect(useTaskStore.getState().error).toContain("Set a project folder");
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("creates a task, prepends it and refreshes its status", async () => {
    useTaskStore.setState({ repo: "D:/proj" });
    mocks.create.mockResolvedValue(task);
    mocks.status.mockResolvedValue(status);

    const created = await useTaskStore.getState().create("  Login fix ", "", false);

    expect(created?.id).toBe("t1");
    expect(mocks.create).toHaveBeenCalledWith("D:/proj", "Login fix", "", false);
    expect(useTaskStore.getState().tasks[0].id).toBe("t1");
    expect(useTaskStore.getState().statuses.t1).toBeDefined();
  });

  it("surfaces git failures without pretending the task exists", async () => {
    useTaskStore.setState({ repo: "D:/proj" });
    mocks.create.mockRejectedValue("Branch flow/task/login-fix already exists.");

    const created = await useTaskStore.getState().create("Login fix", "HEAD", false);

    expect(created).toBeNull();
    expect(useTaskStore.getState().error).toContain("already exists");
    expect(useTaskStore.getState().tasks).toHaveLength(0);
  });

  it("removes a task only after the backend confirms", async () => {
    useTaskStore.setState({ repo: "D:/proj", tasks: [task], statuses: { t1: status } });
    mocks.remove.mockResolvedValue("Removed");

    const ok = await useTaskStore.getState().remove("t1");

    expect(ok).toBe(true);
    expect(mocks.remove).toHaveBeenCalledWith("t1", false);
    expect(useTaskStore.getState().tasks).toHaveLength(0);
    expect(useTaskStore.getState().statuses.t1).toBeUndefined();
  });

  it("keeps the task registered when removal is refused (dirty tree)", async () => {
    useTaskStore.setState({ repo: "D:/proj", tasks: [task] });
    mocks.remove.mockRejectedValue("This task has uncommitted changes.");

    const ok = await useTaskStore.getState().remove("t1");

    expect(ok).toBe(false);
    expect(useTaskStore.getState().tasks).toHaveLength(1);
    expect(useTaskStore.getState().error).toContain("uncommitted");
  });
});
