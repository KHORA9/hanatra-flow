import { useContext, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Globe,
  ArrowUp,
  ArrowDown,
  GitBranch,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import clsx from "clsx";
import { api } from "@/lib/api";
import { changeLabel, MAX_BRIEF_CHARS, type TaskStatus } from "@/lib/tasks";
import { useTaskChanges } from "@/lib/use-task-changes";
import { useTaskStore } from "@/stores/task-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { TerminalPanelContent } from "@/components/panels/TerminalPanel";
import { PanelActiveContext } from "@/components/panel-active-context";
import { ReviewRoom } from "@/components/panels/ReviewRoom";
import { ClaudeChatPanel } from "@/components/panels/ClaudeChatPanel";

type SlotCount = 1 | 2 | 4;

const AGENTS = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "opencode", label: "opencode" },
  { value: "", label: "Shell" },
] as const;

// One area by default: every area is a live PTY, and the app caps terminals at
// four in total. The director can still ask for 2 or 4 explicitly.
const DEFAULT_SLOTS: SlotCount = 1;

function slotGrid(count: SlotCount): string {
  if (count === 1) return "grid-cols-1 grid-rows-1";
  if (count === 2) return "grid-cols-1 grid-rows-2";
  return "grid-cols-2 grid-rows-2";
}

/** Save a task's scratch notes in settings kv (one row per task). */
function notesKey(taskId: string): string {
  return `task-notes:${taskId}`;
}

export function TaskSpacePanelContent({
  taskId,
  panelId,
}: {
  taskId?: string;
  panelId: string;
}) {
  const repo = useTaskStore((s) => s.repo);
  const tasks = useTaskStore((s) => s.tasks);
  const statuses = useTaskStore((s) => s.statuses);
  const statusVersion = useTaskStore((s) => s.statusVersion);
  const loading = useTaskStore((s) => s.loading);
  const creating = useTaskStore((s) => s.creating);
  const removing = useTaskStore((s) => s.removing);
  const error = useTaskStore((s) => s.error);
  const init = useTaskStore((s) => s.init);
  const refresh = useTaskStore((s) => s.refresh);
  const refreshStatus = useTaskStore((s) => s.refreshStatus);
  const create = useTaskStore((s) => s.create);
  const remove = useTaskStore((s) => s.remove);
  const clearError = useTaskStore((s) => s.clearError);
  const notice = useTaskStore((s) => s.notice);
  const clearNotice = useTaskStore((s) => s.clearNotice);
  const syncList = useTaskStore((s) => s.syncList);

  const [selectedId, setSelectedId] = useState<string | null>(taskId ?? null);
  const [name, setName] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const [base, setBase] = useState("");
  const [shareDeps, setShareDeps] = useState(false);
  const [brief, setBrief] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [forceRemove, setForceRemove] = useState(false);
  const [removeBranch, setRemoveBranch] = useState(false);
  const [slots, setSlots] = useState<SlotCount>(DEFAULT_SLOTS);
  const [slotCmds, setSlotCmds] = useState<string[]>(["claude"]);
  const [focusSlot, setFocusSlot] = useState(0);
  const [tearingDown, setTearingDown] = useState(false);
  const [tab, setTab] = useState<"review" | "notes">("review");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [reviewFile, setReviewFile] = useState<string | null>(null);
  const [browserUrl, setBrowserUrl] = useState("");
  const [notes, setNotes] = useState("");
  const notesRef = useRef("");
  const notesLoadedRef = useRef(false);
  const notesDirtyRef = useRef(false);
  const notesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelActive = useContext(PanelActiveContext);

  useEffect(() => {
    void init();
  }, [init]);

  // A task made on the tablet shows up here without a manual refresh.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void syncList();
    };
    const timer = setInterval(tick, 8000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [syncList]);

  const active = tasks.find((t) => t.id === selectedId) ?? null;
  const activeId = active?.id ?? null;

  // The empty card opens the creator; put the cursor where the first action is.
  useEffect(() => {
    if (!active && !loading && tasks.length === 0) nameRef.current?.focus();
  }, [active, loading, tasks.length]);
  const status: TaskStatus | undefined = active ? statuses[active.id] : undefined;
  // The Review tab must see committed work too, so it lists the base diff, not
  // the uncommitted-only git status. Every status refresh retriggers the read.
  const {
    changes: reviewChanges,
    loading: changesLoading,
    error: changesError,
    truncated: reviewChangesTruncated,
    reload: reloadReviewChanges,
  } = useTaskChanges(activeId, statusVersion);

  const reviewTargets = slotCmds.slice(0, slots).map((cmd, i) => ({
    id: `${panelId}-area-${i}`,
    label: `Area ${i + 1} · ${AGENTS.find((a) => a.value === cmd)?.label ?? "Terminal"}`,
  }));

  // Load this task's saved dev-server URL when the selection changes.
  useEffect(() => {
    let cancelled = false;
    setBrowserUrl("");
    if (!active) return;
    (async () => {
      try {
        const { value } = await api.getSetting(`task-url:${active.id}`);
        if (!cancelled) setBrowserUrl(value ?? "");
      } catch {
        /* optional */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active?.id]);

  // Load this task's notes when the selection changes.
  useEffect(() => {
    let cancelled = false;
    setNotes("");
    notesLoadedRef.current = false;
    notesDirtyRef.current = false;
    if (!active) return;
    (async () => {
      try {
        const { value } = await api.getSetting(notesKey(active.id));
        if (!cancelled) {
          setNotes(value ?? "");
          notesRef.current = value ?? "";
          notesLoadedRef.current = true;
        }
      } catch {
        /* notes are optional */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active?.id]);

  // Flush only a real edit made after the load resolved — closing a panel
  // before its notes arrived must not overwrite what is stored.
  useEffect(() => {
    const taskId = active?.id;
    return () => {
      if (notesTimer.current) {
        clearTimeout(notesTimer.current);
        notesTimer.current = null;
      }
      if (taskId && notesLoadedRef.current && notesDirtyRef.current) {
        api.saveSetting(notesKey(taskId), notesRef.current).catch(() => {});
      }
    };
  }, [active?.id]);

  const saveNotes = (text: string) => {
    if (!active) return;
    setNotes(text);
    notesRef.current = text;
    notesDirtyRef.current = true;
    if (notesTimer.current) clearTimeout(notesTimer.current);
    notesTimer.current = setTimeout(() => {
      api.saveSetting(notesKey(active.id), text).catch(() => {});
      notesTimer.current = null;
    }, 600);
  };

  const setSlotCount = (count: SlotCount) => {
    setSlots(count);
    setSlotCmds((prev) => {
      const next = [...prev];
      while (next.length < count) next.push(next.length === 0 ? "claude" : "");
      return next.slice(0, count);
    });
    if (focusSlot >= count) setFocusSlot(0);
  };

  const onCreate = async () => {
    const note = brief.trim();
    const task = await create(name, base, shareDeps, note);
    if (!task) return;
    setName("");
    setBase("");
    setBrief("");
    setShareDeps(false);
    setSelectedId(task.id);
    setReviewOpen(false);
    setChatOpen(false);
    // A task made with a note opens on it, so the reason is the first thing seen.
    setTab(note ? "notes" : "review");
    // Bind this panel to the task so reopening from the spine focuses it.
    useWorkspaceStore.getState().patchPanelMeta(panelId, { taskId: task.id });
  };

  /** Hand the conversation to a real terminal as a fork, never a second writer. */
  const continueInTerminal = (sessionId: string) => {
    if (!active) return;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      return;
    }
    useWorkspaceStore.getState().openPanel("terminal", {
      cmd: `claude --resume ${sessionId} --fork-session`,
      cwd: active.path,
      title: `${active.name} · chat copy`,
    });
    setChatOpen(false);
  };

  const openTaskBrowser = () => {
    if (!active) return;
    let url = browserUrl.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
    api.saveSetting(`task-url:${active.id}`, url).catch(() => {});
    setBrowserUrl(url);
    useWorkspaceStore.getState().openPanel("webview", {
      url,
      title: `${active.name} · browser`,
    });
  };

  const onRemove = async () => {
    if (!active) return;
    // Dirty worktree: ask for the explicit discard before killing any terminals.
    if (status?.dirty && !forceRemove) {
      setForceRemove(true);
      return;
    }
    // Windows keeps the folder locked while a PTY child uses it as cwd. Stop
    // this task's areas, give the handles a moment, then remove.
    setTearingDown(true);
    await new Promise((resolve) => setTimeout(resolve, 450));
    const result = await remove(active.id, forceRemove, removeBranch);
    if (!result) {
      setTearingDown(false);
      // Agent edited since the last status refresh: the backend refused and
      // now offer the explicit discard instead of a dead end.
      if (useTaskStore.getState().error?.includes("uncommitted changes")) {
        setForceRemove(true);
      }
      return;
    }
    setTearingDown(false);
    setConfirmRemove(false);
    setForceRemove(false);
    const askedForBranch = removeBranch;
    setRemoveBranch(false);
    setSelectedId(null);
    // When the branch was asked to go, stay open on the list so the answer
    // (removed, or kept and why) is read, not lost with the panel.
    if (askedForBranch) {
      useWorkspaceStore.getState().patchPanelMeta(panelId, { taskId: "" });
    } else if (taskId) {
      useWorkspaceStore.getState().closePanel(panelId);
    }
  };

  const newTaskPanel = () => {
    useWorkspaceStore.getState().openPanel("task", { title: "Task Space" });
  };

  return (
    <div className="flex h-full flex-col text-[var(--fg)]">
      {/* Toolbar */}
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--edge)] px-2.5">
        <span className="flex min-w-0 items-center gap-1.5 text-[var(--peach)]">
          <GitBranch size={12} className="shrink-0" />
          <span className="truncate font-display text-[9px] font-bold uppercase tracking-[0.22em]">
            {active ? active.name : "Task space"}
          </span>
        </span>
        {active && (
          <span
            className="min-w-0 truncate font-mono text-[10px] text-[var(--lav-mut)]"
            title={active.path}
          >
            {active.branch}
          </span>
        )}
        {status && !status.missing && (
          <span className="flex shrink-0 items-center gap-1 font-mono text-[9px] text-[var(--fg-faint)]">
            {status.ahead != null && (
              <span
                className="flex items-center gap-0.5"
                title={`Commits ahead of ${status.upstream ?? "the base"}`}
              >
                <ArrowUp size={9} />
                {status.ahead}
              </span>
            )}
            {status.behind != null && (
              <span
                className="flex items-center gap-0.5"
                title={`Commits behind ${status.upstream ?? "the base"}`}
              >
                <ArrowDown size={9} />
                {status.behind}
              </span>
            )}
            {status.dirty && (
              <span className="text-[var(--peach)]">{status.changed.length} changed</span>
            )}
            {!status.dirty && !status.error && (
              <span className="text-[var(--cyan-alive)]/80">clean</span>
            )}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {active && (
            <button
              type="button"
              onClick={() => {
                setReviewOpen(false);
                setChatOpen((open) => !open);
              }}
              title="Claude chat — a structured, read-only session for this task"
              className={clsx(
                "flex items-center gap-1 rounded px-1.5 py-1 text-[9px] font-semibold",
                chatOpen
                  ? "bg-[var(--peach)]/15 text-[var(--peach)] ring-1 ring-[var(--edge-hi)]"
                  : "text-[var(--fg-faint)] hover:text-[var(--peach)]"
              )}
            >
              <MessageSquare size={11} />
              Chat
            </button>
          )}
          {active && (
            <button
              type="button"
              onClick={() => void refreshStatus(active.id)}
              title="Refresh git status"
              className="rounded p-1 text-[var(--fg-faint)] hover:text-[var(--peach)]"
            >
              <RefreshCw size={12} />
            </button>
          )}
          <button
            type="button"
            onClick={() => void refresh()}
            title="Refresh task list"
            className="rounded p-1 text-[var(--fg-faint)] hover:text-[var(--peach)]"
          >
            <Loader2 size={12} className={clsx(loading && "animate-spin")} />
          </button>
          <button
            type="button"
            onClick={newTaskPanel}
            title="New task workspace"
            className="rounded p-1 text-[var(--fg-faint)] hover:text-[var(--peach)]"
          >
            <Plus size={13} />
          </button>
        </div>
      </div>

      {error && (
        <div className="flex shrink-0 items-start gap-2 border-b border-red-400/25 bg-red-500/10 px-2.5 py-1.5 text-[10px] text-red-200/90">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{error}</span>
          <button type="button" onClick={clearError} className="shrink-0 text-red-200/60">
            ×
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-start gap-2 border-b border-[var(--edge)] bg-white/[0.04] px-2.5 py-1.5 text-[10px] text-[var(--fg-muted)]"
        >
          <span className="min-w-0 flex-1">{notice}</span>
          <button
            type="button"
            onClick={clearNotice}
            aria-label="Dismiss"
            className="shrink-0 text-[var(--fg-faint)]"
          >
            ×
          </button>
        </div>
      )}

      {/* Task picker / create */}
      {!active && (
        <div className="flex-1 overflow-y-auto p-3">
          <div className="mb-3 space-y-2 rounded-lg border border-[var(--edge)] bg-white/[0.03] p-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-[10px] font-semibold text-[var(--fg)]">
                {tasks.length === 0 ? "Make your first task" : "New task"}
              </p>
              {tasks.length === 0 && (
                <span className="font-mono text-[8px] uppercase tracking-[0.16em] text-[var(--peach)]">
                  Start here
                </span>
              )}
            </div>
            <p className="text-[10px] text-[var(--fg-faint)]">
              Each task gets its own folder and branch, cut from the project
              {repo ? <span className="text-[var(--lav-mut)]"> {repo}</span> : null}.
            </p>
            <div className="flex gap-1.5">
              <input
                ref={nameRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void onCreate()}
                placeholder="Task name (e.g. login-fix)"
                aria-label="Task name"
                className="min-w-0 flex-1 rounded bg-black/25 px-2 py-1.5 text-[11px] outline-none ring-1 ring-[var(--edge)] focus:ring-[var(--edge-hi)]"
              />
              <input
                value={base}
                onChange={(e) => setBase(e.target.value)}
                placeholder="HEAD"
                title="Base ref (branch, tag or commit)"
                aria-label="Base branch or ref"
                className="w-24 shrink-0 rounded bg-black/25 px-2 py-1.5 font-mono text-[10px] outline-none ring-1 ring-[var(--edge)] focus:ring-[var(--edge-hi)]"
              />
              <button
                type="button"
                onClick={() => void onCreate()}
                disabled={creating || !name.trim()}
                className="flex shrink-0 items-center gap-1 rounded bg-[var(--peach)]/15 px-2.5 py-1.5 text-[10px] font-semibold text-[var(--peach)] ring-1 ring-[var(--edge-hi)] disabled:opacity-40"
              >
                {creating ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
                Create
              </button>
            </div>
            <textarea
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              maxLength={MAX_BRIEF_CHARS}
              rows={2}
              placeholder="Task note (optional): what is this task for?"
              aria-label="Task note"
              className="block w-full resize-none rounded bg-black/25 px-2 py-1.5 text-[10px] leading-4 outline-none ring-1 ring-[var(--edge)] placeholder:text-[var(--fg-faint)] focus:ring-[var(--edge-hi)]"
            />
            <label className="flex items-center gap-1.5 text-[9px] text-[var(--fg-faint)]">
              <input
                type="checkbox"
                checked={shareDeps}
                onChange={(e) => setShareDeps(e.target.checked)}
                className="accent-[var(--peach)]"
              />
              Share the repo's node_modules (fast start; skip if dependencies differ per branch)
            </label>
          </div>

          {tasks.length === 0 && !loading ? (
            <div className="rounded-lg border border-dashed border-[var(--peach)]/30 bg-[var(--peach)]/[0.04] px-3 py-4">
              <p className="text-[11px] font-semibold text-[var(--fg)]">No tasks yet</p>
              <p className="mt-1 text-[10px] leading-4 text-[var(--fg-faint)]">
                Type a name in the box above, then click <span className="font-semibold text-[var(--peach)]">Create</span>.
              </p>
              <p className="mt-1 text-[9px] leading-4 text-[var(--fg-faint)]">
                It will appear here and on your head link.
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {tasks.map((task) => {
                const st = statuses[task.id];
                return (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(task.id);
                      setConfirmRemove(false);
                      setRemoveBranch(false);
                      setReviewOpen(false);
                      setChatOpen(false);
                      useWorkspaceStore.getState().patchPanelMeta(panelId, { taskId: task.id });
                    }}
                    className="flex w-full items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-left hover:border-[var(--edge)] hover:bg-white/[0.05]"
                  >
                    <span
                      className={clsx(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        st?.dirty ? "bg-[var(--peach)]" : "bg-[var(--cyan-alive)]/70"
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate text-[11px]">{task.name}</span>
                    <span className="shrink-0 font-mono text-[9px] text-[var(--fg-faint)]">
                      {st?.error
                        ? "error"
                        : st?.changed.length
                          ? `${st.changed.length} changed`
                          : "clean"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Task workspace */}
      {active && (
        <div className="relative flex min-h-0 flex-1">
          {/* Left column: change review + notes */}
          <div className="flex w-[236px] shrink-0 flex-col border-r border-[var(--edge)]">
            <div className="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--edge)] px-1.5">
              {(["review", "notes"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={clsx(
                    "rounded px-2 py-1 font-display text-[9px] font-bold uppercase tracking-[0.18em]",
                    tab === key
                      ? "bg-white/[0.07] text-[var(--peach)]"
                      : "text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
                  )}
                >
                  {key === "review" ? `Review${reviewChanges.length ? ` ${reviewChanges.length}` : ""}` : "Notes"}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setRemoveBranch(false);
                  setConfirmRemove(true);
                }}
                title="Remove this task workspace"
                className="ml-auto rounded p-1 text-[var(--fg-faint)] hover:text-red-300"
              >
                <Trash2 size={11} />
              </button>
            </div>

            {tab === "review" ? (
              <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setChatOpen(false);
                    setReviewFile(null);
                    setReviewOpen(true);
                  }}
                  className="mb-1 flex w-full items-center justify-center gap-1 rounded border border-[var(--edge)] bg-white/[0.03] px-1.5 py-1 text-[9px] text-[var(--peach)] hover:bg-white/[0.06]"
                >
                  Open review room
                </button>
                {changesLoading && (
                  <p className="flex items-center gap-1.5 px-1 py-2 text-[9px] text-[var(--fg-faint)]">
                    <Loader2 size={9} className="animate-spin" /> Reading changes since base…
                  </p>
                )}
                {status?.missing && (
                  <p className="px-1 py-2 text-[10px] text-red-300/80">
                    This folder no longer exists. Remove the task to clean the registry.
                  </p>
                )}
                {changesError && !status?.missing && (
                  <p className="px-1 py-2 text-[10px] text-red-300/80">{changesError}</p>
                )}
                {!changesLoading && !changesError && reviewChanges.length === 0 && (
                  <p className="px-1 py-2 text-[10px] text-[var(--fg-faint)]">
                    No changes against the task's base yet.
                  </p>
                )}
                {reviewChangesTruncated && (
                  <p className="px-1 py-1 text-[9px] text-[var(--peach)]">
                    List capped at 500 files.
                  </p>
                )}
                {reviewChanges.map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => {
                      setChatOpen(false);
                      setReviewFile(file.path);
                      setReviewOpen(true);
                    }}
                    className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left hover:bg-white/[0.06]"
                    title={file.path}
                  >
                    <span className="w-[52px] shrink-0 font-mono text-[8px] uppercase tracking-wider text-[var(--peach)]/80">
                      {changeLabel(file.code)}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[9px] text-[var(--fg-muted)]">
                      {file.path}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <textarea
                value={notes}
                onChange={(e) => saveNotes(e.target.value)}
                onBlur={() => active && api.saveSetting(notesKey(active.id), notes).catch(() => {})}
                placeholder="Scratch notes for this task — briefs, decisions, what the agent got wrong."
                className="min-h-0 flex-1 resize-none bg-transparent p-2 text-[10px] leading-relaxed text-[var(--fg-muted)] outline-none placeholder:text-[var(--fg-faint)]"
              />
            )}

            <div className="shrink-0 border-t border-[var(--edge)] px-2 py-1.5">
              <p className="truncate font-mono text-[8px] text-[var(--fg-faint)]" title={active.path}>
                {active.path}
              </p>
              {active.shared_deps === 1 && (
                <p className="mt-0.5 text-[8px] text-[var(--lav-mut)]">node_modules shared with repo</p>
              )}
              <div className="mt-1.5 flex items-center gap-1">
                <input
                  value={browserUrl}
                  onChange={(e) => setBrowserUrl(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && openTaskBrowser()}
                  placeholder="localhost:3000"
                  title="This task's dev server — opens in Flow's Browser panel"
                  className="min-w-0 flex-1 rounded bg-black/25 px-1.5 py-1 font-mono text-[8px] text-[var(--fg-muted)] outline-none ring-1 ring-[var(--edge)] focus:ring-[var(--edge-hi)]"
                />
                <button
                  type="button"
                  onClick={openTaskBrowser}
                  disabled={!browserUrl.trim()}
                  title="Open this task's dev server in a Browser panel"
                  className="rounded p-1 text-[var(--fg-faint)] hover:text-[var(--peach)] disabled:opacity-40"
                >
                  <Globe size={10} />
                </button>
              </div>
            </div>
          </div>

          {/* Right: split terminal areas */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-[var(--edge)] px-2">
              <span className="font-display text-[9px] font-bold uppercase tracking-[0.18em] text-[var(--lav-mut)]">
                Areas
              </span>
              {([1, 2, 4] as const).map((count) => (
                <button
                  key={count}
                  type="button"
                  onClick={() => setSlotCount(count)}
                  className={clsx(
                    "rounded px-1.5 py-0.5 font-mono text-[9px]",
                    slots === count
                      ? "bg-[var(--peach)]/15 text-[var(--peach)] ring-1 ring-[var(--edge-hi)]"
                      : "text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
                  )}
                >
                  {count}
                </button>
              ))}
              <span className="ml-auto truncate text-[8px] text-[var(--fg-faint)]">
                Each area is a live terminal · 4 PTYs max app-wide
              </span>
            </div>

            {tearingDown ? (
              <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[10px] text-[var(--fg-faint)]">
                <Loader2 size={12} className="animate-spin" /> Closing task terminals…
              </div>
            ) : (
            <div className={clsx("grid min-h-0 flex-1 gap-px bg-[var(--edge)] p-px", slotGrid(slots))}>
              {slotCmds.slice(0, slots).map((cmd, i) => (
                <div
                  key={`${active.id}-slot-${i}-${cmd}`}
                  onMouseDown={() => setFocusSlot(i)}
                  className="relative flex min-h-0 flex-col bg-[var(--bg-0)]"
                >
                  <div className="flex h-6 shrink-0 items-center gap-1 border-b border-[var(--edge)]/60 px-1.5">
                    <span className="font-mono text-[8px] text-[var(--fg-faint)]">
                      {i + 1}
                    </span>
                    <select
                      value={cmd}
                      onChange={(e) => {
                        const next = [...slotCmds];
                        next[i] = e.target.value;
                        setSlotCmds(next);
                      }}
                      className="rounded bg-transparent font-mono text-[8px] text-[var(--lav-mut)] outline-none"
                    >
                      {AGENTS.map((a) => (
                        <option key={a.value} value={a.value} className="bg-[var(--bg-0)]">
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-h-0 flex-1">
                    {/* No panelId: area ids are not workspace panels, so Radar
                        must not raise alerts it cannot bring forward. */}
                    <TerminalPanelContent
                      cmd={cmd || undefined}
                      cwd={active.path}
                      inputId={`${panelId}-area-${i}`}
                      seen={panelActive && focusSlot === i}
                      stdinMuted={!panelActive || focusSlot !== i}
                    />
                  </div>
                </div>
              ))}
            </div>
            )}
          </div>

          {/* Review / chat overlays: terminals stay mounted underneath (their PTYs live). */}
          {reviewOpen && (
            <div className="absolute inset-0 z-20">
              <ReviewRoom
                task={active}
                targets={reviewTargets}
                changed={reviewChanges}
                changedTruncated={reviewChangesTruncated}
                onRefreshChanges={reloadReviewChanges}
                initialFile={reviewFile ?? undefined}
                onClose={() => setReviewOpen(false)}
              />
            </div>
          )}
          {chatOpen && (
            <div className="absolute inset-0 z-20">
              <ClaudeChatPanel
                task={active}
                onClose={() => setChatOpen(false)}
                onContinueInTerminal={continueInTerminal}
              />
            </div>
          )}

          {/* Remove confirmation */}
          {confirmRemove && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/55 p-4">
              <div className="w-full max-w-[340px] rounded-lg border border-[var(--edge)] bg-[var(--bg-0)] p-3">
                <p className="text-[11px] text-[var(--fg)]">Remove “{active.name}”?</p>
                <p className="mt-1 text-[10px] text-[var(--fg-faint)]">
                  The folder is removed. Uncommitted changes are only discarded if you choose
                  “Remove anyway”.
                </p>
                <label className="mt-2 flex items-start gap-1.5 text-[10px] text-[var(--fg-muted)]">
                  <input
                    type="checkbox"
                    checked={removeBranch}
                    onChange={(e) => setRemoveBranch(e.target.checked)}
                    className="mt-0.5 accent-[var(--peach)]"
                  />
                  <span>
                    Remove branch <span className="font-mono">{active.branch}</span> too. Flow keeps
                    it anyway if it holds saved changes.
                  </span>
                </label>
                <div className="mt-3 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmRemove(false);
                      setForceRemove(false);
                      setRemoveBranch(false);
                    }}
                    className="rounded px-2 py-1 text-[10px] text-[var(--fg-muted)] hover:text-[var(--fg)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void onRemove()}
                    disabled={removing === active.id || tearingDown}
                    className={clsx(
                      "flex items-center gap-1 rounded px-2.5 py-1 text-[10px] font-semibold ring-1",
                      forceRemove
                        ? "bg-red-500/15 text-red-200 ring-red-400/40"
                        : "bg-white/[0.06] text-[var(--fg)] ring-[var(--edge)]"
                    )}
                  >
                    {removing === active.id || tearingDown ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <Trash2 size={11} />
                    )}
                    {forceRemove ? "Remove anyway" : "Remove"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
