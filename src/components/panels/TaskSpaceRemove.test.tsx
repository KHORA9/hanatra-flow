import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/lib/api", () => ({
  api: { getSetting: vi.fn(async () => ({ value: null })), saveSetting: vi.fn(async () => {}) },
}));

vi.mock("@/lib/use-task-changes", () => ({
  useTaskChanges: () => ({
    changes: [],
    loading: false,
    error: null,
    truncated: false,
    reload: vi.fn(),
  }),
}));

const storeMocks = vi.hoisted(() => ({
  remove: vi.fn(async () => ({
    folder_removed: true,
    branch: "flow/task/login-fix",
    branch_outcome: { kind: "removed" },
  })),
}));

vi.mock("@/stores/task-store", () => {
  const state = {
    repo: "D:/demo-project",
    tasks: [
      {
        id: "t1",
        repo: "D:/demo-project",
        name: "Login fix",
        slug: "login-fix",
        path: "D:/demo-project-tasks/login-fix",
        branch: "flow/task/login-fix",
        base: "abc",
        created_at: "2026-12-08T00:00:00Z",
        shared_deps: 0,
      },
    ],
    statuses: {},
    statusVersion: 0,
    loading: false,
    creating: false,
    removing: null,
    error: null,
    notice: null,
    init: vi.fn(async () => {}),
    syncList: vi.fn(async () => {}),
    clearNotice: vi.fn(),
    refresh: vi.fn(async () => {}),
    refreshStatus: vi.fn(async () => {}),
    create: vi.fn(async () => null),
    remove: storeMocks.remove,
    clearError: vi.fn(),
  };
  return { useTaskStore: (selector: (value: typeof state) => unknown) => selector(state) };
});

vi.mock("@/stores/workspace-store", () => {
  const state = {
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    patchPanelMeta: vi.fn(),
  };
  return { useWorkspaceStore: { getState: () => state } };
});

vi.mock("@/components/panels/TerminalPanel", () => ({
  TerminalPanelContent: () => null,
}));
vi.mock("@/components/panels/ReviewRoom", () => ({
  ReviewRoom: () => null,
}));
vi.mock("@/components/panels/ClaudeChatPanel", () => ({
  ClaudeChatPanel: () => null,
}));

import { TaskSpacePanelContent } from "./TaskSpacePanel";

afterEach(cleanup);

describe("removing a task", () => {
  it("keeps the branch unless the director ticks Remove branch too", async () => {
    render(<TaskSpacePanelContent panelId="p" taskId="t1" />);
    fireEvent.click(screen.getByTitle("Remove this task workspace"));
    const branchBox = screen.getByRole("checkbox", { name: /Remove branch/ });
    expect(branchBox).not.toBeChecked();
    expect(screen.getByText(/keeps it anyway if it holds saved changes/)).toBeInTheDocument();

    fireEvent.click(branchBox);
    fireEvent.click(screen.getByRole("button", { name: /^Remove$/ }));

    await waitFor(() => expect(storeMocks.remove).toHaveBeenCalledWith("t1", false, true));
  });
});
