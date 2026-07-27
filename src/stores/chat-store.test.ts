import { describe, it, expect, vi, beforeEach } from "vitest";
import { api } from "@/lib/api";
import {
  __resetChatColdStartLatchForTests,
  useChatStore,
} from "@/stores/chat-store";

// Mock the API module
vi.mock("@/lib/api", () => ({
  api: {
    getConversations: vi.fn().mockResolvedValue({ conversations: [] }),
    createConversation: vi.fn().mockResolvedValue({
      conversation: {
        id: "test-1",
        title: "Test Conversation",
        model_id: "gpt-4o-mini",
        status: "active",
        created_at: "2026-07-19T00:00:00Z",
        updated_at: "2026-07-19T00:00:00Z",
      },
    }),
    deleteConversation: vi.fn().mockResolvedValue({}),
    getMessages: vi.fn().mockResolvedValue({ messages: [] }),
    sendMessage: vi.fn().mockResolvedValue({
      message: {
        id: "msg-1",
        conversation_id: "test-1",
        role: "assistant",
        content: "Hello! How can I help?",
        model_id: "gpt-4o-mini",
        created_at: "2026-07-19T00:00:01Z",
      },
    }),
    streamChat: vi.fn((_convId, _content, _modelId, onToken, onDone) => {
      onToken("Hello! How can I help?");
      onDone("Hello! How can I help?");
      return () => {};
    }),
    renameConversation: vi.fn().mockResolvedValue({
      conversation: {
        id: "test-1",
        title: "Renamed",
        model_id: "gpt-4o-mini",
        status: "active",
        created_at: "2026-07-19T00:00:00Z",
        updated_at: "2026-07-19T00:00:00Z",
      },
    }),
    searchMessages: vi.fn().mockResolvedValue({ results: [] }),
    getModels: vi.fn().mockResolvedValue({
      models: [
        {
          id: "gpt-4o-mini",
          name: "GPT-4o Mini",
          provider: "openai",
          context_window: 128000,
          supports_streaming: true,
          supports_vision: true,
        },
        {
          id: "claude-sonnet-4-20250514",
          name: "Claude Sonnet 4",
          provider: "anthropic",
          context_window: 200000,
          supports_streaming: true,
          supports_vision: true,
        },
        {
          id: "deepseek-chat",
          name: "DeepSeek V3",
          provider: "deepseek",
          context_window: 64000,
          supports_streaming: true,
          supports_vision: false,
        },
      ],
    }),
  },
}));

describe("Chat Store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetChatColdStartLatchForTests();
    // Reset store state before each test
    useChatStore.setState({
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
    });
  });

  it("should have correct initial state", () => {
    const state = useChatStore.getState();
    expect(state.conversations).toEqual([]);
    expect(state.activeConversationId).toBeNull();
    expect(state.messages).toEqual([]);
    expect(state.selectedModelId).toBe("gpt-4o-mini");
    expect(state.sidebarOpen).toBe(true);
    expect(state.commandPaletteOpen).toBe(false);
  });

  it("should initialize and load conversations and models", async () => {
    await useChatStore.getState().init();
    const state = useChatStore.getState();
    expect(state.models.length).toBe(3);
    expect(state.isLoading).toBe(false);
  });

  it("should create a conversation", async () => {
    await useChatStore.getState().createConversation("Test Conversation");
    const state = useChatStore.getState();
    expect(state.conversations.length).toBe(1);
    expect(state.conversations[0].title).toBe("Test Conversation");
    expect(state.activeConversationId).toBe("test-1");
  });

  it("should send a message and receive response", async () => {
    // First create a conversation
    await useChatStore.getState().createConversation("Test");
    // Then send a message
    await useChatStore.getState().sendMessage("Hello");
    const state = useChatStore.getState();
    // Should have user message + assistant response
    expect(state.messages.length).toBe(2);
    expect(state.messages[0].role).toBe("user");
    expect(state.messages[0].content).toBe("Hello");
    expect(state.messages[1].role).toBe("assistant");
    expect(state.messages[1].content).toBe("Hello! How can I help?");
    expect(state.isSending).toBe(false);
  });

  it("should not send empty messages", async () => {
    await useChatStore.getState().createConversation("Test");
    await useChatStore.getState().sendMessage("");
    const state = useChatStore.getState();
    expect(state.messages.length).toBe(0);
  });

  it("should toggle sidebar", () => {
    expect(useChatStore.getState().sidebarOpen).toBe(true);
    useChatStore.getState().toggleSidebar();
    expect(useChatStore.getState().sidebarOpen).toBe(false);
    useChatStore.getState().toggleSidebar();
    expect(useChatStore.getState().sidebarOpen).toBe(true);
  });

  it("should switch models", () => {
    useChatStore.getState().setSelectedModel("deepseek-chat");
    expect(useChatStore.getState().selectedModelId).toBe("deepseek-chat");
  });

  it("should open and close command palette", () => {
    useChatStore.getState().setCommandPaletteOpen(true);
    expect(useChatStore.getState().commandPaletteOpen).toBe(true);
    useChatStore.getState().setCommandPaletteOpen(false);
    expect(useChatStore.getState().commandPaletteOpen).toBe(false);
  });

  it("should open and close settings", () => {
    useChatStore.getState().setSettingsOpen(true);
    expect(useChatStore.getState().settingsOpen).toBe(true);
    useChatStore.getState().setSettingsOpen(false);
    expect(useChatStore.getState().settingsOpen).toBe(false);
  });

  it("should delete a conversation", async () => {
    await useChatStore.getState().createConversation("To Delete");
    expect(useChatStore.getState().conversations.length).toBe(1);
    await useChatStore.getState().deleteConversation("test-1");
    expect(useChatStore.getState().conversations.length).toBe(0);
    expect(useChatStore.getState().activeConversationId).toBeNull();
  });

  it("should clear errors", () => {
    useChatStore.setState({ error: "Some error" });
    expect(useChatStore.getState().error).toBe("Some error");
    useChatStore.getState().clearError();
    expect(useChatStore.getState().error).toBeNull();
  });

  describe("ensureActiveConversation (cold start)", () => {
    it("creates once when list empty and no active id", async () => {
      const id = await useChatStore.getState().ensureActiveConversation();
      expect(id).toBe("test-1");
      expect(useChatStore.getState().activeConversationId).toBe("test-1");
      expect(useChatStore.getState().conversations).toHaveLength(1);
      expect(api.createConversation).toHaveBeenCalledTimes(1);
    });

    it("returns existing active without creating", async () => {
      useChatStore.setState({
        activeConversationId: "already",
        conversations: [
          {
            id: "already",
            title: "Existing",
            model_id: "gpt-4o-mini",
            status: "active",
            created_at: "2026-07-19T00:00:00Z",
            updated_at: "2026-07-19T00:00:00Z",
          },
        ],
      });
      const id = await useChatStore.getState().ensureActiveConversation();
      expect(id).toBe("already");
      expect(api.createConversation).not.toHaveBeenCalled();
    });

    it("activates most-recent from list without creating", async () => {
      useChatStore.setState({
        activeConversationId: null,
        conversations: [
          {
            id: "old",
            title: "Old",
            model_id: "gpt-4o-mini",
            status: "active",
            created_at: "2026-07-01T00:00:00Z",
            updated_at: "2026-07-01T00:00:00Z",
          },
          {
            id: "new",
            title: "New",
            model_id: "gpt-4o-mini",
            status: "active",
            created_at: "2026-07-20T00:00:00Z",
            updated_at: "2026-07-20T00:00:00Z",
          },
        ],
      });
      const id = await useChatStore.getState().ensureActiveConversation();
      expect(id).toBe("new");
      expect(useChatStore.getState().activeConversationId).toBe("new");
      expect(api.createConversation).not.toHaveBeenCalled();
    });

    it("dedupes concurrent cold-start creates", async () => {
      type CreateResult = Awaited<ReturnType<typeof api.createConversation>>;
      let resolveCreate!: (v: CreateResult) => void;
      vi.mocked(api.createConversation).mockImplementationOnce(
        () =>
          new Promise<CreateResult>((resolve) => {
            resolveCreate = resolve;
          })
      );

      const a = useChatStore.getState().ensureActiveConversation();
      const b = useChatStore.getState().ensureActiveConversation();
      resolveCreate({
        conversation: {
          id: "once",
          title: "New Conversation",
          model_id: "gpt-4o-mini",
          status: "active",
          created_at: "2026-07-19T00:00:00Z",
          updated_at: "2026-07-19T00:00:00Z",
        },
      });
      const [idA, idB] = await Promise.all([a, b]);
      expect(idA).toBe("once");
      expect(idB).toBe("once");
      expect(api.createConversation).toHaveBeenCalledTimes(1);
    });

    it("sendMessage creates then sends when no active id", async () => {
      await useChatStore.getState().sendMessage("Hello cold");
      const state = useChatStore.getState();
      expect(api.createConversation).toHaveBeenCalledTimes(1);
      expect(state.activeConversationId).toBe("test-1");
      expect(state.messages.length).toBe(2);
      expect(state.messages[0].content).toBe("Hello cold");
      expect(state.isSending).toBe(false);
    });
  });
});
