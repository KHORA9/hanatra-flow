import { AnimatePresence, motion } from "framer-motion";
import { Plus, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useBoardroomStore } from "@/stores/boardroom-store";
import { useTaskStore } from "@/stores/task-store";
import { getMotionPresets, prefersReducedMotion } from "@/lib/motion";
import { projectKey, sinceLastHere, type ProjectNews } from "@/lib/boardroom";
import { agentNames, agoLong, agoShort, compact, hoursText, projectNext, shortName, useVitals, workPerMinute, type Pulse, type Vitals, type Week } from "@/lib/vitals";
import { openJobs, startTime, tonight } from "@/lib/night";

const NAV = [
  { key: "focus", label: "FOCUS", title: "Focus mode (Ctrl+Shift+F)" },
  { key: "glance", label: "GLANCE", title: "Glance mode (Ctrl+G)" },
  { key: "deep", label: "DEEP WORK", title: "Theater dim (Ctrl+Shift+T)" },
] as const;

type NavKey = (typeof NAV)[number]["key"];

/** Hovering this long opens the full bar, so passing the mouse over it doesn't. */
const OPEN_DELAY_MS = 220;

function useNow(everyMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

interface Row {
  news: ProjectNews;
  pulse?: Pulse;
  next: string;
}

function useRows(v: Vitals | null): Row[] {
  const slides = useBoardroomStore((s) => s.slides);
  const projects = useBoardroomStore((s) => s.projects);
  const since = useBoardroomStore((s) => s.since);
  return sinceLastHere(slides, projects, since).map((news) => ({
    news,
    pulse: v?.projects.find((p) => projectKey(p.name) === projectKey(news.project.name)),
    next: projectNext(news, slides),
  }));
}

/**
 * SOVEREIGN spine: the permanent left bar. Slim, it shows the time, the three
 * current projects and the computer's load; hovered, it opens to the full
 * picture, with the view modes and the Director switch.
 * Sits at z-[5], beneath the panel canvas; the opened bar floats above it.
 */
export function SpineShell() {
  const chrome = getMotionPresets(prefersReducedMotion()).chrome;
  const setLeftRail = useWorkspaceStore((s) => s.setLeftRail);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const vitals = useVitals();
  const rows = useRows(vitals);
  const now = useNow(5000);
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const initTasks = useTaskStore((s) => s.init);
  // Task workspaces are cut from the project folder; resolve that once at boot.
  useEffect(() => {
    void initTasks();
  }, [initTasks]);
  // The spine is always on screen, so it is what keeps the task list fresh:
  // a task made on the tablet appears within seconds, with or without a
  // Task Space window open.
  const syncTasks = useTaskStore((s) => s.syncList);
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void syncTasks();
    };
    const timer = window.setInterval(tick, 8000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [syncTasks]);
  useEffect(() => {
    if (open) void syncTasks();
  }, [open, syncTasks]);
  // The tools drawer has the left edge while it is out.
  const toolsOut = () => useWorkspaceStore.getState().leftRailOpen;

  const hoverIn = () => {
    window.clearTimeout(timer.current);
    if (toolsOut()) return;
    timer.current = window.setTimeout(() => !toolsOut() && setOpen(true), OPEN_DELAY_MS);
  };
  const hoverOut = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    document.addEventListener("mouseleave", close);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mouseleave", close);
    };
  }, [open]);

  return (
    <>
      <motion.aside
        initial={chrome.initial}
        animate={chrome.animate}
        exit={chrome.exit}
        transition={chrome.transition}
        aria-label="Flow spine"
        className="spine-shell absolute inset-y-0 left-0 z-[5] flex flex-col items-center border-r border-[var(--edge)] pb-5 pt-12"
        style={{ width: "var(--spine-w, 86px)" }}
        onMouseEnter={hoverIn}
        onMouseLeave={hoverOut}
      >
        <div className="spine-thread" aria-hidden />
        <div className="spine-aperture" title="HANATRA Flow" />

        <SlimClock now={now} />

        <button
          type="button"
          onClick={() => openPanel("task", { title: "Task Space" })}
          title="New task — create a task workspace"
          className="relative z-10 mt-5 flex w-[calc(100%_-_20px)] flex-col items-center gap-1 rounded-lg border border-[var(--peach)]/35 bg-[var(--peach)]/[0.07] px-1 py-2 text-[var(--peach)] transition-colors hover:border-[var(--peach)]/60 hover:bg-[var(--peach)]/[0.12]"
        >
          <Plus size={15} strokeWidth={1.8} />
          <span className="font-mono text-[9px] tracking-[0.08em]">NEW TASK</span>
        </button>

        <div className="mt-5 flex flex-col items-center gap-2.5">
          {rows.map((r) => (
            <SlimProject key={r.news.project.name} row={r} now={now} />
          ))}
        </div>

        <div className="mt-auto flex flex-col items-center gap-2">
          <SlimGauge label="CPU" value={vitals?.cpu} />
          <SlimGauge label="GPU" value={vitals?.gpu} />
          <div className="spine-node spine-gauge" title="AI work today (Claude Code)">
            <span className="spine-gauge-label">AI</span>
            <span className="spine-gauge-value">{vitals?.aiTokens != null ? compact(vitals.aiTokens) : "…"}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setLeftRail(true)}
          title="Tools & sessions"
          className="mt-4 rounded-full border border-[var(--edge)] bg-[var(--bg-0)] p-2 text-[var(--lav-faint)] transition-colors hover:border-[var(--edge-hi)] hover:text-[var(--peach)]"
        >
          <Wrench size={13} strokeWidth={1.5} />
        </button>

        <div className="core-node mt-4" aria-hidden>
          <div className="nring" />
          <div className="nheart" />
        </div>
      </motion.aside>

      <AnimatePresence>
        {open && (
          <FullBar
            rows={rows}
            vitals={vitals}
            onLeave={() => setOpen(false)}
            onTools={() => {
              setOpen(false);
              setLeftRail(true);
            }}
          />
        )}
      </AnimatePresence>
    </>
  );
}

function SlimClock({ now }: { now: number }) {
  const d = new Date(now);
  return (
    <div className="spine-node mt-5 flex flex-col items-center" aria-label="Time">
      <span className="spine-time">{d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      <span className="spine-date">
        {d.toLocaleDateString([], { weekday: "short" })} {d.getDate()}
      </span>
    </div>
  );
}

function SlimProject({ row, now }: { row: Row; now: number }) {
  const { news, pulse } = row;
  const busy = (pulse?.agents.length ?? 0) > 0;
  return (
    <div
      className="spine-node spine-proj"
      title={`${news.project.name}: changed ${agoLong(pulse?.lastChange ?? null, now)}`}
    >
      {news.waiting > 0 && <span className="spine-badge">{news.waiting}</span>}
      <span className="spine-proj-name">{shortName(news.project.name)}</span>
      <span className="spine-proj-meta">
        <i className={busy ? "live" : ""} />
        {agoShort(pulse?.lastChange ?? null, now)}
      </span>
    </div>
  );
}

function TaskSpaces() {
  const tasks = useTaskStore((s) => s.tasks);
  const statuses = useTaskStore((s) => s.statuses);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const newTask = () => openPanel("task", { title: "Task Space" });
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className="spine-h">Task spaces</h3>
        <button
          type="button"
          onClick={newTask}
          title="New task workspace"
          className="rounded p-1 text-[var(--lav-mut)] hover:text-[var(--peach)]"
        >
          <Plus size={12} />
        </button>
      </div>
      {tasks.length === 0 && (
        <button type="button" onClick={newTask} title="New task workspace" className="spine-card">
          <span className="spine-card-name">No tasks yet</span>
          <span className="spine-card-line"><i />Click to make the first one</span>
        </button>
      )}
      {tasks.slice(0, 5).map((task) => {
        const status = statuses[task.id];
        return (
          <button
            key={task.id}
            type="button"
            className="spine-card"
            onClick={() => openPanel("task", { taskId: task.id, title: task.name })}
            title={task.path}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="spine-card-name">{task.name}</span>
              {status?.dirty ? (
                <span className="spine-pill">{status.changed.length} changed</span>
              ) : null}
            </div>
            <div className="spine-card-line">
              <i className={status?.dirty ? "live" : ""} />
              <span className="truncate font-mono">{task.branch}</span>
            </div>
          </button>
        );
      })}
    </section>
  );
}

function SlimGauge({ label, value }: { label: string; value: number | null | undefined }) {
  const pct = value == null ? null : Math.round(value);
  return (
    <div className="spine-node spine-gauge">
      <span className="spine-gauge-label">{label}</span>
      <span className="spine-gauge-value">{pct == null ? "–" : `${pct}%`}</span>
      <span className="spine-bar">
        <span style={{ width: `${pct ?? 0}%` }} className={pct != null && pct >= 85 ? "hot" : ""} />
      </span>
    </div>
  );
}

function FullBar({
  rows,
  vitals,
  onLeave,
  onTools,
}: {
  rows: Row[];
  vitals: Vitals | null;
  onLeave: () => void;
  onTools: () => void;
}) {
  const now = useNow(1000);
  const focusMode = useWorkspaceStore((s) => s.focusMode);
  const glanceMode = useWorkspaceStore((s) => s.glanceMode);
  const theaterMode = useWorkspaceStore((s) => s.theaterMode);
  const presenceState = useWorkspaceStore((s) => s.presenceState);
  const setPresenceState = useWorkspaceStore((s) => s.setPresenceState);
  const panels = useWorkspaceStore((s) => s.panels);
  const titles = Object.fromEntries(panels.map((p) => [p.id, p.title]));
  const d = new Date(now);
  const reduced = prefersReducedMotion();

  const activeKey: NavKey | null = focusMode ? "focus" : glanceMode ? "glance" : theaterMode ? "deep" : null;
  const onNav = (key: NavKey) => {
    const s = useWorkspaceStore.getState();
    if (key === "focus") s.toggleFocusMode();
    else if (key === "glance") s.toggleGlance();
    else s.toggleTheaterMode();
  };

  return (
    <motion.aside
      initial={reduced ? { opacity: 0 } : { opacity: 0, x: -24 }}
      animate={{ opacity: 1, x: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, x: -24 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      className="spine-full absolute inset-y-0 left-0 z-50 flex w-[320px] flex-col gap-4 overflow-y-auto px-5 pb-4 pt-10"
      onMouseLeave={onLeave}
      aria-label="Flow at a glance"
    >
      <section>
        <div className="spine-full-time">
          {d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          <small>{String(d.getSeconds()).padStart(2, "0")}</small>
        </div>
        <div className="spine-full-date">{d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}</div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="spine-h">Projects</h3>
        {rows.length === 0 && <p className="spine-muted">No current projects set.</p>}
        {rows.map(({ news, pulse, next }) => {
          const agents = agentNames(pulse?.agents ?? [], titles);
          return (
            <button
              key={news.project.name}
              type="button"
              className="spine-card"
              onClick={() => useBoardroomStore.getState().open()}
              title="Open the Boardroom"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="spine-card-name">{news.project.name}</span>
                {news.waiting > 0 && <span className="spine-pill">{news.waiting} waiting</span>}
              </div>
              <div className="spine-card-line" title={agents.join(", ")}>
                <i className={agents.length ? "live" : ""} />
                <span className="truncate">
                  {agents.length === 0
                    ? "No agents"
                    : `${agents.length === 1 ? "1 agent" : `${agents.length} agents`}: ${agents.join(", ")}`}
                  <span className="spine-muted"> · changed {agoLong(pulse?.lastChange ?? null, now)}</span>
                </span>
              </div>
              {next && <div className="spine-card-next">Next: {next}</div>}
            </button>
          );
        })}
      </section>

      <TaskSpaces />

      <TonightCard />

      <section className="grid grid-cols-2 gap-x-4 gap-y-2.5">
        <h3 className="spine-h col-span-2">Computer</h3>
        <Meter label="Processor" value={vitals?.cpu ?? null} text={vitals?.cpu != null ? `${Math.round(vitals.cpu)}%` : "–"} />
        <Meter
          label="Memory"
          value={vitals && vitals.memTotalGb ? (100 * vitals.memUsedGb) / vitals.memTotalGb : null}
          text={vitals ? `${vitals.memUsedGb.toFixed(0)}/${Math.round(vitals.memTotalGb)} GB` : "–"}
        />
        <Meter
          label="Graphics"
          value={vitals?.gpu ?? null}
          text={vitals?.gpu != null ? `${Math.round(vitals.gpu)}%` : "–"}
        />
        <div
          title={
            vitals?.aiReplies != null
              ? `${vitals.aiReplies.toLocaleString()} Claude Code replies since midnight. Tokens are how AI work is measured.`
              : "Claude Code, since midnight"
          }
        >
          <div className="spine-meter-head">
            <span>AI today</span>
            <b>{vitals?.aiTokens != null ? compact(vitals.aiTokens) : "…"}</b>
          </div>
          <div className="spine-muted text-[11px]">
            {vitals?.aiReplies != null ? `${vitals.aiReplies.toLocaleString()} replies` : "reading…"}
          </div>
        </div>
      </section>

      <WeekMeasure week={vitals?.week ?? null} />

      <section className="mt-auto flex flex-col gap-2 border-t border-[var(--edge)] pt-3">
        <div className="flex flex-wrap gap-1">
          {NAV.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onNav(item.key)}
              className={`spine-chip ${activeKey === item.key ? "on" : ""}`}
              title={item.title}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Director">
          {(["idle", "working"] as const).map((state) => (
            <button
              key={state}
              type="button"
              onClick={() => setPresenceState(state)}
              className={`spine-chip ${presenceState === state ? "on" : ""}`}
              title={state === "idle" ? "Idle: cinema on" : "Working: calm room"}
            >
              {state === "idle" ? "IDLE" : "WORKING"}
            </button>
          ))}
          <button type="button" onClick={onTools} className="spine-chip ml-auto inline-flex items-center gap-1.5" title="Tools & sessions">
            <Wrench size={11} strokeWidth={1.5} />
            TOOLS
          </button>
        </div>
      </section>
    </motion.aside>
  );
}

function Meter({ label, value, text }: { label: string; value: number | null; text: string }) {
  const pct = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div>
      <div className="spine-meter-head">
        <span>{label}</span>
        <b>{text}</b>
      </div>
      <span className="spine-bar wide">
        <span style={{ width: `${pct}%` }} className={pct >= 85 ? "hot" : ""} />
      </span>
    </div>
  );
}

/** Step 1 of the night shift: agent work per minute of hands-on time, this week. */
function WeekMeasure({ week }: { week: Week | null }) {
  const ratio = workPerMinute(week);
  return (
    <section
      className="flex flex-col gap-1"
      title="Agent hours: Claude Code agents actually working, all accounts, last 7 days (other agents not counted yet). Hands-on time: minutes with a key press or mouse move, in any program, so games and videos count and reading without touching nothing does. The night shift should make the top number grow."
      data-testid="week-measure"
    >
      <h3 className="spine-h">This week</h3>
      {!week ? (
        <span className="spine-muted text-[11px]">reading…</span>
      ) : (
        <>
          <div className="spine-meter-head">
            <span>Agent work per hands-on minute</span>
            <b>{ratio != null ? `${ratio < 10 ? ratio.toFixed(1) : Math.round(ratio)} min` : "–"}</b>
          </div>
          <div className="spine-muted text-[11px]">
            Agents {hoursText(week.agentHours)} · you hands-on {hoursText(week.activeMinutes / 60)}
            {ratio == null && week.measuringSince ? ` · measuring since ${week.measuringSince}` : ""}
          </div>
        </>
      )}
    </section>
  );
}

/** The night shift in the bar: how many jobs tonight, one click to the list. */
function TonightCard() {
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const [line, setLine] = useState<string>("…");
  useEffect(() => {
    let alive = true;
    const pull = () => {
      if (document.hidden) return;
      tonight()
        .then((t) => {
          if (!alive) return;
          const open = openJobs(t.jobs);
          const ready = t.jobs.filter((j) => j.status === "ready").length;
          setLine(ready ? `${ready} ready for you` : open ? `${open} of ${t.maxJobs} jobs · starts ${startTime(t.startHour)}` : "No jobs yet");
        })
        .catch(() => alive && setLine("–"));
    };
    pull();
    const timer = setInterval(pull, 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return (
    <section className="flex flex-col gap-2">
      <h3 className="spine-h">Tonight</h3>
      <button type="button" className="spine-card" onClick={() => openPanel("tonight")} title="Jobs for the night shift">
        <span className="spine-card-name">Night shift</span>
        <span className="spine-card-line">
          <i />
          {line}
        </span>
      </button>
    </section>
  );
}
