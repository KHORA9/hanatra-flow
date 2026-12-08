import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  state: vi.fn(),
  send: vi.fn(),
  stop: vi.fn(),
  reset: vi.fn(),
}));

vi.mock("@/lib/claude-chat", () => ({ claudeChatApi: api }));

import { useClaudeChatStore } from "@/stores/claude-chat-store";

const SESSION = "f783ca95-979c-4550-bd72-bfe728c271db";

function message(id: string, role: "user" | "assistant", content: string) {
  return {
    id,
    task_id: "task-1",
    role,
    content,
    created_at: "2026-12-07T23:00:00.000Z",
  };
}

beforeEach(() => {
  api.state.mockReset();
  api.send.mockReset();
  api.stop.mockReset();
  api.reset.mockReset();
  api.stop.mockResolvedValue({ stopped: true });
  useClaudeChatStore.setState({ byTask: {} });
});

describe("claude chat store", () => {
  it("loads a persisted transcript and session", async () => {
    api.state.mockResolvedValue({
      messages: [message("m1", "user", "hello"), message("m2", "assistant", "hi")],
      session_id: SESSION,
      busy: false,
      available: true,
    });

    await useClaudeChatStore.getState().load("task-1");

    const thread = useClaudeChatStore.getState().byTask["task-1"];
    expect(thread.messages.map((m) => m.content)).toEqual(["hello", "hi"]);
    expect(thread.sessionId).toBe(SESSION);
    expect(thread.loading).toBe(false);
    expect(thread.error).toBeNull();
  });

  it("streams a reply onto the optimistic turn and reconciles after done", async () => {
    let emit: ((event: unknown) => void) | undefined;
    api.send.mockImplementation(
      (_id: string, _text: string, cb: (event: unknown) => void) => {
        emit = cb;
        return () => {};
      }
    );
    api.state.mockResolvedValue({
      messages: [message("saved-user", "user", "why?")],
      session_id: SESSION,
      busy: false,
      available: true,
    });

    useClaudeChatStore.getState().send("task-1", "why?");
    let thread = useClaudeChatStore.getState().byTask["task-1"];
    expect(thread.sending).toBe(true);
    expect(thread.messages).toHaveLength(2);
    expect(thread.messages[0].content).toBe("why?");

    emit?.({ session: SESSION });
    emit?.({ tool: "Read" });
    thread = useClaudeChatStore.getState().byTask["task-1"];
    expect(thread.sessionId).toBe(SESSION);
    expect(thread.activity).toBe("Read");

    emit?.({ text: "Because." });
    thread = useClaudeChatStore.getState().byTask["task-1"];
    expect(thread.messages[1].content).toBe("Because.");
    expect(thread.activity).toBeNull();

    emit?.({ done: true, content: "Because." });
    expect(useClaudeChatStore.getState().byTask["task-1"].sending).toBe(false);

    await vi.waitFor(() => {
      expect(useClaudeChatStore.getState().byTask["task-1"].messages).toHaveLength(1);
    });
    expect(api.state).toHaveBeenCalledWith("task-1");
  });

  it("does not let a late reconcile erase the next optimistic turn", async () => {
    let emit: ((event: unknown) => void) | undefined;
    let resolveState: ((value: unknown) => void) | undefined;
    api.send.mockImplementation(
      (_id: string, _text: string, cb: (event: unknown) => void) => {
        emit = cb;
        return () => {};
      }
    );
    api.state.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveState = resolve;
        })
    );

    useClaudeChatStore.getState().send("task-1", "first");
    emit?.({ text: "one" });
    emit?.({ done: true, content: "one" });

    useClaudeChatStore.getState().send("task-1", "second");
    expect(useClaudeChatStore.getState().byTask["task-1"].messages).toHaveLength(4);

    resolveState?.({
      messages: [message("saved", "user", "first")],
      session_id: SESSION,
      busy: false,
      available: true,
    });
    await Promise.resolve();
    await Promise.resolve();

    const thread = useClaudeChatStore.getState().byTask["task-1"];
    expect(thread.sending).toBe(true);
    expect(thread.messages.map((m) => m.content)).toContain("second");
  });

  it("keeps a failed turn's error until dismissed and enables another send", async () => {
    let emit: ((event: unknown) => void) | undefined;
    api.send.mockImplementation(
      (_id: string, _text: string, cb: (event: unknown) => void) => {
        emit = cb;
        return () => {};
      }
    );
    api.state.mockResolvedValue({
      messages: [],
      session_id: null,
      busy: false,
      available: true,
    });

    useClaudeChatStore.getState().send("task-1", "hello");
    emit?.({ error: "not signed in", done: true });

    await vi.waitFor(() => {
      expect(useClaudeChatStore.getState().byTask["task-1"].sending).toBe(false);
    });
    expect(useClaudeChatStore.getState().byTask["task-1"].error).toBe("not signed in");

    useClaudeChatStore.getState().clearError("task-1");
    expect(useClaudeChatStore.getState().byTask["task-1"].error).toBeNull();
  });

  it("stops a live turn through its abort handle", async () => {
    const abort = vi.fn();
    api.send.mockReturnValue(abort);
    api.state.mockResolvedValue({
      messages: [message("m1", "user", "hello")],
      session_id: SESSION,
      busy: false,
      available: true,
    });

    useClaudeChatStore.getState().send("task-1", "hello");
    useClaudeChatStore.getState().cancel("task-1");

    expect(abort).toHaveBeenCalledTimes(1);
    expect(api.stop).toHaveBeenCalledWith("task-1");
    let thread = useClaudeChatStore.getState().byTask["task-1"];
    expect(thread.sending).toBe(false);
    expect(thread.stopping).toBe(true);
    expect(thread.error).toBeNull();

    await vi.waitFor(
      () => {
        thread = useClaudeChatStore.getState().byTask["task-1"];
        expect(thread.stopping).toBe(false);
        expect(thread.messages).toHaveLength(1);
      },
      { timeout: 1500 }
    );
    expect(thread.error).toBeNull();
    expect(useClaudeChatStore.getState().byTask["task-1"].stopping).toBe(false);
    expect(useClaudeChatStore.getState().byTask["task-1"].messages).toHaveLength(1);
  });

  it("reports a stop the backend could not confirm", async () => {
    const abort = vi.fn();
    api.send.mockReturnValue(abort);
    api.stop.mockResolvedValue({ stopped: false });
    api.state.mockResolvedValue({
      messages: [],
      session_id: SESSION,
      available: true,
    });

    useClaudeChatStore.getState().send("task-1", "hello");
    useClaudeChatStore.getState().cancel("task-1");

    await vi.waitFor(
      () => {
        const thread = useClaudeChatStore.getState().byTask["task-1"];
        expect(thread.stopping).toBe(false);
        expect(thread.error).toContain("did not stop");
      },
      { timeout: 1500 }
    );
  });

  it("resets the transcript only after the backend agrees", async () => {
    api.state.mockResolvedValue({
      messages: [message("m1", "user", "hello")],
      session_id: SESSION,
      busy: false,
      available: true,
    });
    await useClaudeChatStore.getState().load("task-1");

    api.reset.mockRejectedValue(new Error("still running"));
    expect(await useClaudeChatStore.getState().reset("task-1")).toBe(false);
    expect(useClaudeChatStore.getState().byTask["task-1"].messages).toHaveLength(1);
    expect(useClaudeChatStore.getState().byTask["task-1"].error).toContain("still running");

    api.reset.mockResolvedValue({ ok: true });
    expect(await useClaudeChatStore.getState().reset("task-1")).toBe(true);
    expect(useClaudeChatStore.getState().byTask["task-1"].messages).toEqual([]);
    expect(useClaudeChatStore.getState().byTask["task-1"].sessionId).toBeNull();
  });
});
