import { invoke } from "@tauri-apps/api/core";

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Cached promise — one IPC round-trip per app session. */
let sessionTokenPromise: Promise<string> | null = null;

/**
 * Loopback port — read from Rust (cmd_api_port) so the frontend never
 * hardcodes a second copy of the literal (P1-5/audit). Fallback keeps dev
 * browser flows working without the Tauri runtime (clone runs on 19474).
 */
let apiPortPromise: Promise<number> | null = null;
export async function getApiPort(): Promise<number> {
  if (!apiPortPromise) {
    if (!IS_TAURI) {
      apiPortPromise = Promise.resolve(19474);
    } else {
      apiPortPromise = invoke<number>("cmd_api_port").catch((err) => {
        apiPortPromise = null;
        throw err;
      });
    }
  }
  return apiPortPromise;
}

export async function apiBase(): Promise<string> {
  return `http://127.0.0.1:${await getApiPort()}/api/v1`;
}

export async function wsBase(): Promise<string> {
  return `ws://127.0.0.1:${await getApiPort()}/ws`;
}

/**
 * Loopback session token minted in Rust at startup.
 * Available only via Tauri IPC — never over HTTP.
 */
export async function getSessionToken(): Promise<string> {
  if (!sessionTokenPromise) {
    if (!IS_TAURI) {
      sessionTokenPromise = Promise.reject(
        new Error("session token requires the Tauri runtime")
      );
    } else {
      sessionTokenPromise = invoke<string>("cmd_api_token").catch((err) => {
        // Allow a later retry if the first invoke raced startup.
        sessionTokenPromise = null;
        throw err;
      });
    }
  }
  return sessionTokenPromise;
}

/** Query-string form for WebSocket upgrades (browsers cannot set WS headers). */
export async function sessionTokenQuery(): Promise<string> {
  const token = await getSessionToken();
  return `token=${encodeURIComponent(token)}`;
}

async function authHeaders(
  extra?: HeadersInit
): Promise<Record<string, string>> {
  const token = await getSessionToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
  if (extra) {
    const h = new Headers(extra);
    h.forEach((value, key) => {
      headers[key] = value;
    });
  }
  return headers;
}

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
  const headers = await authHeaders(options?.headers);
  const base = await apiBase();
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers,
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
  deleteConversation: async (id: string) => {
    const headers = await authHeaders();
    return fetch(`${await apiBase()}/conversations/${id}`, {
      method: "DELETE",
      headers,
    });
  },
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

    void (async () => {
      let headers: Record<string, string>;
      try {
        headers = await authHeaders();
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
        return;
      }

      fetch(`${await apiBase()}/chat/stream`, {
        method: "POST",
        headers,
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
    })();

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

/**
 * Promise cache for getSetting — the Command Palette (Ctrl+K) previously
 * fired up to 6 parallel settings round-trips on EVERY open. Cached per key
 * for the app session so opening the palette is render-only (P1-5). The
 * palette's own CRUD actions call saveSetting + invalidate below.
 *
 * Freshness bound: external writers (Settings panel, other windows, API
 * smokes) do not invalidate the cache, so entries older than CACHE_TTL_MS
 * are re-fetched on the next read. The hot path (repeated palette opens
 * within the TTL) stays render-only.
 */
const settingCache = new Map<string, { at: number; p: Promise<SettingResponse> }>();
const CACHE_TTL_MS = 5000;

export function cachedGetSetting(key: string): Promise<SettingResponse> {
  const now = Date.now();
  const hit = settingCache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.p;
  const p = api.getSetting(key).catch((err) => {
    settingCache.delete(key);
    throw err;
  });
  settingCache.set(key, { at: now, p });
  return p;
}

export function invalidateCachedSetting(key: string): void {
  settingCache.delete(key);
}

/** Best-effort value peek used by the palette for non-secret list keys. */
export async function cachedSettingValue(
  key: string,
  parse: (raw: string | null) => unknown,
  fallback: unknown
): Promise<unknown> {
  try {
    const { value } = await cachedGetSetting(key);
    return parse(value);
  } catch {
    return fallback;
  }
}
