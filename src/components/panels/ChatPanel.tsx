import { useState, useRef, useEffect } from "react";
import { needsChatColdStartCreate, pickChatOpenConversationId } from "@/lib/chat-open-bind";
import { useChatStore } from "@/stores/chat-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { Send, Loader2 } from "lucide-react";

export function ChatPanelContent({
  model,
  conversationId,
  panelId,
}: {
  model?: string;
  conversationId?: string;
  panelId?: string;
}) {
  const {
    messages,
    isSending,
    sendMessage,
    init,
    loadMessages,
    setActiveConversation,
    ensureActiveConversation,
    selectedModelId,
    setSelectedModel,
    activeConversationId,
  } = useChatStore();
  const [input, setInput] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!initialized.current) {
        initialized.current = true;
        await init();
      }
      if (cancelled) return;
      if (model) setSelectedModel(model);

      const state = useChatStore.getState();
      const bindInput = {
        metaConversationId: conversationId,
        activeConversationId: state.activeConversationId,
        conversations: state.conversations,
      };
      const bindId = pickChatOpenConversationId(bindInput);
      if (!bindId) {
        if (needsChatColdStartCreate(bindInput)) {
          await ensureActiveConversation();
        }
        return;
      }

      // Meta restore: load that thread. Otherwise activate store/most-recent so
      // the patchPanelMeta effect can persist conversationId for layout restore.
      if (conversationId) {
        await loadMessages(bindId).catch(() => {});
      } else if (state.activeConversationId !== bindId) {
        setActiveConversation(bindId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    init,
    model,
    setSelectedModel,
    conversationId,
    loadMessages,
    setActiveConversation,
    ensureActiveConversation,
  ]);

  // Persist active conversation onto this panel so layout restore rebinds.
  useEffect(() => {
    if (!panelId || !activeConversationId) return;
    useWorkspaceStore.getState().patchPanelMeta(panelId, {
      conversationId: activeConversationId,
    });
  }, [panelId, activeConversationId]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  const handleSend = () => {
    if (!input.trim() || isSending) return;
    sendMessage(input.trim());
    setInput("");
  };

  return (
    <div className="flex h-full flex-col">
      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto scrollbar-ghost px-4 py-3">
        {messages.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className="text-[11px] text-[var(--fg-faint)]">Ask anything. Responses stream in real-time.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {messages.map((msg) => (
              <div key={msg.id} className={msg.role === "user" ? "text-right" : ""}>
                <div
                  className={`inline-block max-w-[90%] rounded-lg px-3 py-2 text-[12px] leading-relaxed ${
                    msg.role === "user"
                      ? "bg-indigo-500/10 text-[var(--fg)]"
                      : "bg-white/[0.06] text-[var(--fg)]/90"
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                </div>
              </div>
            ))}
            {isSending && (
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--fg-faint)]">
                <Loader2 size={10} className="animate-spin" /> thinking
              </div>
            )}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="shrink-0 p-3 pt-0">
        <div className="flex items-center gap-2 rounded-lg bg-white/[0.06] px-3 py-2 transition-colors focus-within:bg-white/[0.06]">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
            placeholder={`Message ${selectedModelId}...`}
            className="flex-1 bg-transparent text-[12px] text-[var(--fg)] placeholder:text-[var(--fg-faint)] focus:outline-none"
          />
          <button
            onClick={handleSend}
            disabled={isSending || !input.trim()}
            className="rounded p-1 text-[var(--fg-muted)] transition-colors hover:text-indigo-400 disabled:opacity-30"
          >
            {isSending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
          </button>
        </div>
      </div>
    </div>
  );
}
