import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  CornerDownRight,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import clsx from "clsx";
import {
  anchorFor,
  parseUnifiedDiff,
  reanchorNote,
  reviewPrompt,
  type DiffFile,
  type ReviewSide,
} from "@/lib/review";
import { tasksApi, type ChangedFile, type TaskWorktree } from "@/lib/tasks";
import { useReviewStore } from "@/stores/review-store";

const NO_NOTES: never[] = [];

export interface ReviewTarget {
  id: string;
  label: string;
}

/** Notes accept markdown; keep it compact inside diff rows and the sidebar. */
function NoteText({ text, clamp = false }: { text: string; clamp?: boolean }) {
  return (
    <div
      className={clsx(
        "text-[9px] leading-snug text-[var(--fg-muted)] [&_a]:text-[var(--peach)] [&_code]:rounded [&_code]:bg-white/10 [&_code]:px-0.5 [&_code]:font-mono [&_ol]:my-0 [&_ol]:list-decimal [&_ol]:pl-3 [&_p]:m-0 [&_ul]:my-0 [&_ul]:list-disc [&_ul]:pl-3",
        clamp && "line-clamp-2"
      )}
    >
      <ReactMarkdown>{text}</ReactMarkdown>
    </div>
  );
}

/** Files of one task's diff, the notes on them, and the send-to-agent batch. */
export function ReviewRoom({
  task,
  targets,
  changed,
  changedTruncated,
  onRefreshChanges,
  onClose,
  initialFile,
}: {
  task: TaskWorktree;
  targets: ReviewTarget[];
  /** Base-aware list owned by the panel; the room never fetches it itself. */
  changed: ChangedFile[];
  changedTruncated: boolean;
  onRefreshChanges: () => void;
  onClose: () => void;
  initialFile?: string;
}) {
  const notes = useReviewStore((s) => s.notesByTask[task.id] ?? NO_NOTES);
  const loading = useReviewStore((s) => s.loading);
  const sending = useReviewStore((s) => s.sending);
  const error = useReviewStore((s) => s.error);
  const load = useReviewStore((s) => s.load);
  const add = useReviewStore((s) => s.add);
  const setResolved = useReviewStore((s) => s.setResolved);
  const remove = useReviewStore((s) => s.remove);
  const clearError = useReviewStore((s) => s.clearError);
  const sendNotes = useReviewStore((s) => s.send);

  const [raw, setRaw] = useState("");
  const [diffLoading, setDiffLoading] = useState(true);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [omitted, setOmitted] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const [truncated, setTruncated] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<string | null>(initialFile ?? null);
  const [side, setSide] = useState<ReviewSide>("new");
  const [draft, setDraft] = useState<{ file: string; anchor: number; focus: number } | null>(null);
  const [draftText, setDraftText] = useState("");
  const [target, setTarget] = useState(targets[0]?.id ?? "");
  const [showBatch, setShowBatch] = useState(false);
  const dragging = useRef(false);

  useEffect(() => {
    if (!targets.some((t) => t.id === target)) setTarget(targets[0]?.id ?? "");
  }, [targets, target]);
  const draftRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void load(task.id);
  }, [load, task.id]);

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  // One diff request per task; the file list comes from the change list, so
  // this only needs to fetch the reviewable text.
  useEffect(() => {
    let cancelled = false;
    setDiffLoading(true);
    setDiffError(null);
    (async () => {
      try {
        const shown = changed.slice(0, 60);
        const results: ({ diff: string; truncated: boolean } | null)[] = new Array(shown.length);
        const unreadable: string[] = [];
        // Four at a time: fast on a normal task, still bounded on a huge one.
        for (let start = 0; start < shown.length; start += 4) {
          await Promise.all(
            shown.slice(start, start + 4).map(async (file, offset) => {
              try {
                results[start + offset] = await tasksApi.diff(task.id, file.path);
              } catch {
                // A file can vanish between the list and the diff, or be unreadable.
                unreadable.push(file.path);
              }
            })
          );
        }
        if (!cancelled) {
          const clipped: Record<string, boolean> = {};
          for (const [i, file] of shown.entries()) {
            if (results[i]?.truncated) clipped[file.path] = true;
          }
          setRaw(results.map((r) => r?.diff ?? "").join("\n"));
          setOmitted(Math.max(0, changed.length - shown.length));
          setFailed(unreadable);
          setTruncated(clipped);
        }
      } catch (e) {
        if (!cancelled) setDiffError(String(e));
      } finally {
        if (!cancelled) setDiffLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [task.id, changed]);

  const files: DiffFile[] = useMemo(() => parseUnifiedDiff(raw), [raw]);
  const activeFile = files.find((f) => f.path === selected) ?? files[0] ?? null;
  const unresolved = notes.filter((n) => !n.resolved);

  useEffect(() => {
    if (!selected && files[0]) setSelected(files[0].path);
  }, [files, selected]);

  // A deleted file only has an old side; do not open it on an empty after view.
  useEffect(() => {
    if (activeFile) setSide(activeFile.deleted ? "old" : "new");
  }, [activeFile?.path, activeFile?.deleted]);

  // Inline notes sit at their re-anchored line, never once per line in a range.
  const placements = useMemo(() => {
    const map = new Map<
      string,
      { line: number; endLine: number | null; side: ReviewSide; orphan: boolean }
    >();
    for (const note of notes) {
      const file = files.find((f) => f.path === note.file);
      if (!file) {
        map.set(note.id, {
          line: note.line,
          endLine: note.end_line,
          side: note.side,
          orphan: true,
        });
        continue;
      }
      const anchor = reanchorNote(
        {
          side: note.side,
          line: note.line,
          endLine: note.end_line,
          anchor: note.anchor,
        },
        file
      );
      map.set(note.id, {
        line: anchor.line,
        endLine: anchor.endLine,
        side: note.side,
        orphan: anchor.orphan,
      });
    }
    return map;
  }, [notes, files]);

  const startDraft = (file: string, line: number) => {
    setDraft({ file, anchor: line, focus: line });
    setDraftText("");
    window.setTimeout(() => draftRef.current?.focus(), 0);
  };

  const extendDraft = (line: number) => {
    if (!draft) return;
    setDraft({ ...draft, focus: line });
  };

  const saveDraft = async () => {
    if (!draft || !activeFile) return;
    const line = Math.min(draft.anchor, draft.focus);
    const end = Math.max(draft.anchor, draft.focus);
    const note = await add({
      taskId: task.id,
      file: draft.file,
      side,
      line,
      endLine: end > line ? end : null,
      text: draftText,
      anchor: anchorFor(activeFile, side, line),
    });
    if (note) {
      setDraft(null);
      setDraftText("");
    }
  };

  const batchText = reviewPrompt(
    task.name,
    task.branch,
    unresolved.map((n) => {
      const place = placements.get(n.id);
      return {
        file: n.file,
        side: place?.side ?? n.side,
        line: place?.line ?? n.line,
        endLine: place?.endLine ?? n.end_line,
        text: n.text,
      };
    })
  );

  const send = async () => {
    if (unresolved.length === 0 || !target) return;
    const ok = await sendNotes(target, batchText);
    if (ok) setShowBatch(false);
  };

  return (
    <div className="relative flex h-full flex-col bg-[var(--bg-0)] text-[var(--fg)]">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--edge)] px-2.5">
        <span className="font-display text-[9px] font-bold uppercase tracking-[0.22em] text-[var(--peach)]">
          Review room
        </span>
        <span className="min-w-0 truncate font-mono text-[10px] text-[var(--lav-mut)]">
          {task.name}
        </span>
        <span className="shrink-0 font-mono text-[9px] text-[var(--fg-faint)]">
          {files.length} files · {unresolved.length} open notes
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              onRefreshChanges();
              void load(task.id);
            }}
            title="Re-read the task's diff and notes"
            className="rounded p-1 text-[var(--fg-faint)] hover:text-[var(--peach)]"
          >
            <RefreshCw size={10} />
          </button>
          <button
            type="button"
            onClick={() => setShowBatch(true)}
            disabled={unresolved.length === 0 || loading}
            className="flex items-center gap-1 rounded bg-[var(--peach)]/15 px-2 py-1 text-[10px] font-semibold text-[var(--peach)] ring-1 ring-[var(--edge-hi)] disabled:opacity-40"
          >
            <Send size={10} /> Send {unresolved.length || ""}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-2 py-1 text-[10px] text-[var(--fg-muted)] hover:text-[var(--peach)]"
          >
            Close
          </button>
        </div>
      </div>

      {(error || diffError) && (
        <div className="flex shrink-0 items-start gap-2 border-b border-red-400/25 bg-red-500/10 px-2.5 py-1.5 text-[10px] text-red-200/90">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{error ?? diffError}</span>
          <button
            type="button"
            onClick={() => {
              clearError();
              setDiffError(null);
            }}
            className="shrink-0"
          >
            ×
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* File tree + note threads */}
        <div className="flex w-[230px] shrink-0 flex-col border-r border-[var(--edge)]">
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {diffLoading && (
              <p className="flex items-center gap-1.5 px-1 py-2 text-[10px] text-[var(--fg-faint)]">
                <Loader2 size={11} className="animate-spin" /> Reading changes…
              </p>
            )}
            {files.map((file) => {
              const count = notes.filter((n) => n.file === file.path && !n.resolved).length;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelected(file.path)}
                  className={clsx(
                    "flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left",
                    activeFile?.path === file.path
                      ? "bg-white/[0.07] text-[var(--peach)]"
                      : "text-[var(--fg-muted)] hover:bg-white/[0.05]"
                  )}
                  title={file.path}
                >
                  <ChevronRight size={9} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[9px]">{file.path}</span>
                  {file.renamed && (
                    <span className="shrink-0 text-[8px] text-[var(--lav-mut)]">renamed</span>
                  )}
                  {file.binary && (
                    <span className="shrink-0 text-[8px] text-[var(--lav-mut)]">binary</span>
                  )}
                  {truncated[file.path] && (
                    <span className="shrink-0 text-[8px] text-[var(--peach)]">cut off</span>
                  )}
                  {count > 0 && (
                    <span className="shrink-0 rounded bg-[var(--peach)]/20 px-1 text-[8px] text-[var(--peach)]">
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
            {!diffLoading && files.length === 0 && (
              <p className="px-1 py-2 text-[10px] text-[var(--fg-faint)]">No changes to review.</p>
            )}
            {changedTruncated && (
              <p className="px-1 py-2 text-[9px] text-[var(--peach)]">
                The task's change list is capped at 500 files — review the rest in the terminal.
              </p>
            )}
            {!diffLoading && omitted > 0 && (
              <p className="px-1 py-2 text-[9px] text-[var(--peach)]">
                {omitted} more file{omitted === 1 ? "" : "s"} not shown — review them in the
                task terminal.
              </p>
            )}
            {!diffLoading && failed.length > 0 && (
              <p className="px-1 py-2 text-[9px] text-red-300/80">
                Could not read: {failed.join(", ")}
              </p>
            )}
          </div>

          <div className="max-h-[40%] shrink-0 overflow-y-auto border-t border-[var(--edge)] p-1.5">
            <p className="mb-1 font-display text-[8px] font-bold uppercase tracking-[0.18em] text-[var(--lav-mut)]">
              Notes
            </p>
            {notes.length === 0 && (
              <p className="px-1 text-[9px] text-[var(--fg-faint)]">
                Click a line number to add a note.
              </p>
            )}
            {notes.map((note) => {
              const anchor = placements.get(note.id) ?? {
                line: note.line,
                endLine: note.end_line,
                side: note.side,
                orphan: true,
              };
              return (
                <div
                  key={note.id}
                  className={clsx(
                    "mb-1 rounded border px-1.5 py-1",
                    note.resolved
                      ? "border-transparent bg-white/[0.02] opacity-60"
                      : "border-[var(--edge)] bg-white/[0.04]"
                  )}
                >
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(note.file);
                        setSide(note.side);
                        setDraft(null);
                      }}
                      className="min-w-0 flex-1 truncate text-left font-mono text-[8px] text-[var(--lav-mut)]"
                      title={note.file}
                    >
                      {note.file}:{anchor.line}
                    </button>
                    {anchor.orphan && !note.resolved && (
                      <span title="The reviewed code changed; the note may point at a different line.">
                        <AlertTriangle size={9} className="text-[var(--peach)]" />
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void setResolved(note.id, !note.resolved)}
                      title={note.resolved ? "Reopen this note" : "Mark resolved"}
                      className="text-[var(--fg-faint)] hover:text-[var(--cyan-alive)]"
                    >
                      <Check size={9} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void remove(note.id)}
                      title="Delete this note"
                      className="text-[var(--fg-faint)] hover:text-red-300"
                    >
                      <Trash2 size={9} />
                    </button>
                  </div>
                  <div className="mt-0.5">
                    <NoteText text={note.text} clamp />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Diff */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-[var(--edge)] px-2">
            <span className="truncate font-mono text-[9px] text-[var(--lav-mut)]">
              {activeFile?.path ?? ""}
            </span>
            {activeFile && truncated[activeFile.path] && (
              <span className="shrink-0 text-[8px] text-[var(--peach)]">
                diff cut at 400 KB
              </span>
            )}
            <div className="ml-auto flex items-center gap-1">
              {(["new", "old"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setSide(value)}
                  className={clsx(
                    "rounded px-1.5 py-0.5 font-mono text-[8px]",
                    side === value
                      ? "bg-white/[0.08] text-[var(--peach)]"
                      : "text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
                  )}
                >
                  {value === "new" ? "after" : "before"}
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {activeFile?.binary ? (
              <p className="p-3 text-[10px] text-[var(--fg-faint)]">
                Binary file — nothing to read line by line.
              </p>
            ) : (
              <div className="min-w-max py-1 font-mono text-[9px] leading-[1.5]">
                {(activeFile?.hunks ?? []).map((hunk, hi) => (
                  <div key={`${hunk.header}-${hi}`}>
                    <div className="bg-white/[0.04] px-2 py-0.5 text-[8px] text-[var(--lav-mut)]">
                      {hunk.header}
                    </div>
                    {hunk.lines.map((line, li) => {
                      const number = side === "new" ? line.newLine : line.oldLine;
                      const isDraftLine =
                        draft?.file === activeFile?.path &&
                        number != null &&
                        number >= Math.min(draft.anchor, draft.focus) &&
                        number <= Math.max(draft.anchor, draft.focus);
                      const isComposer =
                        draft?.file === activeFile?.path && number === draft.focus;
                      const lineNotes = notes.filter((n) => {
                        const place = placements.get(n.id);
                        return (
                          !n.resolved &&
                          n.file === activeFile?.path &&
                          place?.side === side &&
                          number != null &&
                          place.line === number
                        );
                      });
                      return (
                        <div key={`${hi}-${li}`}>
                                                        <div
                              onMouseOver={() => {
                                if (dragging.current && number != null) extendDraft(number);
                              }}
                              className={clsx(
                                "group flex items-stretch",
                              line.kind === "add" && "bg-[var(--cyan-alive)]/[0.07]",
                              line.kind === "del" && "bg-red-400/[0.07]",
                              isDraftLine && "ring-1 ring-inset ring-[var(--edge-hi)]"
                            )}
                          >
                            <button
                              type="button"
                              disabled={number == null}
                              onMouseDown={(e) => {
                                if (number == null) return;
                                e.preventDefault();
                                if (e.shiftKey && draft) extendDraft(number);
                                else startDraft(activeFile!.path, number);
                                dragging.current = true;
                              }}
                              className="flex w-9 shrink-0 select-none items-center justify-end border-r border-[var(--edge)]/40 pr-1 text-[8px] text-[var(--fg-faint)] hover:text-[var(--peach)] disabled:opacity-30"
                              title={number != null ? "Add a review note on this line (drag to select a range)" : undefined}
                            >
                              <span className="group-hover:hidden">{number ?? ""}</span>
                              {number != null && (
                                <Plus size={8} className="mx-auto hidden group-hover:block" />
                              )}
                            </button>
                            <span className="w-3 shrink-0 select-none text-center text-[8px] text-[var(--fg-faint)]">
                              {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                            </span>
                            <span
                              className={clsx(
                                "whitespace-pre pr-3",
                                line.kind === "context" ? "text-[var(--fg-muted)]" : "text-[var(--fg)]"
                              )}
                            >
                              {line.text || " "}
                            </span>
                          </div>

                          {lineNotes.map((note) => (
                            <div
                              key={note.id}
                              className="mx-9 my-0.5 flex items-start gap-1 rounded border border-[var(--edge)] bg-[var(--bg-0)] px-1.5 py-1"
                            >
                              <CornerDownRight size={9} className="mt-0.5 shrink-0 text-[var(--peach)]" />
                              <div className="min-w-0 flex-1">
                                <NoteText text={note.text} />
                              </div>
                              <button
                                type="button"
                                onClick={() => void setResolved(note.id, true)}
                                className="shrink-0 text-[var(--fg-faint)] hover:text-[var(--cyan-alive)]"
                                title="Resolve"
                              >
                                <Check size={9} />
                              </button>
                            </div>
                          ))}

                          {isComposer && (
                            <div className="mx-9 my-1 flex items-start gap-1">
                              <textarea
                                ref={draftRef}
                                value={draftText}
                                onChange={(e) => setDraftText(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void saveDraft();
                                  if (e.key === "Escape") setDraft(null);
                                }}
                                rows={2}
                                placeholder="What should change here? (Ctrl+Enter to save)"
                                className="min-w-0 flex-1 resize-none rounded bg-black/30 px-1.5 py-1 font-sans text-[10px] outline-none ring-1 ring-[var(--edge)] focus:ring-[var(--edge-hi)]"
                              />
                              <button
                                type="button"
                                onClick={() => void saveDraft()}
                                disabled={!draftText.trim()}
                                className="rounded bg-[var(--peach)]/15 px-2 py-1 text-[9px] text-[var(--peach)] ring-1 ring-[var(--edge-hi)] disabled:opacity-40"
                              >
                                Note
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
                {activeFile && activeFile.hunks.length === 0 && !activeFile.binary && (
                  <p className="p-3 text-[10px] text-[var(--fg-faint)]">No hunks in this file.</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {showBatch && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/55 p-4">
          <div className="flex max-h-full w-full max-w-[520px] flex-col rounded-lg border border-[var(--edge)] bg-[var(--bg-0)] p-3">
            <p className="text-[11px] text-[var(--fg)]">
              Send {unresolved.length} note{unresolved.length === 1 ? "" : "s"} to an agent
            </p>
            <p className="mt-1 text-[9px] text-[var(--fg-faint)]">
              The text is typed into the chosen area without pressing Enter — you review it, then
              send it yourself.
            </p>
            <pre className="mt-2 min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded bg-black/30 p-2 font-mono text-[9px] text-[var(--fg-muted)]">
              {batchText}
            </pre>
            <div className="mt-2 flex items-center gap-1.5">
              <select
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className="rounded bg-black/30 px-1.5 py-1 font-mono text-[9px] text-[var(--lav-mut)] outline-none ring-1 ring-[var(--edge)]"
              >
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowBatch(false)}
                  className="rounded px-2 py-1 text-[10px] text-[var(--fg-muted)] hover:text-[var(--fg)]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void send()}
                  disabled={sending || !target}
                  className="flex items-center gap-1 rounded bg-[var(--peach)]/15 px-2.5 py-1 text-[10px] font-semibold text-[var(--peach)] ring-1 ring-[var(--edge-hi)] disabled:opacity-40"
                >
                  {sending ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
                  Type it in
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
