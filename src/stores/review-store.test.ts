import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  add: vi.fn(),
  resolve: vi.fn(),
  remove: vi.fn(),
  write: vi.fn(),
}));

vi.mock("@/lib/review-notes", () => ({
  reviewApi: {
    list: mocks.list,
    add: mocks.add,
    resolve: mocks.resolve,
    remove: mocks.remove,
  },
}));

vi.mock("@/lib/terminal-input", () => ({
  writeToTerminal: mocks.write,
}));

import { useReviewStore } from "./review-store";
import type { ReviewNote } from "@/lib/review-notes";

const note: ReviewNote = {
  id: "n1",
  task_id: "t1",
  file: "src/App.tsx",
  side: "new",
  line: 12,
  end_line: null,
  text: "keep the timeout",
  anchor: "const timeout = 30",
  resolved: 0,
  created_at: "2026-12-07T00:00:00Z",
};

const other: ReviewNote = {
  ...note,
  id: "n2",
  task_id: "t2",
  file: "src/Other.tsx",
  text: "other task note",
};

const reset = () =>
  useReviewStore.setState({
    notesByTask: {},
    loading: false,
    sending: false,
    error: null,
  });

describe("review-store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reset();
  });

  it("loads notes for each task without touching the other", async () => {
    mocks.list.mockImplementation(async (taskId: string) =>
      taskId === "t1" ? [note] : [other]
    );
    await useReviewStore.getState().load("t1");
    await useReviewStore.getState().load("t2");

    expect(useReviewStore.getState().notesByTask.t1).toHaveLength(1);
    expect(useReviewStore.getState().notesByTask.t2[0].id).toBe("n2");
  });

  it("adds a note to its own task while another task has notes", async () => {
    useReviewStore.setState({ notesByTask: { t2: [other] } });
    mocks.add.mockResolvedValue(note);
    const added = await useReviewStore.getState().add({
      taskId: "t1",
      file: "src/App.tsx",
      side: "new",
      line: 12,
      endLine: null,
      text: "  keep the timeout  ",
      anchor: "const timeout = 30",
    });
    expect(added?.id).toBe("n1");
    expect(mocks.add).toHaveBeenCalledWith(
      expect.objectContaining({ text: "keep the timeout" })
    );
    expect(useReviewStore.getState().notesByTask.t1).toHaveLength(1);
    expect(useReviewStore.getState().notesByTask.t2).toHaveLength(1);
  });

  it("refuses an empty note without calling the backend", async () => {
    const added = await useReviewStore.getState().add({
      taskId: "t1",
      file: "a.ts",
      side: "new",
      line: 1,
      endLine: null,
      text: "   ",
      anchor: "",
    });
    expect(added).toBeNull();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(useReviewStore.getState().error).toContain("Write the note");
  });

  it("resolves optimistically and rolls back on failure", async () => {
    useReviewStore.setState({ notesByTask: { t1: [note], t2: [other] } });
    mocks.resolve.mockResolvedValue(undefined);
    await useReviewStore.getState().setResolved("n1", true);
    expect(useReviewStore.getState().notesByTask.t1[0].resolved).toBe(1);
    expect(useReviewStore.getState().notesByTask.t2[0].resolved).toBe(0);

    mocks.resolve.mockRejectedValue("offline");
    await useReviewStore.getState().setResolved("n1", false);
    expect(useReviewStore.getState().notesByTask.t1[0].resolved).toBe(1);
    expect(useReviewStore.getState().error).toContain("offline");
  });

  it("deletes only the addressed note", async () => {
    useReviewStore.setState({ notesByTask: { t1: [note], t2: [other] } });
    mocks.remove.mockResolvedValue(undefined);
    await useReviewStore.getState().remove("n1");
    expect(useReviewStore.getState().notesByTask.t1).toHaveLength(0);
    expect(useReviewStore.getState().notesByTask.t2).toHaveLength(1);
  });

  it("sends the batch into a running area, and explains when it is not", async () => {
    mocks.write.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(await useReviewStore.getState().send("area-1", "notes")).toBe(true);
    expect(mocks.write).toHaveBeenCalledWith("area-1", "notes");

    expect(await useReviewStore.getState().send("area-2", "notes")).toBe(false);
    expect(useReviewStore.getState().error).toContain("not running");
  });
});
