import { useState, useRef, useEffect } from "react";
import { motion } from "framer-motion";
import { needsChatColdStartCreate, pickChatOpenConversationId } from "@/lib/chat-open-bind";
import { useChatStore } from "@/stores/chat-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { Send, Loader2, Sparkles } from "lucide-react";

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
          <motion.div 
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex h-full flex-col items-center justify-center gap-3"
          >
            <div className="relative">
              <Sparkles size={32} className="text-[var(--accent)]/30 animate-glow-pulse" />
              <div className="absolute inset-0 animate-pulse-ring rounded-full" />
            </div>
            <p className="text-[12px] text-[var(--fg-muted)] text-center max-w-[200px]">
              Ask anything. Responses stream in real-time.
            </p>
          </motion.div>
        ) : (
          <div className="space-y-3">
            {messages.map((msg, idx) => (
              <motion.div
                key={msg.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: idx * 0.05 }}
                className={msg.role === "user" ? "text-right" : ""}
              >
                <div
                  className={`inline-block max-w-[90%] rounded-lg px-3 py-2 text-[12px] leading-relaxed ${
                    msg.role === "user"
                      ? "bg-indigo-500/10 text-[var(--fg)] border border-indigo-500/20"
                      : "bg-white/[0.06] text-[var(--fg)]/90 border border-white/[0.08]"
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                </div>
              </motion.div>
            ))}
            {isSending && (
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex items-center gap-1.5 text-[11px] text-[var(--fg-faint)]"
              >
                <Loader2 size={10} className="animate-spin" /> thinking
              </motion.div>
            )}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="shrink-0 p-3 pt-0">
        <motion.div 
          className="flex items-center gap-2 rounded-lg bg-white/[0.06] px-3 py-2 transition-all duration-200 focus-within:bg-white/[0.08] focus-within:ring-2 focus-within:ring-[var(--accent-glow)] border border-transparent focus-within:border-[var(--accent)]/30"
          whileFocus={{ scale: 1.01 }}
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
            placeholder={`Message ${selectedModelId}...`}
            className="flex-1 bg-transparent text-[12px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/70 focus:outline-none"
          />
          <motion.button
            onClick={handleSend}
            disabled={isSending || !input.trim()}
            whileHover={{ scale: isSending ? 1 : 1.1 }}
            whileTap={{ scale: isSending ? 1 : 0.95 }}
            className="rounded p-1 text-[var(--fg-muted)] transition-all duration-200 hover:text-indigo-400 disabled:opacity-30 disabled:cursor-not-allowed hover:bg-indigo-500/10"
          >
            {isSending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
          </motion.button>
        </motion.div>
      </div>
    </div>
  );
}
