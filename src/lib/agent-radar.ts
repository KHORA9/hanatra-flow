/**
 * Agent Radar — reads a terminal's raw PTY stream and decides what the agent
 * inside is doing, so a ghosted / minimised / unfocused terminal can say
 * "I need you" instead of the operator polling four Quartet slots by hand.
 *
 * Pure + timer-driven: no React, no store. `RadarTracker.feed()` is on the PTY
 * hot path (thousands of calls/s under a flood) so it only appends and stamps
 * a time; all regex work happens once output goes quiet.
 */

export type RadarState = "working" | "quiet" | "needs-you" | "error" | "done";

/** States that deserve the operator's attention when they are not looking. */
export const ALERT_STATES: ReadonlySet<RadarState> = new Set([
  "needs-you",
  "error",
  "done",
]);

/** Higher = more urgent. Used to pick which agent Ctrl+J jumps to first. */
export const RADAR_PRIORITY: Record<RadarState, number> = {
  "needs-you": 3,
  error: 2,
  done: 1,
  working: 0,
  quiet: 0,
};

/** Output must be silent this long before we judge what's on screen. */
export const QUIET_MS = 900;
/** A bare shell returning to its prompt only counts as "finished" after a real run. */
export const MIN_RUN_FOR_DONE_MS = 3000;
/** Raw stream tail kept for classification. */
const TAIL_BYTES = 8 * 1024;
/** Only the last few screen lines decide the verdict. */
const VERDICT_LINES = 14;

/**
 * Strip terminal control sequences. Cursor-forward (`ESC[nC`) becomes spaces —
 * TUIs use it in place of literal spaces, so dropping it glues words together.
 */
export function stripAnsi(raw: string): string {
  return (
    raw
      // OSC … BEL / ST (window titles, hyperlinks)
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
      // Cursor forward → spaces
      .replace(/\x1b\[(\d*)C/g, (_m, n: string) => " ".repeat(Math.min(Number(n || 1), 40)))
      // Back to column 1 → a redrawn line
      .replace(/\x1b\[1?G/g, "\n")
      // Absolute column move → one space (Claude Code places words this way)
      .replace(/\x1b\[\d*G/g, " ")
      // Cursor positioning / erase → line break (TUI redraws start new rows)
      .replace(/\x1b\[\d*(?:;\d*)?[HfJK]/g, "\n")
      // Every other CSI
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      // Two-char escapes
      .replace(/\x1b[@-Z\\-_]/g, "")
      // Carriage returns that are not line ends (spinners overwrite in place)
      .replace(/\r(?!\n)/g, "\n")
      .replace(/\r/g, "")
      // Remaining C0 controls except newline / tab
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
  );
}

const NEEDS_YOU: RegExp[] = [
  /\((?:y\/n|yes\/no)\)/i,
  /\[(?:y\/n)\]/i,
  /\b(?:do you want|would you like|shall i|should i)\b[^\n]*\?/i,
  /\b(?:allow|approve|proceed|continue|confirm|overwrite|trust)\b[^\n]*\?\s*$/im,
  /\bpress (?:enter|return|any key)\b/i,
  /\benter to (?:confirm|select|continue|submit)\b/i,
  /\bpassword[^\n]*:\s*$/im,
  // Numbered choice menu with a selection cursor (Claude Code, Codex, inquirer)
  /^\s*[❯›>▸]\s*\d+[.)]\s+\S/m,
  /\bwaiting for (?:your )?(?:input|approval|confirmation)\b/i,
];

const ERRORS: RegExp[] = [
  /(?:^|\s)(?:error|fatal|panic)(?:\[[^\]]*\])?:/im,
  /\bTraceback \(most recent call last\)/,
  /\bnpm ERR!/,
  /\bthread '[^']*' panicked\b/,
  /\b(?:exited|failed) with (?:exit )?code [1-9]\d*/i,
  /\bis not recognized as an internal or external command\b/,
  /^\s*FAILED\b/m,
  /\bUnhandled(?:PromiseRejection| exception)\b/,
];

/** Terminal title set by the tool: `ESC ] 0|2 ; title BEL|ST`. */
const TITLE = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
/** Agent CLIs spin a glyph at the start of the title while working
 *  (Claude Code ◐◑, others braille) and drop it when they stop. */
const BUSY_TITLE = /^\s*[\u25d0-\u25d3\u2800-\u28ff]/;

/** `D:\HANATRA>` — the Flow shell prompt (`prompt $P$G`). */
const SHELL_PROMPT = /^[A-Za-z]:\\[^>\n]*>\s*$/;

export interface Verdict {
  state: RadarState;
  /** The line that triggered the verdict, trimmed for display. */
  detail: string;
}

function lastLines(text: string, n: number): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim().length > 0)
    .slice(-n);
}

function clip(line: string): string {
  // Single tabs too: RadarDot / PresenceCapsule join fields with "\t".
  const t = line.trim().replace(/\s+/g, " ");
  return t.length > 90 ? `${t.slice(0, 87)}…` : t;
}

/**
 * Classify a quiet terminal from its raw tail.
 * Priority: needs-you > error > finished shell command > quiet.
 */
export function classifyTail(rawTail: string, runMs: number): Verdict {
  const lines = lastLines(stripAnsi(rawTail), VERDICT_LINES);
  if (lines.length === 0) return { state: "quiet", detail: "" };
  const block = lines.join("\n");
  const last = lines[lines.length - 1];

  // A bare shell prompt as the last line means nothing is waiting on a question.
  const atShellPrompt = SHELL_PROMPT.test(last.trim());

  if (!atShellPrompt) {
    // Prompts sit at the bottom: only the last 6 lines can be a live question.
    const bottom = lines.slice(-6).join("\n");
    for (const re of NEEDS_YOU) {
      if (re.test(bottom)) {
        const hit = lines.slice(-6).find((l) => re.test(l)) ?? last;
        return { state: "needs-you", detail: clip(hit) };
      }
    }
  }
  for (const re of ERRORS) {
    if (re.test(block)) {
      const hit = lines.find((l) => re.test(l)) ?? last;
      return { state: "error", detail: clip(hit) };
    }
  }
  if (atShellPrompt && runMs >= MIN_RUN_FOR_DONE_MS) {
    return { state: "done", detail: "Command finished" };
  }
  return { state: "quiet", detail: "" };
}

export type RadarEmit = (state: RadarState, detail: string) => void;

interface TrackerClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
}

const realClock: TrackerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * One per terminal. Emits only on state changes.
 * feed() is O(1) amortised: append + timestamp; one pending timer at most.
 */
export class RadarTracker {
  private tail = "";
  private state: RadarState = "quiet";
  private detail = "";
  private lastOutput = 0;
  private burstStart = 0;
  private timer: unknown = null;
  private closed = false;
  /** Latest title, and whether it has shown the busy glyph since the last verdict. */
  private title = "";
  private agentRan = false;

  constructor(
    private readonly emit: RadarEmit,
    private readonly clock: TrackerClock = realClock
  ) {}

  feed(text: string): void {
    if (this.closed || !text) return;
    const now = this.clock.now();
    if (this.state !== "working") {
      this.burstStart = now;
      this.set("working", "");
    }
    this.lastOutput = now;
    this.tail += text;
    if (this.tail.length > TAIL_BYTES * 2) {
      // The final title may sit in the part about to be dropped.
      this.readTitles();
      this.tail = this.tail.slice(-TAIL_BYTES);
    }
    if (this.timer == null) this.arm(QUIET_MS);
  }

  /** The PTY session ended (tool exited / socket closed). */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    this.set("done", "Session ended");
  }

  dispose(): void {
    this.closed = true;
    this.clearTimer();
  }

  current(): Verdict {
    return { state: this.state, detail: this.detail };
  }

  private arm(ms: number): void {
    this.timer = this.clock.setTimeout(() => this.onTimer(), ms);
  }

  private clearTimer(): void {
    if (this.timer != null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private onTimer(): void {
    this.timer = null;
    if (this.closed) return;
    this.readTitles();
    const silentFor = this.clock.now() - this.lastOutput;
    if (silentFor < QUIET_MS) {
      // Output kept flowing — re-check when the quiet window could end.
      this.arm(QUIET_MS - silentFor);
      return;
    }
    let verdict = classifyTail(this.tail.slice(-TAIL_BYTES), this.lastOutput - this.burstStart);
    if (this.agentRan && !BUSY_TITLE.test(this.title)) {
      // The agent stopped and is back at its own input box (no shell prompt).
      if (verdict.state === "quiet") {
        verdict = { state: "done", detail: clip(this.title.replace(/^[^\p{L}\p{N}]+/u, "")) };
      }
      // A question mid-run is not the end of the run.
      if (verdict.state !== "needs-you") this.agentRan = false;
    }
    this.set(verdict.state, verdict.detail);
  }

  /** Runs about once per QUIET_MS or per 8 KB of output, never per chunk. */
  private readTitles(): void {
    for (const m of this.tail.matchAll(TITLE)) {
      this.title = m[1];
      if (BUSY_TITLE.test(this.title)) this.agentRan = true;
    }
    // Consume them so an old busy title cannot count towards the next run.
    this.tail = this.tail.replace(TITLE, "");
  }

  private set(state: RadarState, detail: string): void {
    if (state === this.state && detail === this.detail) return;
    this.state = state;
    this.detail = detail;
    this.emit(state, detail);
  }
}
