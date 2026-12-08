import { create } from "zustand";
import type { ReviewNote } from "@/lib/review-notes";
import { reviewApi } from "@/lib/review-notes";
import { writeToTerminal } from "@/lib/terminal-input";

/**
 * Notes are grouped by task: S1 allows several Task Space panels at once, so a
 * single flat list would let two open Review rooms overwrite each other.
 */
interface ReviewState {
  notesByTask: Record<string, ReviewNote[]>;
  loading: boolean;
  sending: boolean;
  error: string | null;

  load: (taskId: string) => Promise<void>;
  add: (input: {
    taskId: string;
    file: string;
    side: "new" | "old";
    line: number;
    endLine: number | null;
    text: string;
    anchor: string;
  }) => Promise<ReviewNote | null>;
  setResolved: (id: string, resolved: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Type the batch into a live terminal area — never submit it. */
  send: (target: string, text: string) => Promise<boolean>;
  clearError: () => void;
}

export const useReviewStore = create<ReviewState>((set, get) => ({
  notesByTask: {},
  loading: false,
  sending: false,
  error: null,

  load: async (taskId) => {
    set({ loading: true, error: null });
    try {
      const notes = await reviewApi.list(taskId);
      set((s) => ({ notesByTask: { ...s.notesByTask, [taskId]: notes } }));
    } catch (e) {
      set({ error: String(e) });
    } finally {
      set({ loading: false });
    }
  },

  add: async (input) => {
    const text = input.text.trim();
    if (!text) {
      set({ error: "Write the note first." });
      return null;
    }
    try {
      const note = await reviewApi.add({ ...input, text });
      set((s) => ({
        notesByTask: {
          ...s.notesByTask,
          [input.taskId]: [...(s.notesByTask[input.taskId] ?? []), note],
        },
      }));
      return note;
    } catch (e) {
      set({ error: String(e) });
      return null;
    }
  },

  setResolved: async (id, resolved) => {
    const previous = get().notesByTask;
    set({
      notesByTask: mapNote(previous, id, (n) => ({ ...n, resolved: resolved ? 1 : 0 })),
    });
    try {
      await reviewApi.resolve(id, resolved);
    } catch (e) {
      set({ error: String(e), notesByTask: previous });
    }
  },

  remove: async (id) => {
    const previous = get().notesByTask;
    set({ notesByTask: dropNote(previous, id) });
    try {
      await reviewApi.remove(id);
    } catch (e) {
      set({ error: String(e), notesByTask: previous });
    }
  },

  send: async (target, text) => {
    set({ sending: true, error: null });
    try {
      const ok = writeToTerminal(target, text);
      if (!ok) {
        set({
          error:
            "That area is not running yet — wait for its terminal to start, then send again.",
        });
      }
      return ok;
    } finally {
      set({ sending: false });
    }
  },

  clearError: () => set({ error: null }),
}));

function mapNote(
  notesByTask: Record<string, ReviewNote[]>,
  id: string,
  change: (note: ReviewNote) => ReviewNote
): Record<string, ReviewNote[]> {
  const next: Record<string, ReviewNote[]> = {};
  for (const [taskId, notes] of Object.entries(notesByTask)) {
    next[taskId] = notes.map((n) => (n.id === id ? change(n) : n));
  }
  return next;
}

function dropNote(
  notesByTask: Record<string, ReviewNote[]>,
  id: string
): Record<string, ReviewNote[]> {
  const next: Record<string, ReviewNote[]> = {};
  for (const [taskId, notes] of Object.entries(notesByTask)) {
    next[taskId] = notes.filter((n) => n.id !== id);
  }
  return next;
}
