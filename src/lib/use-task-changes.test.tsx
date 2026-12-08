import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ changes: vi.fn() }));

vi.mock("@/lib/tasks", () => ({
  tasksApi: { changes: mocks.changes },
}));

import { useTaskChanges } from "./use-task-changes";

const result = (name: string, truncated = false) => ({
  files: [{ path: name, code: "M " }],
  truncated,
});

describe("useTaskChanges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refetches when the status object is replaced with the same values", async () => {
    mocks.changes
      .mockResolvedValueOnce(result("a.ts"))
      .mockResolvedValueOnce(result("b.ts"));

    const status = { dirty: false, ahead: 1 };
    const { result: hook, rerender } = renderHook(
      ({ token }: { token: unknown }) => useTaskChanges("t1", token),
      { initialProps: { token: status } }
    );

    await waitFor(() => expect(hook.current.changes[0]?.path).toBe("a.ts"));
    expect(mocks.changes).toHaveBeenCalledTimes(1);

    // A refresh produces a new object even though its values are unchanged.
    rerender({ token: { ...status } });
    await waitFor(() => expect(hook.current.changes[0]?.path).toBe("b.ts"));
    expect(mocks.changes).toHaveBeenCalledTimes(2);
  });

  it("reloads on demand and reports the backend cap", async () => {
    mocks.changes.mockResolvedValue(result("big.ts", true));
    const { result: hook } = renderHook(() => useTaskChanges("t1", null));
    await waitFor(() => expect(hook.current.truncated).toBe(true));

    mocks.changes.mockResolvedValue(result("next.ts"));
    act(() => hook.current.reload());
    await waitFor(() => expect(hook.current.changes[0]?.path).toBe("next.ts"));
  });

  it("clears without calling the backend when there is no task", async () => {
    const { result: hook } = renderHook(() => useTaskChanges(null, null));
    await waitFor(() => expect(hook.current.loading).toBe(false));
    expect(hook.current.changes).toEqual([]);
    expect(mocks.changes).not.toHaveBeenCalled();
  });
});
