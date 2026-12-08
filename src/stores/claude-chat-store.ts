import { create } from "zustand";
import {
  claudeChatApi,
  type TaskChatMessage,
  type TaskChatState,
} from "@/lib/claude-chat";

export interface ClaudeChatThread {
  messages: TaskChatMessage[];
  sessionId: string | null;
  loading: boolean;
  sending: boolean;
  stopping: boolean;
  available: boolean;
  error: string | null;
  /** Last tool Claude used this turn, for the live activity line. */
  activity: string | null;
}

interface ClaudeChatStore {
  byTask: Record<string, ClaudeChatThread>;
  load: (taskId: string) => Promise<void>;
  send: (taskId: string, content: string) => void;
  /** Stop the live turn; the backend child dies with the dropped stream. */
  cancel: (taskId: string) => void;
  reset: (taskId: string) => Promise<boolean>;
  clearError: (taskId: string) => void;
}

const aborters = new Map<string, () => void>();

export const EMPTY_THREAD: ClaudeChatThread = {
  messages: [],
  sessionId: null,
  loading: false,
  sending: false,
  stopping: false,
  available: true,
  error: null,
  activity: null,
};

function freshThread(): ClaudeChatThread {
  return { ...EMPTY_THREAD, loading: true };
}

function serverMessage(
  taskId: string,
  role: "user" | "assistant",
  content: string,
  id: string
): TaskChatMessage {
  return {
    id,
    task_id: taskId,
    role,
    content,
    created_at: new Date().toISOString(),
  };
}

/** Merge a server state without disturbing an error the user still needs to read. */
function fromServer(
  state: TaskChatState,
  previous: ClaudeChatThread
): ClaudeChatThread {
  return {
    ...previous,
    messages: state.messages,
    sessionId: state.session_id,
    available: state.available,
    loading: false,
  };
}

export const useClaudeChatStore = create<ClaudeChatStore>((set, get) => ({
  byTask: {},

  load: async (taskId) => {
    set((s) => ({
      byTask: {
        ...s.byTask,
        [taskId]: { ...(s.byTask[taskId] ?? freshThread()), loading: true },
      },
    }));
    try {
      const state = await claudeChatApi.state(taskId);
      set((s) => {
        // A turn started while this read was in flight; keep its live rows.
        if (s.byTask[taskId]?.sending) return s;
        return {
          byTask: {
            ...s.byTask,
            [taskId]: fromServer(state, {
              ...(s.byTask[taskId] ?? EMPTY_THREAD),
              error: null,
            }),
          },
        };
      });
    } catch (e) {
      set((s) => ({
        byTask: {
          ...s.byTask,
          [taskId]: {
            ...(s.byTask[taskId] ?? EMPTY_THREAD),
            loading: false,
            error: `Could not load Claude chat: ${String(e)}`,
          },
        },
      }));
    }
  },

  send: (taskId, content) => {
    const text = content.trim();
    const thread = get().byTask[taskId] ?? EMPTY_THREAD;
    if (!text || thread.sending || thread.stopping || thread.loading) return;

    const stamp = Date.now();
    const user = serverMessage(taskId, "user", text, `pending-user-${stamp}`);
    const reply = serverMessage(taskId, "assistant", "", `pending-reply-${stamp}`);
    set((s) => ({
      byTask: {
        ...s.byTask,
        [taskId]: {
          ...(s.byTask[taskId] ?? EMPTY_THREAD),
          messages: [...(s.byTask[taskId]?.messages ?? []), user, reply],
          sending: true,
          error: null,
          activity: null,
        },
      },
    }));

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      aborters.delete(taskId);
      set((s) => {
        const current = s.byTask[taskId] ?? EMPTY_THREAD;
        return {
          byTask: {
            ...s.byTask,
            [taskId]: {
              ...current,
              sending: false,
              activity: null,
              messages: current.messages.filter(
                (m) => !(m.id.startsWith("pending-reply-") && !m.content)
              ),
            },
          },
        };
      });
      reconcileTask(taskId);
    };

    const abort = claudeChatApi.send(taskId, text, (event) => {
      if (event.error) {
        set((s) => ({
          byTask: {
            ...s.byTask,
            [taskId]: {
              ...(s.byTask[taskId] ?? EMPTY_THREAD),
              error: event.error ?? "Claude chat failed.",
              activity: null,
            },
          },
        }));
      }
      if (event.session) {
        set((s) => ({
          byTask: {
            ...s.byTask,
            [taskId]: {
              ...(s.byTask[taskId] ?? EMPTY_THREAD),
              sessionId: event.session ?? null,
            },
          },
        }));
      }
      if (event.tool) {
        set((s) => ({
          byTask: {
            ...s.byTask,
            [taskId]: {
              ...(s.byTask[taskId] ?? EMPTY_THREAD),
              activity: event.tool ?? null,
            },
          },
        }));
      }
      if (event.text) {
        set((s) => {
          const current = s.byTask[taskId] ?? EMPTY_THREAD;
          let found = false;
          const messages = current.messages.map((m) => {
            if (found || !m.id.startsWith("pending-reply-")) return m;
            found = true;
            return { ...m, content: m.content + event.text };
          });
          if (!found) {
            messages.push(
              serverMessage(
                taskId,
                "assistant",
                event.text ?? "",
                `pending-reply-${Date.now()}`
              )
            );
          }
          return {
            byTask: {
              ...s.byTask,
              [taskId]: { ...current, messages, activity: null },
            },
          };
        });
      }
      if (event.done) {
        if (event.content) {
          set((s) => {
            const current = s.byTask[taskId] ?? EMPTY_THREAD;
            const messages = current.messages.map((m) =>
              m.id.startsWith("pending-reply-") && !m.content
                ? { ...m, content: event.content ?? "" }
                : m
            );
            return {
              byTask: { ...s.byTask, [taskId]: { ...current, messages } },
            };
          });
        }
        finish();
      }
    });
    aborters.set(taskId, abort);
  },

  cancel: (taskId) => {
    const abort = aborters.get(taskId);
    if (!abort) return;
    abort();
    aborters.delete(taskId);
    set((s) => ({
      byTask: {
        ...s.byTask,
        [taskId]: {
          ...(s.byTask[taskId] ?? EMPTY_THREAD),
          sending: false,
          stopping: true,
          activity: null,
          error: null,
          messages: (s.byTask[taskId]?.messages ?? []).filter(
            (m) => !(m.id.startsWith("pending-reply-") && !m.content)
          ),
        },
      },
    }));
    // The stop route waits for the child; keep the composer locked until it
    // confirms, then reconcile what it managed to save.
    void claudeChatApi
      .stop(taskId)
      .then((result) => {
        if (!result.stopped) {
          set((s) => ({
            byTask: {
              ...s.byTask,
              [taskId]: {
                ...(s.byTask[taskId] ?? EMPTY_THREAD),
                error: "Claude did not stop cleanly. Wait a moment, then try again.",
              },
            },
          }));
        }
      })
      .catch((e) => {
        set((s) => ({
          byTask: {
            ...s.byTask,
            [taskId]: {
              ...(s.byTask[taskId] ?? EMPTY_THREAD),
              error: `Could not stop Claude: ${String(e)}`,
            },
          },
        }));
      })
      .finally(() => {
        set((s) => ({
          byTask: {
            ...s.byTask,
            [taskId]: { ...(s.byTask[taskId] ?? EMPTY_THREAD), stopping: false },
          },
        }));
        void reconcileTask(taskId);
      });
  },

  reset: async (taskId) => {
    const thread = get().byTask[taskId] ?? EMPTY_THREAD;
    if (thread.sending || thread.stopping) return false;
    try {
      await claudeChatApi.reset(taskId);
      set((s) => ({
        byTask: {
          ...s.byTask,
          [taskId]: {
            ...(s.byTask[taskId] ?? EMPTY_THREAD),
            messages: [],
            sessionId: null,
            error: null,
            activity: null,
          },
        },
      }));
      return true;
    } catch (e) {
      set((s) => ({
        byTask: {
          ...s.byTask,
          [taskId]: {
            ...(s.byTask[taskId] ?? EMPTY_THREAD),
            error: `Could not start a new chat: ${String(e)}`,
          },
        },
      }));
      return false;
    }
  },

  clearError: (taskId) => {
    set((s) => ({
      byTask: {
        ...s.byTask,
        [taskId]: { ...(s.byTask[taskId] ?? EMPTY_THREAD), error: null },
      },
    }));
  },
}));

/** Pull the persisted transcript without disturbing a newer live turn. */
function reconcileTask(taskId: string) {
  void claudeChatApi
    .state(taskId)
    .then((state) =>
      useClaudeChatStore.setState((s) => {
        if (s.byTask[taskId]?.sending) return s;
        return {
          byTask: {
            ...s.byTask,
            [taskId]: fromServer(state, s.byTask[taskId] ?? EMPTY_THREAD),
          },
        };
      })
    )
    .catch(() => {});
}
