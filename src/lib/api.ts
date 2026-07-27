const API_BASE = "http://127.0.0.1:19473/api/v1";

export interface Conversation {
  id: string;
  title: string;
  model_id: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  model_id: string | null;
  created_at: string;
}

export interface SettingResponse {
  key: string;
  value: string | null;
  /** True when the backend withheld the value because the key holds a credential. */
  secret?: boolean;
  /** Whether a non-empty value is stored — the only signal available for secrets. */
  is_set?: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  context_window: number;
  supports_streaming: boolean;
  supports_vision: boolean;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    throw new Error(`API error: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

export const api = {
  // Health
  health: () => request<{ status: string; version: string }>("/health"),

  // Conversations
  getConversations: () =>
    request<{ conversations: Conversation[] }>("/conversations"),
  createConversation: (title: string, modelId: string) =>
    request<{ conversation: Conversation }>("/conversations", {
      method: "POST",
      body: JSON.stringify({ title, model_id: modelId }),
    }),
  deleteConversation: (id: string) =>
    fetch(`${API_BASE}/conversations/${id}`, { method: "DELETE" }),
  renameConversation: (id: string, title: string) =>
    request<{ conversation: Conversation }>(`/conversations/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),

  // Messages
  getMessages: (conversationId: string) =>
    request<{ messages: Message[] }>(`/conversations/${conversationId}/messages`),
  sendMessage: (conversationId: string, content: string, modelId: string) =>
    request<{ message: Message }>(`/conversations/${conversationId}/messages`, {
      method: "POST",
      body: JSON.stringify({ content, model_id: modelId }),
    }),

  // Streaming chat
  streamChat: (
    conversationId: string,
    content: string,
    modelId: string,
    onToken: (token: string) => void,
    onDone: (fullContent: string) => void,
    onError: (error: string) => void
  ) => {
    const controller = new AbortController();

    fetch(`${API_BASE}/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversation_id: conversationId,
        content,
        model_id: modelId,
      }),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          onError(`HTTP ${response.status}`);
          return;
        }
        const reader = response.body?.getReader();
        if (!reader) {
          onError("No response body");
          return;
        }
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (line.startsWith("data: ")) {
              try {
                const data = JSON.parse(line.slice(6));
                if (data.token) onToken(data.token);
                if (data.done) onDone(data.content || "");
                if (data.error) onError(data.error);
              } catch {
                // Skip malformed SSE lines
              }
            }
          }
        }
      })
      .catch((err) => {
        if (err.name !== "AbortError") onError(err.message);
      });

    return () => controller.abort();
  },

  // Search
  searchMessages: (query: string) =>
    request<{ results: Message[] }>(`/search?q=${encodeURIComponent(query)}`),

  // Models
  getModels: () => request<{ models: ModelInfo[] }>("/models"),

  // Settings (key-value, persisted in the SQLite settings table).
  // Credential keys (provider-key-*, *-token, *-secret) answer with value: null
  // and is_set only — the backend never hands a stored credential back.
  getSetting: (key: string) =>
    request<SettingResponse>(`/settings/${encodeURIComponent(key)}`),
  saveSetting: (key: string, value: string) =>
    request<{ ok: boolean }>("/settings", {
      method: "POST",
      body: JSON.stringify({ key, value }),
    }),
};
