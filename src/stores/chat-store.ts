import { create } from "zustand";
import { api, Conversation, Message, ModelInfo } from "@/lib/api";
import { pickChatOpenConversationId } from "@/lib/chat-open-bind";

interface ChatState {
  // Data
  conversations: Conversation[];
  activeConversationId: string | null;
  messages: Message[];
  models: ModelInfo[];
  selectedModelId: string;

  // UI state
  isLoading: boolean;
  isSending: boolean;
  error: string | null;
  sidebarOpen: boolean;
  commandPaletteOpen: boolean;
  settingsOpen: boolean;

  // Actions
  init: () => Promise<void>;
  loadConversations: () => Promise<void>;
  loadMessages: (conversationId: string) => Promise<void>;
  loadModels: () => Promise<void>;
  createConversation: (title?: string) => Promise<void>;
  /** Bind active id: reuse existing, else create once (empty cold-start). */
  ensureActiveConversation: () => Promise<string | null>;
  deleteConversation: (id: string) => Promise<void>;
  renameConversation: (id: string, title: string) => Promise<void>;
  sendMessage: (content: string) => Promise<void>;
  setActiveConversation: (id: string) => void;
  setSelectedModel: (modelId: string) => void;
  toggleSidebar: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  clearError: () => void;
}

/** Module latch — concurrent open/send share one cold-start create. */
let coldStartInflight: Promise<string | null> | null = null;

export const useChatStore = create<ChatState>((set, get) => ({
  // Initial state
  conversations: [],
  activeConversationId: null,
  messages: [],
  models: [],
  selectedModelId: "gpt-4o-mini",
  isLoading: false,
  isSending: false,
  error: null,
  sidebarOpen: true,
  commandPaletteOpen: false,
  settingsOpen: false,

  init: async () => {
    set({ isLoading: true });
    try {
      await Promise.all([get().loadConversations(), get().loadModels()]);
    } catch (e) {
      set({ error: "Failed to initialize. Is the backend running?" });
    } finally {
      set({ isLoading: false });
    }
  },

  loadConversations: async () => {
    try {
      const { conversations } = await api.getConversations();
      set({ conversations });
    } catch (e) {
      set({ error: "Failed to load conversations" });
    }
  },

  loadMessages: async (conversationId: string) => {
    try {
      const { messages } = await api.getMessages(conversationId);
      set({ messages, activeConversationId: conversationId });
    } catch (e) {
      set({ error: "Failed to load messages" });
    }
  },

  loadModels: async () => {
    try {
      const { models } = await api.getModels();
      set({ models });
    } catch (e) {
      // Models are static, non-critical
    }
  },

  createConversation: async (title?: string) => {
    const { selectedModelId } = get();
    try {
      const { conversation } = await api.createConversation(
        title || "New Conversation",
        selectedModelId
      );
      set((state) => ({
        conversations: [conversation, ...state.conversations],
        activeConversationId: conversation.id,
        messages: [],
      }));
    } catch (e) {
      set({ error: "Failed to create conversation" });
    }
  },

  ensureActiveConversation: async () => {
    const existing = get().activeConversationId;
    if (existing) return existing;
    if (coldStartInflight) return coldStartInflight;

    coldStartInflight = (async () => {
      const state = get();
      if (state.activeConversationId) return state.activeConversationId;

      const bindId = pickChatOpenConversationId({
        metaConversationId: null,
        activeConversationId: state.activeConversationId,
        conversations: state.conversations,
      });
      if (bindId) {
        get().setActiveConversation(bindId);
        return bindId;
      }

      await get().createConversation();
      return get().activeConversationId;
    })().finally(() => {
      coldStartInflight = null;
    });

    return coldStartInflight;
  },

  deleteConversation: async (id: string) => {
    try {
      await api.deleteConversation(id);
      set((state) => ({
        conversations: state.conversations.filter((c) => c.id !== id),
        activeConversationId:
          state.activeConversationId === id ? null : state.activeConversationId,
        messages: state.activeConversationId === id ? [] : state.messages,
      }));
    } catch (e) {
      set({ error: "Failed to delete conversation" });
    }
  },

  renameConversation: async (id: string, title: string) => {
    try {
      const { conversation } = await api.renameConversation(id, title);
      set((state) => ({
        conversations: state.conversations.map((c) =>
          c.id === id ? conversation : c
        ),
      }));
    } catch (e) {
      set({ error: "Failed to rename conversation" });
    }
  },

  sendMessage: async (content: string) => {
    if (!content.trim()) return;

    let { activeConversationId, selectedModelId } = get();
    if (!activeConversationId) {
      activeConversationId = await get().ensureActiveConversation();
      if (!activeConversationId) return;
    }

    set({ isSending: true, error: null });

    // Optimistically add user message
    const userMsg: Message = {
      id: `temp-${Date.now()}`,
      conversation_id: activeConversationId,
      role: "user",
      content,
      model_id: null,
      created_at: new Date().toISOString(),
    };

    // Add a placeholder assistant message for streaming
    const assistantMsgId = `stream-${Date.now()}`;
    const assistantMsg: Message = {
      id: assistantMsgId,
      conversation_id: activeConversationId,
      role: "assistant",
      content: "",
      model_id: selectedModelId,
      created_at: new Date().toISOString(),
    };

    set((state) => ({ messages: [...state.messages, userMsg, assistantMsg] }));

    // Stream from provider
    api.streamChat(
      activeConversationId,
      content,
      selectedModelId,
      // onToken: append to the streaming message
      (token: string) => {
        set((state) => ({
          messages: state.messages.map((m) =>
            m.id === assistantMsgId
              ? { ...m, content: m.content + token }
              : m
          ),
        }));
      },
      // onDone: finalize
      (_fullContent: string) => {
        set({ isSending: false });
        get().loadConversations();
      },
      // onError
      (error: string) => {
        set({ isSending: false, error });
      }
    );
  },

  setActiveConversation: (id: string) => {
    set({ activeConversationId: id });
    get().loadMessages(id);
  },

  setSelectedModel: (modelId: string) => {
    set({ selectedModelId: modelId });
  },

  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
  setCommandPaletteOpen: (open: boolean) => set({ commandPaletteOpen: open }),
  setSettingsOpen: (open: boolean) => set({ settingsOpen: open }),
  clearError: () => set({ error: null }),
}));

/** Test-only: clear cold-start latch between cases. */
export function __resetChatColdStartLatchForTests(): void {
  coldStartInflight = null;
}
