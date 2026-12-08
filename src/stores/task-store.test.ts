import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  status: vi.fn(),
  diff: vi.fn(),
  remove: vi.fn(),
  getSetting: vi.fn(),
}));

vi.mock("@/lib/tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tasks")>()),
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
    expect(mocks.create).toHaveBeenCalledWith("D:/proj", "Login fix", "", false, "");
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
    mocks.remove.mockResolvedValue({
      folder_removed: true,
      branch: "flow/task/login-fix",
      branch_outcome: { kind: "kept_by_choice" },
    });

    const ok = await useTaskStore.getState().remove("t1");

    expect(ok?.folder_removed).toBe(true);
    expect(mocks.remove).toHaveBeenCalledWith("t1", false, false);
    expect(useTaskStore.getState().notice).toBeNull();
    expect(useTaskStore.getState().tasks).toHaveLength(0);
    expect(useTaskStore.getState().statuses.t1).toBeUndefined();
  });

  it("keeps the task registered when removal is refused (dirty tree)", async () => {
    useTaskStore.setState({ repo: "D:/proj", tasks: [task] });
    mocks.remove.mockRejectedValue("This task has uncommitted changes.");

    const ok = await useTaskStore.getState().remove("t1");

    expect(ok).toBeNull();
    expect(useTaskStore.getState().tasks).toHaveLength(1);
    expect(useTaskStore.getState().error).toContain("uncommitted");
  });
  it("says plainly why a branch was kept when removal was asked to take it", async () => {
    useTaskStore.setState({ repo: "D:/proj", tasks: [task], statuses: { t1: status } });
    mocks.remove.mockResolvedValue({
      folder_removed: true,
      branch: "flow/task/login-fix",
      branch_outcome: { kind: "has_commits", count: 2 },
    });

    const result = await useTaskStore.getState().remove("t1", false, true);

    expect(mocks.remove).toHaveBeenCalledWith("t1", false, true);
    expect(result?.branch_outcome.kind).toBe("has_commits");
    expect(useTaskStore.getState().notice).toBe(
      "Task removed. Branch kept: it has 2 saved changes of its own."
    );
    expect(useTaskStore.getState().tasks).toHaveLength(0);
  });

  it("passes the task note through on create", async () => {
    useTaskStore.setState({ repo: "D:/proj" });
    mocks.create.mockResolvedValue(task);
    mocks.status.mockResolvedValue(status);

    await useTaskStore.getState().create("Login fix", "", false, "Fix the redirect loop");

    expect(mocks.create).toHaveBeenCalledWith("D:/proj", "Login fix", "", false, "Fix the redirect loop");
  });

  it("never lets a slow list undo a create that finished meanwhile", async () => {
    useTaskStore.setState({ repo: "D:/proj", tasks: [], statuses: {} });
    let answer: (v: unknown) => void = () => {};
    mocks.list.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const pending = useTaskStore.getState().syncList();
    useTaskStore.setState({ tasks: [task] }); // a create lands mid-flight
    answer([]);
    await pending;

    expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(["t1"]);
  });

  it("picks up a task made on the tablet without re-reading known statuses", async () => {
    const other = { ...task, id: "t2", name: "From tablet" };
    useTaskStore.setState({ repo: "D:/proj", tasks: [task], statuses: { t1: status } });
    mocks.list.mockResolvedValue([other, task]);
    mocks.status.mockResolvedValue({ ...status, id: "t2" });
    mocks.status.mockClear();

    await useTaskStore.getState().syncList();

    expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(["t2", "t1"]);
    expect(mocks.status).toHaveBeenCalledTimes(1);
    expect(mocks.status).toHaveBeenCalledWith("t2");
  });
});
