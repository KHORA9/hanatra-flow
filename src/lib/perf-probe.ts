/**
 * Frame-timing probe.
 *
 * Perf work on Flow was previously judged by feel, which is how we ended up with
 * five rounds of "ticks" and no way to tell which ones mattered. This collects
 * hard numbers instead: per-frame deltas, long tasks, and hot-path event rates.
 *
 * Inert until `start()` is called, so it costs one null check per counter hit in
 * normal use. Driven from `scripts/perf-harness.mjs` via `window.__HANATRA_PERF__`.
 */
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useChatStore } from "@/stores/chat-store";

/** Common display refresh rates, used to infer the frame budget. */
const KNOWN_REFRESH_RATES = [60, 75, 90, 100, 120, 144, 165, 240];

/** Frames slower than budget x this are counted as jank. */
const JANK_MULTIPLIER = 1.5;

/** Upper bound on retained samples (~16 min at 60Hz) to keep memory flat. */
const MAX_SAMPLES = 60_000;

const HISTOGRAM_EDGES_MS = [8, 17, 25, 34, 50, 100];

export interface PerfReport {
  label: string;
  startedAt: string;
  durationMs: number;
  frames: number;
  estimatedHz: number;
  budgetMs: number;
  fps: number;
  frameMs: { p50: number; p95: number; p99: number; max: number };
  jank: { count: number; pct: number; worstMs: number };
  longTasks: { count: number; totalMs: number; maxMs: number };
  /** Hot-path event counts, e.g. ipc.webviewSetBounds, pty.frame, store.commit. */
  counters: Record<string, number>;
  /** Rates per second over the sample window, derived from `counters`. */
  rates: Record<string, number>;
  histogramMs: Record<string, number>;
  /**
   * Long Animation Frames. Unlike frame deltas these include style, layout and
   * paint work plus presentation delay, so they catch cost that a steady rAF
   * cadence hides.
   */
  longAnimationFrames: {
    count: number;
    maxMs: number;
    maxBlockingMs: number;
    totalStyleLayoutMs: number;
  };
  /**
   * Input responsiveness. A stable 60fps can still feel laggy if pointer and key
   * events wait, so latency is tracked separately from frame rate.
   */
  input: { count: number; p95Ms: number; maxMs: number; slowestType: string };
  /**
   * Time-to-visible samples keyed by interaction name (palette.open, embed.create, …).
   * Phase 1 gate: frame time already passes; TTV is the metric that must improve.
   */
  ttv: Record<string, { count: number; p50: number; p95: number; max: number }>;
}

interface LoafSample {
  duration: number;
  blocking: number;
  styleAndLayout: number;
}

interface InputSample {
  duration: number;
  type: string;
}

interface Session {
  label: string;
  startedAt: string;
  t0: number;
  last: number;
  deltas: number[];
  rafId: number;
  counters: Map<string, number>;
  ttv: Map<string, number[]>;
  longTasks: number[];
  loaf: LoafSample[];
  input: InputSample[];
  observers: PerformanceObserver[];
  unsubscribers: Array<() => void>;
}

let session: Session | null = null;
let lastReport: PerfReport | null = null;

/**
 * Record a hot-path event. Safe (and near-free) to call when no session is running.
 * Call this at sites we suspect of driving frame cost — IPC pushes, PTY writes,
 * store commits — so a regression shows up as a rate, not a hunch.
 */
export function perfCount(key: string, n = 1): void {
  if (!session) return;
  session.counters.set(key, (session.counters.get(key) ?? 0) + n);
}

/**
 * Record a time-to-visible sample (ms). Inert when no session is running.
 */
export function perfTtv(name: string, ms: number): void {
  if (!session || !Number.isFinite(ms) || ms < 0) return;
  const list = session.ttv.get(name) ?? [];
  if (list.length < 256) list.push(ms);
  session.ttv.set(name, list);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function inferRefreshRate(sorted: number[]): number {
  if (sorted.length < 10) return 60;
  // The fastest frames reflect the display's real cadence; slow ones are our fault.
  const fast = percentile(sorted, 5);
  if (fast <= 0) return 60;
  const measured = 1000 / fast;
  return KNOWN_REFRESH_RATES.reduce((best, hz) =>
    Math.abs(hz - measured) < Math.abs(best - measured) ? hz : best
  );
}

/**
 * Attach a PerformanceObserver, tolerating browsers that lack the entry type.
 * Each signal is optional diagnostics — a missing one must never break a run.
 */
function observe(
  s: Session,
  // `durationThreshold` is part of the Event Timing spec but missing from the
  // bundled DOM types, so widen rather than drop the option.
  options: PerformanceObserverInit & { durationThreshold?: number },
  onEntry: (entry: PerformanceEntry) => void
): void {
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) onEntry(entry);
    });
    observer.observe(options);
    s.observers.push(observer);
  } catch {
    /* entry type unsupported here */
  }
}

function buildHistogram(deltas: number[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const edge of HISTOGRAM_EDGES_MS) out[`<=${edge}`] = 0;
  out[`>${HISTOGRAM_EDGES_MS[HISTOGRAM_EDGES_MS.length - 1]}`] = 0;
  for (const d of deltas) {
    const edge = HISTOGRAM_EDGES_MS.find((e) => d <= e);
    if (edge === undefined) {
      out[`>${HISTOGRAM_EDGES_MS[HISTOGRAM_EDGES_MS.length - 1]}`] += 1;
    } else {
      out[`<=${edge}`] += 1;
    }
  }
  return out;
}

/**
 * Subscribe to store commits so we can see how many React-visible state changes a
 * scenario provokes. Stores must never import from this module in return, or the
 * cycle will bite — use `registerCommitSource` from the store side instead.
 */
function attachStoreCounters(s: Session): void {
  try {
    s.unsubscribers.push(
      useWorkspaceStore.subscribe(() => perfCount("store.workspaceCommit")),
      useChatStore.subscribe(() => perfCount("store.chatCommit"))
    );
  } catch {
    /* counters are diagnostics, never a hard dependency */
  }
}

export function startPerfSession(label = "unnamed"): boolean {
  if (session) return false;

  const s: Session = {
    label,
    startedAt: new Date().toISOString(),
    t0: performance.now(),
    last: performance.now(),
    deltas: [],
    rafId: 0,
    counters: new Map(),
    ttv: new Map(),
    longTasks: [],
    loaf: [],
    input: [],
    observers: [],
    unsubscribers: [],
  };
  session = s;

  const tick = (now: number) => {
    if (session !== s) return;
    const delta = now - s.last;
    s.last = now;
    if (s.deltas.length < MAX_SAMPLES) s.deltas.push(delta);
    s.rafId = requestAnimationFrame(tick);
  };
  s.rafId = requestAnimationFrame(tick);

  observe(s, { entryTypes: ["longtask"] }, (entry) => {
    s.longTasks.push(entry.duration);
  });

  observe(s, { type: "long-animation-frame", buffered: false }, (entry) => {
    const loaf = entry as PerformanceEntry & {
      blockingDuration?: number;
      styleAndLayoutStart?: number;
    };
    const styleAndLayout =
      typeof loaf.styleAndLayoutStart === "number" && loaf.styleAndLayoutStart > 0
        ? Math.max(0, loaf.startTime + loaf.duration - loaf.styleAndLayoutStart)
        : 0;
    s.loaf.push({
      duration: loaf.duration,
      blocking: loaf.blockingDuration ?? 0,
      styleAndLayout,
    });
  });

  // durationThreshold of 16ms: anything slower than a frame is worth knowing about.
  observe(s, { type: "event", durationThreshold: 16, buffered: false }, (entry) => {
    s.input.push({ duration: entry.duration, type: entry.name });
  });

  attachStoreCounters(s);
  return true;
}

export function stopPerfSession(): PerfReport | null {
  const s = session;
  if (!s) return null;
  session = null;

  cancelAnimationFrame(s.rafId);
  for (const observer of s.observers) observer.disconnect();
  for (const off of s.unsubscribers) {
    try {
      off();
    } catch {
      /* ignore */
    }
  }

  const durationMs = performance.now() - s.t0;
  // Drop the first delta: it spans session start, not a steady-state frame.
  const deltas = s.deltas.slice(1);
  const sorted = [...deltas].sort((a, b) => a - b);
  const estimatedHz = inferRefreshRate(sorted);
  const budgetMs = 1000 / estimatedHz;
  const jankThreshold = budgetMs * JANK_MULTIPLIER;
  const jankFrames = deltas.filter((d) => d > jankThreshold);
  const seconds = durationMs / 1000;

  const counters: Record<string, number> = {};
  const rates: Record<string, number> = {};
  for (const [key, value] of s.counters) {
    counters[key] = value;
    rates[key] = seconds > 0 ? Math.round((value / seconds) * 10) / 10 : 0;
  }

  const round = (n: number) => Math.round(n * 100) / 100;

  const ttv: PerfReport["ttv"] = {};
  for (const [name, samples] of s.ttv) {
    const sorted = [...samples].sort((a, b) => a - b);
    ttv[name] = {
      count: sorted.length,
      p50: round(percentile(sorted, 50)),
      p95: round(percentile(sorted, 95)),
      max: round(sorted[sorted.length - 1] ?? 0),
    };
  }

  lastReport = {
    label: s.label,
    startedAt: s.startedAt,
    durationMs: round(durationMs),
    frames: deltas.length,
    estimatedHz,
    budgetMs: round(budgetMs),
    fps: seconds > 0 ? round(deltas.length / seconds) : 0,
    frameMs: {
      p50: round(percentile(sorted, 50)),
      p95: round(percentile(sorted, 95)),
      p99: round(percentile(sorted, 99)),
      max: round(sorted[sorted.length - 1] ?? 0),
    },
    jank: {
      count: jankFrames.length,
      pct: deltas.length ? round((jankFrames.length / deltas.length) * 100) : 0,
      worstMs: round(jankFrames.reduce((m, d) => Math.max(m, d), 0)),
    },
    longTasks: {
      count: s.longTasks.length,
      totalMs: round(s.longTasks.reduce((a, b) => a + b, 0)),
      maxMs: round(s.longTasks.reduce((m, d) => Math.max(m, d), 0)),
    },
    counters,
    rates,
    histogramMs: buildHistogram(deltas),
    longAnimationFrames: {
      count: s.loaf.length,
      maxMs: round(s.loaf.reduce((m, l) => Math.max(m, l.duration), 0)),
      maxBlockingMs: round(s.loaf.reduce((m, l) => Math.max(m, l.blocking), 0)),
      totalStyleLayoutMs: round(s.loaf.reduce((a, l) => a + l.styleAndLayout, 0)),
    },
    input: {
      count: s.input.length,
      p95Ms: round(percentile([...s.input.map((i) => i.duration)].sort((a, b) => a - b), 95)),
      maxMs: round(s.input.reduce((m, i) => Math.max(m, i.duration), 0)),
      slowestType:
        s.input.slice().sort((a, b) => b.duration - a.duration)[0]?.type ?? "",
    },
    ttv,
  };
  return lastReport;
}

export interface PerfProbeApi {
  start: (label?: string) => boolean;
  stop: () => PerfReport | null;
  isActive: () => boolean;
  last: () => PerfReport | null;
  count: (key: string, n?: number) => void;
  ttv: (name: string, ms: number) => void;
  /** Live TTV sample lists while a session is active (harness polling). */
  ttvSamples: () => Record<string, number[]>;
}

export function installPerfProbe(): void {
  const api: PerfProbeApi = {
    start: startPerfSession,
    stop: stopPerfSession,
    isActive: () => session !== null,
    last: () => lastReport,
    count: perfCount,
    ttv: perfTtv,
    ttvSamples: () => {
      if (!session) return {};
      const out: Record<string, number[]> = {};
      for (const [k, v] of session.ttv) out[k] = [...v];
      return out;
    },
  };
  (window as unknown as { __HANATRA_PERF__?: PerfProbeApi }).__HANATRA_PERF__ = api;
}
