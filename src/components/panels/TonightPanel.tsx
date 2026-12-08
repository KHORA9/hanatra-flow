import { useCallback, useEffect, useState } from "react";
import { Moon, Plus, Trash2 } from "lucide-react";
import {
  addNightJob,
  openJobs,
  removeNightJob,
  startNightNow,
  startTime,
  statusLabel,
  tonight,
  type Tonight,
} from "@/lib/night";

const POLL_MS = 5000;

/** The night shift's list: up to three jobs the locked night user works on while you sleep. */
export function TonightPanelContent() {
  const [data, setData] = useState<Tonight | null>(null);
  const [project, setProject] = useState("");
  const [task, setTask] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(() => {
    tonight()
      .then((t) => {
        setData(t);
        setProject((p) => (p && t.projects.includes(p) ? p : (t.projects[0] ?? "")));
      })
      .catch((e) => setMessage(String(e)));
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(() => !document.hidden && refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const full = data ? openJobs(data.jobs) >= data.maxJobs : false;
  const waiting = data?.jobs.some((j) => j.status === "waiting") ?? false;

  const add = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await addNightJob(project, task, done);
      setTask("");
      setDone("");
      refresh();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    await startNightNow();
    setMessage("Starting now: jobs are handed over within a minute, and work begins within 5 minutes.");
    setTimeout(refresh, 2500);
  };

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto scrollbar-ghost p-4" data-testid="tonight">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-[14px] font-medium text-[var(--fg)]">
            <Moon size={14} className="text-[var(--peach)]" /> Tonight
          </h3>
          <p className="mt-0.5 text-[11px] text-[var(--fg-faint)]">
            Starts on its own at {data ? startTime(data.startHour) : "01:00"} · up to {data?.maxJobs ?? 3} jobs · results arrive in the
            Boardroom
          </p>
        </div>
        <button
          type="button"
          onClick={start}
          disabled={!waiting}
          className="rounded-md border border-[var(--edge)] px-2.5 py-1 text-[11px] text-[var(--fg)] hover:border-[var(--peach)] disabled:opacity-40"
          title={waiting ? "Hand tonight's jobs to the night shift now" : "Add a job first"}
        >
          Start now
        </button>
      </header>

      {data && !data.lockReady && (
        <p className="rounded-md bg-amber-500/10 p-2 text-[11px] text-amber-200">
          The night lock isn't set up on this computer, so jobs can't run yet.
        </p>
      )}

      <section className="flex flex-col gap-2 rounded-lg bg-white/[0.06] p-3">
        <label className="text-[11px] text-[var(--fg-muted)]" htmlFor="tonight-project">
          Project
        </label>
        <select
          id="tonight-project"
          value={project}
          onChange={(e) => setProject(e.target.value)}
          className="rounded-md bg-black/30 px-2 py-1.5 text-[12px] text-[var(--fg)]"
        >
          {data?.projects.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <label className="text-[11px] text-[var(--fg-muted)]" htmlFor="tonight-task">
          What should be done?
        </label>
        <textarea
          id="tonight-task"
          value={task}
          onChange={(e) => setTask(e.target.value)}
          rows={2}
          maxLength={500}
          placeholder="One sentence, e.g. Add a test for the save button."
          className="resize-none rounded-md bg-black/30 px-2 py-1.5 text-[12px] text-[var(--fg)]"
        />
        <label className="text-[11px] text-[var(--fg-muted)]" htmlFor="tonight-done">
          What does done look like? (optional)
        </label>
        <input
          id="tonight-done"
          value={done}
          onChange={(e) => setDone(e.target.value)}
          maxLength={300}
          placeholder="e.g. The test passes."
          className="rounded-md bg-black/30 px-2 py-1.5 text-[12px] text-[var(--fg)]"
        />
        <button
          type="button"
          onClick={add}
          disabled={busy || full || !task.trim() || !project}
          className="mt-1 flex items-center justify-center gap-1.5 rounded-md bg-[var(--peach)]/90 px-3 py-1.5 text-[12px] font-medium text-black disabled:opacity-40"
        >
          <Plus size={12} /> {full ? "Tonight is full" : "Add to tonight"}
        </button>
      </section>

      {message && <p className="text-[11px] text-[var(--fg-muted)]">{message}</p>}

      <section className="flex flex-col gap-2">
        {data?.jobs.length === 0 && <p className="text-[12px] text-[var(--fg-faint)]">No jobs yet. Add one above.</p>}
        {data?.jobs.map((job) => {
          const s = statusLabel(job);
          return (
            <article key={job.id} className="rounded-lg border border-[var(--edge)] p-3" data-status={job.status}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--fg-muted)]">
                  {s.icon} {s.text}
                </span>
                <span className="text-[10px] text-[var(--fg-faint)]">{job.project}</span>
              </div>
              <p className="mt-1 text-[12px] text-[var(--fg)]">{job.task}</p>
              {(job.summary || job.error) && (
                <p className="mt-1 text-[11px] text-[var(--fg-faint)]">{job.error ?? job.summary}</p>
              )}
              {job.status === "waiting" && (
                <button
                  type="button"
                  onClick={() => removeNightJob(job.id).then(refresh, (e) => setMessage(String(e)))}
                  className="mt-2 flex items-center gap-1 text-[11px] text-[var(--fg-faint)] hover:text-red-300"
                >
                  <Trash2 size={11} /> Remove
                </button>
              )}
            </article>
          );
        })}
      </section>
    </div>
  );
}
