import { useState, useEffect, useCallback } from "react";
import {
  Activity,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Unplug,
  Send,
  Radar,
  LayoutGrid,
} from "lucide-react";
import {
  getNarratorFeed,
  getNarratorScoreboard,
  getPortfolio,
  postOperatorNote,
  type NarratorFeedLine,
  type NarratorScoreboard,
  type NarratorProject,
} from "@/lib/narrator";

const POLL_MS = 15_000;

const KIND_STYLE: Record<string, string> = {
  event: "text-[var(--fg-muted)]",
  change: "text-amber-400/80",
  attention: "text-indigo-400/90",
  alert: "text-red-400/90",
  report: "text-emerald-400/80",
};

const KIND_PREFIX: Record<string, string> = {
  change: "~",
  attention: "!",
  alert: "!!",
  report: "*",
};

function ScoreRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-1 py-1">
      <span className="text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
        {label}
      </span>
      <span className="truncate text-[12px] text-[var(--fg)]">{value}</span>
    </div>
  );
}

function FeedItem({ line }: { line: NarratorFeedLine }) {
  const [open, setOpen] = useState(false);
  const style = KIND_STYLE[line.kind] ?? KIND_STYLE.event;
  const prefix = KIND_PREFIX[line.kind] ?? "-";
  return (
    <div className="group rounded-lg px-2.5 py-1.5 transition-colors hover:bg-white/[0.06]">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-start gap-2 text-left"
        title="Toggle raw event"
      >
        {open ? (
          <ChevronDown size={11} className="mt-0.5 shrink-0 text-[var(--fg-faint)]" />
        ) : (
          <ChevronRight size={11} className="mt-0.5 shrink-0 text-[var(--fg-faint)]" />
        )}
        <span className="shrink-0 font-mono text-[9px] leading-4 text-[var(--fg-faint)]">
          {line.ts.slice(11)}
        </span>
        <span className={`flex-1 text-[12px] leading-4 ${style}`}>
          <span className="mr-1 opacity-60">{prefix}</span>
          {line.text}
        </span>
      </button>
      {open && (
        <pre className="mt-1 ml-6 overflow-x-auto rounded-md bg-black/30 p-2 font-mono text-[9px] leading-3 text-[var(--fg-faint)]">
          {JSON.stringify(line, null, 2)}
        </pre>
      )}
    </div>
  );
}

export function MissionControlPanelContent() {
  const [tab, setTab] = useState<"amina" | "portfolio">("amina");
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-white/[0.06] px-3 py-1.5">
        <TabButton active={tab === "amina"} onClick={() => setTab("amina")} icon={<Radar size={11} />}>
          Amina
        </TabButton>
        <TabButton active={tab === "portfolio"} onClick={() => setTab("portfolio")} icon={<LayoutGrid size={11} />}>
          Portfolio
        </TabButton>
      </div>
      <div className="min-h-0 flex-1">
        {tab === "amina" ? <AminaTab /> : <PortfolioTab />}
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] transition-colors ${
        active
          ? "bg-white/[0.08] text-[var(--fg)]"
          : "text-[var(--fg-faint)] hover:bg-white/[0.04] hover:text-[var(--fg-muted)]"
      }`}
    >
      {icon}
      {children}
    </button>
  );
}

function AminaTab() {
  const [score, setScore] = useState<NarratorScoreboard | null>(null);
  const [feed, setFeed] = useState<NarratorFeedLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sentTick, setSentTick] = useState(0);
  const [sendError, setSendError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const [sb, lines] = await Promise.all([
        getNarratorScoreboard(),
        getNarratorFeed(),
      ]);
      setScore(sb);
      setFeed(lines);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  const live = score?.backend_up === true;
  const down = score?.backend_up === false;

  const sendNote = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await postOperatorNote(text);
      setDraft("");
      setSentTick((t) => t + 1);
      setTimeout(refresh, 400);
    } catch (e) {
      setSendError(String(e));
    } finally {
      setSending(false);
    }
  }, [draft, sending, refresh]);

  return (
    <div className="flex h-full flex-col p-3">
      {/* Header */}
      <div className="mb-2 flex items-center gap-2 px-1">
        <Activity
          size={12}
          className={live ? "text-emerald-400/90" : down ? "text-red-400/90" : "text-[var(--fg-faint)]"}
        />
        <span className="text-[11px] text-[var(--fg-muted)]">
          {live
            ? `LIVE · updated ${score?.checked_at ?? ""}`
            : down
              ? `UNREACHABLE · ${score?.down_reason ?? "no detail"}`
              : loading
                ? "connecting to narrator..."
                : "narrator state unknown"}
        </span>
        <button
          onClick={refresh}
          className="ml-auto text-[var(--fg-faint)] transition-colors hover:text-[var(--fg-muted)]"
          title="Refresh now"
        >
          <RefreshCw size={11} className={refreshing ? "animate-spin" : ""} />
        </button>
      </div>

      {error && (
        <div className="mb-2 flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-[11px] text-red-300/90">
          <Unplug size={11} />
          <span className="truncate">Narrator not reachable on :8721 — start it with human-layer\start-narrator.ps1</span>
        </div>
      )}

      {/* Health board */}
      <div className="mb-3 rounded-lg bg-white/[0.04] p-2">
        <p className="mb-1 px-1 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
          Health board
        </p>
        <ScoreRow label="Brain" value={score?.brain ?? "?"} />
        <ScoreRow
          label="Heartbeat"
          value={
            score?.auto_tick === true
              ? "ON — works every 5 min"
              : score?.auto_tick === false
                ? "OFF — paused"
                : "?"
          }
        />
        <ScoreRow
          label="Working"
          value={String(score?.executing ?? score?.executing_now ?? "?")}
        />
        <ScoreRow
          label="Your approval"
          value={String(score?.awaiting_your_approval ?? "?")}
        />
        <ScoreRow label="Blocked" value={String(score?.blocked ?? "?")} />
        {typeof score?.queued_backlog === "number" && (
          <ScoreRow label="Queued" value={String(score.queued_backlog)} />
        )}
        {typeof score?.vram_used_gb === "number" && (
          <div className="mt-1 border-t border-white/[0.06] px-1 pt-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
                Card memory
              </span>
              <span
                className={`text-[12px] ${
                  score?.vram_state === "full"
                    ? "text-red-400/90"
                    : score?.vram_state === "tight"
                      ? "text-amber-400/90"
                      : "text-[var(--fg)]"
                }`}
              >
                {score.vram_used_gb} / {score?.vram_total_gb ?? 16} GB ({score?.vram_pct ?? "?"}%)
              </span>
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className={`h-full rounded-full transition-all ${
                  score?.vram_state === "full"
                    ? "bg-red-400/80"
                    : score?.vram_state === "tight"
                      ? "bg-amber-400/80"
                      : "bg-emerald-400/70"
                }`}
                style={{ width: `${Math.min(100, score?.vram_pct ?? 0)}%` }}
              />
            </div>
            <p className="mt-1 text-[10px] text-[var(--fg-faint)]">
              {(score?.engines_on_card ?? 0) > 0
                ? `${score?.engines_on_card} model engine(s) on the card — it's shared right now`
                : "no model engines — the card is yours alone"}
            </p>
            {score?.brain_signal_stale && (
              <p className="mt-0.5 text-[10px] text-amber-400/80">
                Brain line above is stale — nothing is actually loaded on the card.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Thought-box */}
      <div className="mb-3 rounded-lg bg-white/[0.04] p-2">
        <p className="mb-1 px-1 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
          Tell Amina
        </p>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) sendNote();
          }}
          placeholder="A thought, a steer, a decision — delivered to her memory lane..."
          rows={2}
          maxLength={2000}
          className="w-full resize-none rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
        />
        <div className="mt-1 flex items-center gap-2 px-1">
          {sendError ? (
            <span className="truncate text-[10px] text-red-400/90">
              failed: {sendError}
            </span>
          ) : sentTick > 0 ? (
            <span key={sentTick} className="text-[10px] text-emerald-400/80">
              delivered to her memory lane
            </span>
          ) : (
            <span className="text-[10px] text-[var(--fg-faint)]">
              Ctrl+Enter to send
            </span>
          )}
          <button
            onClick={sendNote}
            disabled={!draft.trim() || sending}
            className="ml-auto flex items-center gap-1 rounded-md bg-indigo-500/10 px-3 py-1 text-[11px] text-indigo-400/80 transition-colors hover:bg-indigo-500/20 disabled:opacity-30"
          >
            <Send size={10} /> {sending ? "sending..." : "Send"}
          </button>
        </div>
      </div>

      {/* Feed */}
      <div className="flex-1 space-y-0.5 overflow-y-auto scrollbar-ghost">
        <p className="mb-1 px-1 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
          Recent activity (newest first)
        </p>
        {!loading && feed.length === 0 ? (
          <p className="px-2 py-4 text-[11px] text-[var(--fg-faint)]">
            No activity captured yet.
          </p>
        ) : (
          [...feed].reverse().map((line, i) => (
            <FeedItem key={`${line.ts}-${i}`} line={line} />
          ))
        )}
      </div>
    </div>
  );
}

const STATUS_DOT: Record<string, string> = {
  Active: "bg-emerald-400",
  Inactive: "bg-amber-400",
  Archived: "bg-zinc-500",
};

function daysSince(dateStr: string): number | null {
  const then = new Date(dateStr + "T00:00:00");
  if (Number.isNaN(then.getTime())) return null;
  return Math.floor((Date.now() - then.getTime()) / 86_400_000);
}

function PortfolioTab() {
  const [projects, setProjects] = useState<NarratorProject[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      setProjects(await getPortfolio());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS * 4);
    return () => clearInterval(t);
  }, [refresh]);

  const active = projects.filter((p) => p.status === "Active");
  const totalOpen = active.reduce((n, p) => n + p.open_tasks, 0);
  const totalBlockers = projects.reduce((n, p) => n + p.blockers, 0);

  return (
    <div className="flex h-full flex-col p-3">
      <div className="mb-2 flex items-center gap-2 px-1">
        <span className="text-[11px] text-[var(--fg-muted)]">
          {loading
            ? "loading portfolio..."
            : `${projects.length} projects · ${active.length} active · ${totalOpen} open tasks` +
              (totalBlockers > 0 ? ` · ${totalBlockers} blockers` : "")}
        </span>
        <button
          onClick={refresh}
          className="ml-auto text-[var(--fg-faint)] transition-colors hover:text-[var(--fg-muted)]"
          title="Refresh now"
        >
          <RefreshCw size={11} className={refreshing ? "animate-spin" : ""} />
        </button>
      </div>

      {error && (
        <div className="mb-2 flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-[11px] text-red-300/90">
          <Unplug size={11} />
          <span className="truncate">Portfolio feed unavailable — is the narrator running?</span>
        </div>
      )}

      <div className="grid flex-1 grid-cols-2 content-start gap-1.5 overflow-y-auto scrollbar-ghost">
        {projects.map((p) => {
          const age = daysSince(p.last_updated);
          const stale = p.status === "Active" && age !== null && age > 7;
          return (
            <div
              key={p.project}
              className="rounded-lg bg-white/[0.04] px-2.5 py-2 transition-colors hover:bg-white/[0.06]"
            >
              <div className="flex items-center gap-1.5">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[p.status] ?? "bg-zinc-500"}`} />
                <span className="truncate text-[12px] font-medium text-[var(--fg)]" title={p.project}>
                  {p.project}
                </span>
                {p.blockers > 0 && (
                  <span className="ml-auto shrink-0 rounded-full bg-red-500/15 px-1.5 py-0.5 text-[9px] font-medium text-red-400/90">
                    {p.blockers} blocked
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-center gap-2 text-[10px] text-[var(--fg-faint)]">
                <span>{p.status}</span>
                <span>·</span>
                <span>
                  {p.open_tasks} open
                </span>
                {age !== null && (
                  <>
                    <span>·</span>
                    <span className={stale ? "text-amber-400/80" : ""}>
                      {age === 0 ? "today" : age === 1 ? "yesterday" : `${age}d ago`}
                    </span>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
