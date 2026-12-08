import { apiBase, getSessionToken } from "@/lib/api";

/** One persisted chat message for a task's Claude conversation. */
export interface TaskChatMessage {
  id: string;
  task_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export interface TaskChatState {
  messages: TaskChatMessage[];
  session_id: string | null;
  /** Claude Code was found on PATH when the state was read. */
  available: boolean;
}

export interface ClaudeChatEvent {
  session?: string;
  text?: string;
  tool?: string;
  error?: string;
  done?: boolean;
  /** Full reply, used as a fallback if text events were missed. */
  content?: string;
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getSessionToken();
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${await apiBase()}${path}`, {
    ...options,
    headers: await authHeaders(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text.trim() || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

function chatPath(taskId: string): string {
  return `/tasks/${encodeURIComponent(taskId)}/chat`;
}

export const claudeChatApi = {
  state: (taskId: string) => request<TaskChatState>(chatPath(taskId)),

  reset: (taskId: string) =>
    request<{ ok: boolean }>(`${chatPath(taskId)}/reset`, { method: "POST" }),

  /** End the live turn server-side; the child is killed before this resolves. */
  stop: (taskId: string) =>
    request<{ stopped: boolean }>(`${chatPath(taskId)}/stop`, { method: "POST" }),

  /**
   * Start one read-only turn. Events arrive as stream-json is reduced by Rust.
   * Returns an abort handle; an aborted turn is killed with its child process.
   */
  send: (
    taskId: string,
    content: string,
    onEvent: (event: ClaudeChatEvent) => void
  ): (() => void) => {
    const controller = new AbortController();
    const fail = (message: string) => onEvent({ error: message, done: true });

    void (async () => {
      let headers: Record<string, string>;
      try {
        headers = await authHeaders();
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
        return;
      }

      try {
        const res = await fetch(`${await apiBase()}${chatPath(taskId)}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ content }),
          signal: controller.signal,
        });
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          fail(text.trim() || `HTTP ${res.status}`);
          return;
        }
        const reader = res.body?.getReader();
        if (!reader) {
          fail("Claude chat returned no stream.");
          return;
        }

        const decoder = new TextDecoder();
        let buffer = "";
        let sawDone = false;

        const consume = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) return;
          const payload = trimmed.slice(5).trim();
          if (!payload) return;
          try {
            const event = JSON.parse(payload) as ClaudeChatEvent;
            if (event.done) sawDone = true;
            onEvent(event);
          } catch {
            // One malformed line must not kill a live turn.
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) consume(line);
        }
        buffer += decoder.decode();
        if (buffer.trim()) consume(buffer);
        if (!sawDone) onEvent({ done: true });
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        fail(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => controller.abort();
  },
};
