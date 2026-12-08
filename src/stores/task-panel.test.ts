import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetWorkspaceStoreForTests,
  parseLayout,
  serializeLayout,
  useWorkspaceStore,
} from "./workspace-store";

describe("task workspace panels", () => {
  beforeEach(() => {
    __resetWorkspaceStoreForTests();
    vi.stubGlobal("innerWidth", 1400);
    vi.stubGlobal("innerHeight", 900);
  });

  it("opens one panel per task and reuses it", () => {
    const s = () => useWorkspaceStore.getState();
    s().openPanel("task", { taskId: "t1", title: "Login fix" });
    const first = s().panels[0];
    expect(first.type).toBe("task");
    expect(first.width).toBeGreaterThan(800);

    s().openPanel("task", { taskId: "t1", title: "Login fix" });
    expect(s().panels).toHaveLength(1);
    expect(s().activePanelId).toBe(first.id);

    s().openPanel("task", { taskId: "t2", title: "Docs" });
    expect(s().panels).toHaveLength(2);
  });

  it("reuses one blank task creator instead of stacking copies", () => {
    const s = () => useWorkspaceStore.getState();
    s().openPanel("task", { title: "Task Space" });
    const first = s().panels[0];

    s().openPanel("task", { title: "Task Space" });
    expect(s().panels).toHaveLength(1);
    expect(s().activePanelId).toBe(first.id);
  });

  it("persists and restores a task panel with its task id", () => {
    useWorkspaceStore.getState().openPanel("task", { taskId: "t1", title: "Login fix" });
    const raw = serializeLayout(useWorkspaceStore.getState().toLayoutSnapshot());
    const parsed = parseLayout(raw);

    expect(parsed?.panels).toHaveLength(1);
    expect(parsed?.panels[0].type).toBe("task");
    expect(parsed?.panels[0].meta?.taskId).toBe("t1");
  });
});
