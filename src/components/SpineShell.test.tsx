import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  openPanel: vi.fn(),
  initTasks: vi.fn(async () => {}),
  syncList: vi.fn(async () => {}),
}));

vi.mock("@/stores/workspace-store", () => ({
  useWorkspaceStore: (selector: (value: { setLeftRail: () => void; openPanel: typeof h.openPanel }) => unknown) =>
    selector({ setLeftRail: vi.fn(), openPanel: h.openPanel }),
}));

vi.mock("@/stores/task-store", () => ({
  useTaskStore: (
    selector: (value: { init: typeof h.initTasks; syncList: typeof h.syncList }) => unknown
  ) => selector({ init: h.initTasks, syncList: h.syncList }),
}));

vi.mock("@/stores/boardroom-store", () => ({
  useBoardroomStore: (selector: (value: { slides: []; projects: []; since: null }) => unknown) =>
    selector({ slides: [], projects: [], since: null }),
}));

vi.mock("@/lib/vitals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/vitals")>();
  return { ...actual, useVitals: () => null };
});

import { SpineShell } from "./SpineShell";

afterEach(cleanup);

describe("flow spine", () => {
  it("offers a visible NEW TASK entry that opens the task creator", () => {
    render(<SpineShell />);

    const tasks = screen.getByRole("button", { name: "NEW TASK" });
    expect(tasks).toBeInTheDocument();
    tasks.click();

    expect(h.openPanel).toHaveBeenCalledWith("task", { title: "Task Space" });
  });

  it("keeps the task list fresh with no Task Space window open", () => {
    vi.useFakeTimers();
    try {
      h.syncList.mockClear();
      render(<SpineShell />);
      expect(h.syncList).not.toHaveBeenCalled();

      vi.advanceTimersByTime(8000);
      expect(h.syncList).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event("focus"));
      expect(h.syncList).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
