import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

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

vi.mock("@/stores/task-store", () => {
  const state = {
    repo: "D:/demo-project",
    tasks: [],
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
    remove: vi.fn(async () => null),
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

describe("task space empty state", () => {
  it("tells the director how to make the first task and where it appears", () => {
    render(<TaskSpacePanelContent panelId="test-panel" />);

    expect(screen.getByText("Make your first task")).toBeInTheDocument();
    expect(screen.getByText("Start here")).toBeInTheDocument();
    expect(screen.getByText("No tasks yet")).toBeInTheDocument();
    expect(screen.getByText(/Type a name in the box above/)).toBeInTheDocument();
    expect(screen.getByText("Create", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText(/head link/)).toBeInTheDocument();
    expect(screen.getByLabelText("Task name")).toHaveFocus();
    expect(screen.getByRole("button", { name: /Create/ })).toBeDisabled();
    expect(screen.getByLabelText("Task note")).toHaveAttribute("maxLength", "2000");
  });
});
