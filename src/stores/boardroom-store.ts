import { create } from "zustand";
import { listSlides, sendAnswer, undoAnswer, waitingSlides, type Slide, type Verdict } from "@/lib/boardroom";
import { flashTaskbar } from "@/lib/window-chrome";
import { isWindowInFront } from "@/lib/window-focus";
import { bringForward, pendingAlerts, useRadarStore } from "@/stores/radar-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import type { RadarState } from "@/lib/agent-radar";

const POLL_MS = 1500;

/** A terminal that wants the director but prepared nothing to show. */
export interface Unprepared {
  id: string;
  panelId: string;
  name: string;
  state: RadarState;
}

interface BoardroomStore {
  slides: Slide[];
  /** Running order of this sitting; slide ids and unprepared ids. */
  order: string[];
  unprepared: Unprepared[];
  /** On stage now. Null is the closing recap. */
  current: string | null;
  /** Put aside in this sitting. */
  later: string[];
  lastAnswered: string | null;
  refresh: () => Promise<void>;
  open: () => void;
  close: () => void;
  go: (id: string | null) => void;
  /** Next one still waiting after `id`, or the recap. */
  goNext: (id: string) => void;
  putAside: (id: string) => void;
  answer: (id: string, verdict: Verdict, text: string) => Promise<void>;
  /** Returns false when the agent already has the answer. */
  undo: () => Promise<boolean>;
  openTerminal: (panelId: string) => void;
}

/** Alerts from terminals whose agent has no slide waiting: the slide speaks for the rest. */
export function unpreparedAlerts(
  slides: Slide[],
  entries: ReturnType<typeof useRadarStore.getState>["entries"]
) {
  const spoken = new Set(waitingSlides(slides).map((s) => s.panel));
  return pendingAlerts(entries).filter((a) => !spoken.has(a.panelId));
}

let lastRaw = "";

export const useBoardroomStore = create<BoardroomStore>((set, get) => ({
  slides: [],
  order: [],
  unprepared: [],
  current: null,
  later: [],
  lastAnswered: null,

  refresh: async () => {
    const slides = await listSlides();
    const raw = JSON.stringify(slides);
    if (raw === lastRaw) return;
    lastRaw = raw;
    const known = new Set(get().slides.map((s) => s.id));
    const fresh = waitingSlides(slides).filter((s) => !known.has(s.id));
    set((s) => ({
      slides,
      // Someone who finishes during a sitting joins the end of the queue.
      order: useWorkspaceStore.getState().boardroomOpen ? [...s.order, ...fresh.map((f) => f.id)] : s.order,
    }));
    if (fresh.length > 0 && !isWindowInFront()) void flashTaskbar(true);
    const { current, order } = get();
    // The slide on stage was taken back by its agent.
    if (current && !current.startsWith("panel:") && !slides.some((s) => s.id === current)) {
      const at = order.indexOf(current);
      set({ order: order.filter((x) => x !== current) });
      get().goNext(order[at - 1] ?? "");
    }
  },

  open: () => {
    const { slides } = get();
    const panels = useWorkspaceStore.getState().panels;
    const unprepared = unpreparedAlerts(slides, useRadarStore.getState().entries).flatMap((a): Unprepared[] => {
      const p = panels.find((x) => x.id === a.panelId);
      return p ? [{ id: `panel:${p.id}`, panelId: p.id, name: p.title, state: a.entry.state }] : [];
    });
    const waiting = waitingSlides(slides);
    const order = [
      ...waiting.filter((s) => s.kind === "decision").map((s) => s.id),
      ...unprepared.filter((u) => u.state !== "done").map((u) => u.id),
      ...waiting.filter((s) => s.kind === "done").map((s) => s.id),
      ...unprepared.filter((u) => u.state === "done").map((u) => u.id),
    ];
    set({ order, unprepared, later: [], lastAnswered: null, current: order[0] ?? null });
    useWorkspaceStore.setState({ boardroomOpen: true, commandPaletteOpen: false, glanceMode: false });
  },

  close: () => useWorkspaceStore.setState({ boardroomOpen: false }),

  go: (id) => set({ current: id }),

  goNext: (id) =>
    set((s) => {
      const open = (x: string) =>
        !s.later.includes(x) && (x.startsWith("panel:") || s.slides.some((y) => y.id === x && !y.answer));
      return { current: s.order.slice(s.order.indexOf(id) + 1).find(open) ?? null };
    }),

  putAside: (id) => set((s) => ({ later: [...s.later.filter((x) => x !== id), id] })),

  answer: async (id, verdict, text) => {
    await sendAnswer(id, verdict, text);
    const panel = get().slides.find((s) => s.id === id)?.panel;
    // Judged on stage: its terminal has nothing left to flag.
    if (panel) useRadarStore.getState().acknowledge(panel);
    set((s) => ({ lastAnswered: id, later: s.later.filter((x) => x !== id) }));
    // The answer is safe; a failed re-read is repeated by the poll.
    await get().refresh().catch(() => {});
  },

  undo: async () => {
    const id = get().lastAnswered;
    if (!id) return false;
    const undone = await undoAnswer(id);
    set({ lastAnswered: null });
    await get().refresh();
    if (undone) set({ current: id });
    return undone;
  },

  openTerminal: (panelId) => {
    get().close();
    bringForward(panelId);
  },
}));

/** Keep reading the slide folder for as long as the app runs. */
export function watchBoardroom(): () => void {
  let stopped = false;
  let timer = 0;
  let warned = false;
  const tick = async () => {
    try {
      await useBoardroomStore.getState().refresh();
      warned = false;
    } catch (err) {
      if (!warned) console.warn("[flow] boardroom read failed", err);
      warned = true;
    }
    if (!stopped) timer = window.setTimeout(tick, POLL_MS);
  };
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

if (typeof window !== "undefined") {
  (window as unknown as { __HANATRA_FLOW_BOARDROOM__: typeof useBoardroomStore }).__HANATRA_FLOW_BOARDROOM__ =
    useBoardroomStore;
}
