import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Loader2,
  MessageSquare,
  Plus,
  Send,
  ShieldCheck,
  Square,
  SquareTerminal,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import clsx from "clsx";
import type { TaskWorktree } from "@/lib/tasks";
import {
  EMPTY_THREAD,
  useClaudeChatStore,
} from "@/stores/claude-chat-store";

const TOOL_LABELS: Record<string, string> = {
  Read: "Reading the task",
  Grep: "Searching the task",
  Glob: "Finding files",
  Task: "Planning the next step",
  WebSearch: "Searching the web",
  WebFetch: "Reading a page",
  Bash: "Checking the workspace",
};

function activityLabel(tool: string | null): string {
  if (!tool) return "Thinking";
  return TOOL_LABELS[tool] ?? `Using ${tool}`;
}

/** Claude's answer: compact markdown that fits a 1529×640 workspace. */
function AnswerText({ text }: { text: string }) {
  return (
    <div className="text-[11px] leading-relaxed text-[var(--fg)]/90 [&_a]:text-[var(--peach)] [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--edge)] [&_blockquote]:pl-2 [&_blockquote]:text-[var(--fg-muted)] [&_code]:rounded [&_code]:bg-white/10 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[10px] [&_h1]:mb-1 [&_h1]:mt-2 [&_h1]:text-[13px] [&_h1]:font-semibold [&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-[12px] [&_h2]:font-semibold [&_h3]:mb-1 [&_h3]:mt-2 [&_h3]:text-[11px] [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-4 [&_p]:my-1 [&_pre]:my-1 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-black/30 [&_pre]:p-2 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-4">
      <ReactMarkdown>{text}</ReactMarkdown>
    </div>
  );
}

/**
 * S3 chat room. A structured Claude Code session per task, read-only by
 * default. It sits over the live terminal areas; closing it returns to them.
 */
export function ClaudeChatPanel({
  task,
  onClose,
  onContinueInTerminal,
}: {
  task: TaskWorktree;
  onClose: () => void;
  onContinueInTerminal: (sessionId: string) => void;
}) {
  const thread = useClaudeChatStore((s) => s.byTask[task.id] ?? EMPTY_THREAD);
  const load = useClaudeChatStore((s) => s.load);
  const send = useClaudeChatStore((s) => s.send);
  const cancel = useClaudeChatStore((s) => s.cancel);
  const reset = useClaudeChatStore((s) => s.reset);
  const clearError = useClaudeChatStore((s) => s.clearError);

  const [input, setInput] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void load(task.id);
  }, [task.id, load]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread.messages, thread.activity]);

  const canSend =
    !thread.sending &&
    !thread.stopping &&
    !thread.loading &&
    thread.available &&
    input.trim().length > 0;
  const last = thread.messages[thread.messages.length - 1];
  const showTyping = thread.sending && (!last || last.role !== "assistant" || !last.content);

  const handleSend = () => {
    if (!canSend) return;
    send(task.id, input);
    setInput("");
  };

  const handleReset = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    const ok = await reset(task.id);
    if (ok) {
      setConfirmReset(false);
      setInput("");
    }
  };

  return (
    <div className="flex h-full flex-col bg-[var(--bg-0)]">
      {/* Room header */}
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--edge)] px-3">
        <MessageSquare size={12} className="shrink-0 text-[var(--peach)]" />
        <span className="min-w-0 truncate font-display text-[9px] font-bold uppercase tracking-[0.2em] text-[var(--peach)]">
          Claude chat
        </span>
        <span className="max-w-[150px] truncate font-mono text-[9px] text-[var(--lav-mut)]">
          {task.name}
        </span>
        <span
          className="flex shrink-0 items-center gap-1 rounded bg-[var(--cyan-alive)]/10 px-1.5 py-0.5 text-[8px] text-[var(--cyan-alive)]/90"
          title="Claude can read this task, but cannot edit its files from chat."
        >
          <ShieldCheck size={9} />
          read-only
        </span>
        <span className="shrink-0 font-mono text-[8px] text-[var(--fg-faint)]">
          {thread.sessionId ? thread.sessionId.slice(0, 8) : "new session"}
        </span>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {confirmReset ? (
            <span className="flex items-center gap-1.5 text-[9px] text-[var(--peach)]">
              Start a clean chat?
              <button
                type="button"
                onClick={() => void handleReset()}
                disabled={thread.sending}
                className="rounded px-1.5 py-0.5 font-semibold text-red-200 hover:bg-red-500/10 disabled:opacity-40"
              >
                Start over
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="text-[var(--fg-faint)] hover:text-[var(--fg)]"
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => void handleReset()}
              disabled={thread.sending || thread.stopping || thread.loading}
              title="Start a clean Claude session for this task"
              className="flex items-center gap-1 rounded px-1.5 py-1 text-[9px] text-[var(--fg-faint)] hover:bg-white/[0.05] hover:text-[var(--fg-muted)] disabled:opacity-40"
            >
              <Plus size={10} />
              New chat
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Back to the terminal areas"
            className="flex items-center gap-1 rounded px-1.5 py-1 text-[9px] text-[var(--fg-muted)] hover:bg-white/[0.06] hover:text-[var(--fg)]"
          >
            <SquareTerminal size={10} />
            Show terminal
          </button>
          <button
            type="button"
            onClick={() => {
              if (thread.sessionId) onContinueInTerminal(thread.sessionId);
            }}
            disabled={!thread.sessionId || thread.loading || thread.sending || thread.stopping}
            title="Open a forked copy of this conversation in a real terminal. The chat keeps its own session."
            className="flex items-center gap-1 rounded bg-[var(--peach)]/12 px-2 py-1 text-[9px] font-semibold text-[var(--peach)] ring-1 ring-[var(--edge-hi)] hover:bg-[var(--peach)]/20 disabled:opacity-40"
          >
            <SquareTerminal size={10} />
            Continue in terminal
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close chat"
            className="rounded p-1 text-[var(--fg-faint)] hover:text-[var(--fg)]"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* Transcript */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto scrollbar-ghost px-3 py-3">
        {thread.loading && thread.messages.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-[10px] text-[var(--fg-faint)]">
            <Loader2 size={12} className="animate-spin" />
            Loading this task's conversation…
          </div>
        ) : thread.messages.length === 0 ? (
          <div className="mx-auto flex h-full max-w-[520px] flex-col items-center justify-center gap-2 text-center">
            <MessageSquare size={26} className="text-[var(--peach)]/35" />
            <p className="text-[12px] text-[var(--fg-muted)]">Ask Claude about this task.</p>
            <p className="max-w-[390px] text-[10px] leading-relaxed text-[var(--fg-faint)]">
              Chat is a structured Claude Code session in read-only plan mode. It can read the
              task and reason with you; use <span className="text-[var(--lav-mut)]">Continue in terminal</span>{" "}
              for a forked copy that can make changes.
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-[720px] space-y-3">
            {thread.messages.map((message) => (
              <div
                key={message.id}
                className={message.role === "user" ? "flex justify-end" : "flex justify-start"}
              >
                <div
                  className={clsx(
                    "max-w-[88%] rounded-lg px-3 py-2",
                    message.role === "user"
                      ? "border border-[var(--peach)]/20 bg-[var(--peach)]/10 text-[11px] leading-relaxed text-[var(--fg)]"
                      : "border border-white/[0.08] bg-white/[0.045]"
                  )}
                >
                  {message.role === "user" ? (
                    <p className="whitespace-pre-wrap">{message.content}</p>
                  ) : message.content ? (
                    <AnswerText text={message.content} />
                  ) : (
                    <span className="flex items-center gap-1.5 py-0.5 text-[10px] text-[var(--fg-faint)]">
                      <span className="flex gap-0.5">
                        <span className="h-1 w-1 animate-pulse rounded-full bg-[var(--peach)]" />
                        <span className="h-1 w-1 animate-pulse rounded-full bg-[var(--peach)] [animation-delay:120ms]" />
                        <span className="h-1 w-1 animate-pulse rounded-full bg-[var(--peach)] [animation-delay:240ms]" />
                      </span>
                      {activityLabel(thread.activity)}
                    </span>
                  )}
                </div>
              </div>
            ))}
            {showTyping && last?.role !== "assistant" && (
              <div className="flex items-center gap-1.5 text-[10px] text-[var(--fg-faint)]">
                <Loader2 size={10} className="animate-spin" />
                {activityLabel(thread.activity)}…
              </div>
            )}
            {thread.sending && last?.role === "assistant" && last.content && (
              <div className="flex items-center gap-1.5 text-[9px] text-[var(--fg-faint)]">
                <Loader2 size={9} className="animate-spin" />
                {activityLabel(thread.activity)}…
              </div>
            )}
          </div>
        )}
      </div>

      {!thread.available && (
        <div className="flex shrink-0 items-start gap-2 border-t border-amber-300/20 bg-amber-400/10 px-3 py-2 text-[10px] text-amber-100/90">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>
            Claude Code was not found on PATH. Install it and reopen this room; existing chat
            history is still here.
          </span>
        </div>
      )}

      {thread.error && (
        <div className="flex shrink-0 items-start gap-2 border-t border-red-400/25 bg-red-500/10 px-3 py-2 text-[10px] text-red-100/90">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{thread.error}</span>
          <button
            type="button"
            onClick={() => clearError(task.id)}
            className="shrink-0 text-red-200/60 hover:text-red-100"
            title="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* Composer */}
      <div className="shrink-0 border-t border-[var(--edge)] p-2.5">
        {thread.stopping && (
          <p className="mx-auto mb-1 flex max-w-[720px] items-center gap-1.5 text-[9px] text-[var(--fg-faint)]">
            <Loader2 size={9} className="animate-spin" />
            Stopping Claude…
          </p>
        )}
        <div className="mx-auto flex max-w-[720px] items-end gap-2 rounded-lg border border-[var(--edge)] bg-black/25 p-1.5 focus-within:border-[var(--edge-hi)]">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            rows={2}
            maxLength={20000}
            disabled={!thread.available}
            placeholder={
              thread.available
                ? "Ask about this task…  Enter to send · Shift+Enter for a new line"
                : "Claude Code is not available."
            }
            className="max-h-28 min-h-[38px] flex-1 resize-none bg-transparent px-1.5 py-1 text-[11px] leading-relaxed text-[var(--fg)] outline-none placeholder:text-[var(--fg-faint)] disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => (thread.sending ? cancel(task.id) : handleSend())}
            disabled={!thread.sending && !canSend}
            title={thread.sending ? "Stop this turn" : "Send"}
            className={clsx(
              "mb-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md ring-1 ring-[var(--edge-hi)] disabled:opacity-35",
              thread.sending
                ? "bg-red-500/15 text-red-200 hover:bg-red-500/25"
                : "bg-[var(--peach)]/15 text-[var(--peach)] hover:bg-[var(--peach)]/25"
            )}
          >
            {thread.stopping ? (
              <Loader2 size={11} className="animate-spin" />
            ) : thread.sending ? (
              <Square size={10} fill="currentColor" />
            ) : (
              <Send size={12} />
            )}
          </button>
        </div>
        <p className="mx-auto mt-1 max-w-[720px] text-[8px] text-[var(--fg-faint)]">
          Chat is read-only. The transcript and Claude session stay on this machine, tied to this
          task. <span className="text-[var(--lav-mut)]">Continue in terminal</span> creates a
          forked copy — never a second writer to this session.
        </p>
      </div>
    </div>
  );
}
