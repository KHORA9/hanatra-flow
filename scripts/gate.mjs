#!/usr/bin/env node
/**
 * Makes presenting mandatory for the agents inside Flow's terminals.
 *
 * Claude Code: Flow puts a `claude` launcher first on the PATH of its terminals,
 * which adds these hooks (see src-tauri/src/gate.rs). No Claude settings file is touched.
 * Antigravity: one entry in its shared hooks file runs `gate.mjs agy`. Outside Flow it
 *   never refuses; an unpresented change becomes Flow's own slide.
 * opencode: flow-opencode.js, loaded through the launcher, does the same with a plugin.
 * Freebuff has no hooks: `gate.mjs watch` notes the session, and Flow runs
 *   `gate.mjs check <panel>` each time the terminal comes to rest.
 *
 *   SessionStart  tells the agent the rule and hands over kept answers
 *   PreToolUse    notes which project the session is on, and when it may change it
 *   Stop          refuses to let the agent finish while a change was not presented
 *   SessionEnd    a change nobody presented becomes a slide that says exactly that
 *
 *   node gate.mjs sweep <time> [panel]   the same for sessions that were cut off (run by Flow)
 *   node gate.mjs watch <tool>           a session without hooks starts in this terminal
 *   node gate.mjs check <panel>          it came to rest: report what it left unpresented
 *   node gate.mjs follow <session> <pid> started by watch: checks until the tool's terminal ends
 *   node gate.mjs outside               hooks of a Claude session outside Flow that wants to be known
 *                                        (FLOW_PANEL = its name): its changes are its own, never another's
 *
 * What counts as a change is read from git, not from what the agent says.
 * Notes (.md) and ignored files don't count. A slide covers everything up to
 * the moment it was handed in.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  boardroomDir, changedSince, collect, gitTop, handIn, journals, norm, othersFiles,
  projectKey, projectList, readJournal, slideIds,
} from "./present.mjs";

/** Refusals before Flow reports the missing presentation itself. */
export const MAX_BLOCKS = 3;
/** A hand-in runs in the background; the agent may stop a moment before it lands. */
const LANDING_MS = 8000;

const EDITS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const SHELLS = new Set(["Bash", "PowerShell"]);
const READ_ONLY =
  /^(?:(?:ls|cat|head|tail|grep|rg|wc|pwd|cd|echo|dir|type|which|where|sort|Get-Content|Get-ChildItem|Select-String|Test-Path)\b|git (?:-C \S+ )?(?:status|log|diff|show|rev-parse)\b)/i;

/** True only when every part of the command is known to just look. */
export function onlyReads(command) {
  const c = command.replace(/2>(?:&1|\s*\/dev\/null)/g, "");
  return !/[>`]|\$\(/.test(c) && c.split(/&&|\|\||[;|&\n]/).map((x) => x.trim()).filter(Boolean).every((x) => READ_ONLY.test(x));
}

const inside = (file, folder) => `${norm(file)}/`.startsWith(`${norm(folder)}/`);
const isPanel = (p) => /^[\w-]{1,64}$/.test(p ?? "");

const journalDir = (dir) => path.join(dir, "gate");
function journalFile(session, dir) {
  if (!/^[\w-]{1,80}$/.test(session ?? "")) throw new Error("no session id");
  return path.join(journalDir(dir), `${session}.jsonl`);
}
// One line per event: parallel tool calls append without losing each other's.
function note(session, entry, dir) {
  fs.mkdirSync(journalDir(dir), { recursive: true });
  fs.appendFileSync(journalFile(session, dir), JSON.stringify({ t: Date.now(), ...entry }) + "\n");
}
/** Note which projects a tool call is about, and whether it can change them. */
export function beforeTool(d, panel, dir = boardroomDir()) {
  const input = d.tool_input ?? {};
  const named = input.file_path ?? input.notebook_path ?? input.path;
  const file = typeof named === "string" ? path.resolve(d.cwd, named) : null;
  const projects = projectList(dir);
  const keys = (test) => projects.filter(test).map((p) => projectKey(p.name));
  if (EDITS.has(d.tool_name)) {
    // Exactly one file: nothing else is touched, wherever the agent stands.
    const about = file ? keys((p) => inside(file, p.folder)) : [];
    if (about.length) note(d.session_id, { panel, about, work: !/\.md$/i.test(file), file: norm(file) }, dir);
    return;
  }
  const command = SHELLS.has(d.tool_name) ? String(input.command ?? "") : null;
  const about = keys(
    (p) =>
      inside(d.cwd, p.folder) ||
      (file && inside(file, p.folder)) ||
      command?.toLowerCase().includes(path.basename(p.folder).toLowerCase())
  );
  const work = command !== null && !onlyReads(command);
  if (about.length || work) note(d.session_id, { panel, about, work }, dir);
}

/** An edit noted just before the hand-in may have been written just after it. */
const SAME_MOMENT_MS = 10_000;

/** Projects this session changed after it last presented them. */
export function owed(journal, panel, dir = boardroomDir()) {
  const slides = slideIds(dir).flatMap((id) => {
    try {
      const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, id, f), "utf8"));
      const seen = fs.existsSync(path.join(dir, id, "seen.json")) ? read("seen.json") : {};
      return [{ ...read("slide.json"), seen }];
    } catch {
      return []; // withdrawn while being read
    }
  });
  const watched = journal.some((e) => e.watch);
  return projectList(dir).flatMap((p) => {
    const key = projectKey(p.name);
    if (!journal.some((e) => e.about?.includes(key))) return [];
    const ours = slides.filter((s) => projectKey(s.project) === key);
    const last = Math.max(0, ...ours.filter((s) => s.panel === panel).map((s) => s.created));
    // A command that names no project may be a script that changes any this session is on.
    const work =
      journal.find(
        (e) => e.work && (!e.about.length || e.about.includes(key)) && e.t > last - (e.file ? SAME_MOMENT_MS : 0)
      ) ??
      // A tool without hooks tells nothing: it may have worked at any time since.
      (watched && last ? { t: last } : undefined);
    if (!work) return [];
    let files;
    try {
      files = changedSince(p.folder, Math.max(work.t, last), ours.map((s) => s.seen), othersFiles(panel, dir));
    } catch (e) {
      // One unreadable project must not keep the others from being checked.
      console.error(`Boardroom check skipped ${p.name}: ${e.message}`);
      return [];
    }
    return files.length ? [{ name: p.name, files, since: last }] : [];
  });
}

/** Flow speaks up itself: the director must never miss a change because an agent kept quiet. */
export function report(debts, panel, dir = boardroomDir(), tool = "") {
  const who = tool ? `${tool} changed it and did not present it.` : "The last agent working there made none.";
  for (const d of debts) {
    handIn(
      {
        project: d.name,
        kind: "done",
        title: "This project changed, but nobody presented it",
        points: [tool ? `Flow made this slide. ${who}` : `Flow made this slide. ${who}`],
        checked: { state: "no" },
        risk: "I can't tell you what changed, or whether it works.",
        next: "Rework asks the next agent to explain",
      },
      dir,
      panel
    );
  }
}

/** Null lets the agent finish; text refuses and tells it why. */
export function atStop(d, panel, dir = boardroomDir()) {
  const journal = readJournal(journalFile(d.session_id, dir));
  let debts = owed(journal, panel, dir);
  const running = (d.background_tasks ?? []).filter((t) => t.status === "running");
  const isHandIn = (t) => /present\.mjs/.test(t.command ?? "");
  for (const end = Date.now() + LANDING_MS; debts.length && running.some(isHandIn) && Date.now() < end; ) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    debts = owed(journal, panel, dir);
  }
  if (!debts.length) return null;

  // Waiting for its own helpers or a build is not finishing. Each one excuses a
  // single stop, so something that runs for ever can't be an excuse for ever.
  const used = new Set(journal.flatMap((e) => e.excuse ?? []));
  const fresh = running.filter((t) => !isHandIn(t) && !used.has(t.id)).map((t) => t.id);
  if (fresh.length) {
    note(d.session_id, { excuse: fresh }, dir);
    return null;
  }

  const since = Math.min(...debts.map((x) => x.since));
  if (journal.filter((e) => e.block && e.t > since).length >= MAX_BLOCKS) {
    report(debts, panel, dir);
    return null;
  }
  note(d.session_id, { block: true }, dir);
  const tool = path.join(import.meta.dirname, "present.mjs").replace(/\\/g, "/");
  return [
    "You can't finish yet: in HANATRA Flow every change to a current project is presented to the director in the Boardroom.",
    ...debts.map((x) => `- ${x.name}: changed and not presented: ${x.files.slice(0, 5).join(", ")}${x.files.length > 5 ? ` and ${x.files.length - 5} more` : ""}`),
    `Write a slide for each (format: node "${tool}" help) and run node "${tool}" <slide.json> in the background. Then you can finish; its output will be the director's answer.`,
    `If the work is unfinished, finish it first, or present honestly how far it is. If you need the director's decision, present a "decision". Never call something checked that was not.`,
    "If these are not your changes, say so in your reply; do not invent a slide for work you did not do.",
  ].join("\n");
}

/** Nothing that reports for longer than this is still running. */
const CLOSING_MS = 120_000;

/** The session is over: report what it left unpresented. The rename has one winner. */
export function close(file, dir = boardroomDir()) {
  // The time in the name lets a later sweep finish a report that was cut off.
  const taken = file.replace(/(?:\.\d+\.closing|\.jsonl)$/, `.${Date.now()}.closing`);
  try {
    fs.renameSync(file, taken);
  } catch {
    return;
  }
  const journal = readJournal(taken);
  const panel = journal.find((e) => e.panel)?.panel;
  // A studio window works beside others in the same folders: only its own files are its debt.
  if (panel) report(isStudio(panel) ? ownDebts(journal, panel, dir) : owed(journal, panel, dir), panel, dir, isStudio(panel) ? STUDIO_TOOL : "");
  fs.rmSync(taken, { force: true });
}

/** `before`: sessions that began later belong to a terminal that was opened again. */
export function sweep(panel, before = Date.now(), dir = boardroomDir()) {
  const failed = [];
  for (const j of journals(dir)) {
    const cutOff = Number(/\.(\d+)\.closing$/.exec(j.name)?.[1] ?? NaN);
    // A studio window closes its own journal when it ends; a start-up sweep leaves a live one alone
    // and clears one left behind by a window that crashed.
    const lastT = Math.max(0, ...j.events.map((e) => e.t ?? 0));
    const due = j.name.endsWith(".jsonl")
      ? isStudio(j.panel)
        ? !panel && Date.now() - lastT > STUDIO_STALE_MS
        : (!panel || j.panel === panel) && !(j.events[0]?.t >= before)
      : Date.now() - cutOff > CLOSING_MS;
    try {
      if (due) close(j.file, dir);
    } catch (e) {
      failed.push(e.message); // tried again by a later sweep; the others go on
    }
  }
  if (failed.length) throw new Error(failed.join("; "));
}

/** What every agent in Flow is told when it starts. */
export function rule(dir = boardroomDir(), waiting = "Run the hand-in in the background; its output is their answer.") {
  const projects = projectList(dir);
  if (!projects.length) return "";
  const tool = path.join(import.meta.dirname, "present.mjs").replace(/\\/g, "/");
  return `You are running inside HANATRA Flow. Rule from the director: when you change one of the current projects (${projects.map((p) => p.name).join(", ")}), you present it in the Boardroom before you finish, and decisions only they can make go there too. Flow checks this each time you stop. Format and rules: node "${tool}" help. ${waiting}`;
}

function atStart(d, panel, dir) {
  const said = rule(dir);
  if (!said) return;
  note(d.session_id, { panel }, dir);
  console.log(said);
  // Only what belongs to the folder it starts in: an answer is delivered once.
  for (const p of projectList(dir)) if (inside(d.cwd, p.folder)) collect(p.name, dir).told.forEach((x) => console.log(x));
}

/** Antigravity's own names for its tools, put into Claude Code's terms. */
export function fromAntigravity(d) {
  const call = d.toolCall ?? {};
  const a = call.args ?? {};
  const file = a.Path ?? a.TargetFile ?? a.AbsolutePath ?? a.FilePath ?? a.File;
  const tool_name =
    call.name === "run_command" ? "Bash" : file && !/^(?:read|view|list|find|grep|search|code_search)/.test(call.name ?? "") ? "Edit" : "Read";
  return { session_id: d.conversationId, cwd: d.cwd, tool_name, tool_input: { file_path: file, command: a.CommandLine } };
}

/** Outside Flow nothing waits for an answer, so nobody is held back: Flow speaks up instead. */
export const OUTSIDE = "antigravity";

export function antigravity(d, panel, dir = boardroomDir()) {
  const inFlow = isPanel(panel);
  const where = inFlow ? panel : OUTSIDE;
  const event = d.hookEventName;
  if (event === "SessionStart") {
    note(d.conversationId, { panel: where }, dir);
    const said = inFlow ? rule(dir) : "";
    return said ? { injectSteps: [{ systemMessage: { systemMessage: said } }] } : null;
  }
  // Antigravity reads "{}" before a tool as a refusal: say nothing at all.
  if (event === "PreToolUse") return beforeTool(fromAntigravity(d), where, dir), null;
  if (event !== "Stop" || d.terminationReason === "USER_CANCELED" || d.terminationReason === "ERROR") return null;
  if (!inFlow) {
    // Outside Flow other people work in the same folders: only the files it edited itself count.
    const journal = readJournal(journalFile(d.conversationId, dir));
    const own = new Set(journal.flatMap((e) => (e.work && e.file ? [e.file] : [])));
    const debts = owed(journal, OUTSIDE, dir).flatMap((x) => {
      const top = gitTop(projectList(dir).find((p) => p.name === x.name).folder);
      const files = x.files.filter((f) => own.has(norm(path.join(top, f))));
      return files.length ? [{ ...x, files }] : [];
    });
    if (debts.length) report(debts, OUTSIDE, dir, "Antigravity, outside Flow,");
    return null;
  }
  // Still running something in the background: like Claude's, it excuses one stop.
  const tasks = d.fullyIdle === false ? [{ id: "antigravity-background", status: "running" }] : [];
  const reason = atStop({ session_id: d.conversationId, background_tasks: tasks }, panel, dir);
  return reason ? { decision: "continue", reason } : null;
}

/**
 * A Claude Code session outside Flow that asked to be known (the director's studio windows, run by
 * D:/HANATRA/studio-kit): its own hooks call `gate.mjs outside`, with FLOW_PANEL set to its own name.
 * Flow notes what it changes, so those changes are its own and never blamed on another agent
 * (a watched Freebuff, say). It presents with the same FLOW_PANEL, so its slides count. Like
 * Antigravity outside Flow it is never held back; what it leaves unpresented becomes Flow's slide
 * naming it. Shell commands are traced by what changed while they ran.
 */
export function outside(d, panel, dir = boardroomDir(), tool = STUDIO_TOOL) {
  if (!isPanel(panel) || !isStudio(panel)) return null; // only studio windows; Flow's own terminals use the normal hooks
  const event = d.hook_event_name;
  const file = journalFile(d.session_id, dir);
  if (event === "SessionStart") return note(d.session_id, { panel }, dir), null;
  if (event === "PreToolUse") {
    if (!fs.existsSync(file)) note(d.session_id, { panel }, dir); // started before Flow knew it
    return beforeTool(d, panel, dir), null;
  }
  if (event === "PostToolUse" && SHELLS.has(d.tool_name)) {
    const journal = readJournal(file);
    const began = [...journal].reverse().find((e) => e.work && !e.file)?.t;
    if (!began) return null;
    const skip = othersFiles(panel, dir);
    for (const p of projectList(dir)) {
      const key = projectKey(p.name);
      let files = [];
      try {
        files = changedSince(p.folder, began, [], skip);
      } catch {
        continue; // not a git folder
      }
      const top = files.length ? gitTop(p.folder) : "";
      const known = new Set(journal.flatMap((e) => e.file ?? []));
      for (const f of files) {
        const full = norm(path.join(top, f));
        if (!known.has(full)) note(d.session_id, { panel, about: [key], work: true, file: full }, dir);
      }
    }
    return null;
  }
  if (event === "SessionEnd") return close(file, dir), null;
  if (event !== "Stop") return null;
  // Waiting on its own background work (a long check, say) is not finishing.
  if ((d.background_tasks ?? []).some((t) => t.status === "running" && !/present\.mjs/.test(t.command ?? ""))) return null;
  const debts = ownDebts(readJournal(file), panel, dir);
  if (debts.length) report(debts, panel, dir, tool);
  return null;
}

const STUDIO_TOOL = "A studio window, outside Flow,";
/** A studio window quiet for this long has ended without saying so (crashed). */
const STUDIO_STALE_MS = 12 * 3600_000;
const isStudio = (panel) => /^studio-/.test(panel ?? "");

/** What a session outside Flow left unpresented, counting only the files it changed itself. */
function ownDebts(journal, panel, dir) {
  const own = new Set(journal.flatMap((e) => (e.work && e.file ? [e.file] : [])));
  return owed(journal, panel, dir).flatMap((x) => {
    const top = gitTop(projectList(dir).find((p) => p.name === x.name).folder);
    const files = x.files.filter((f) => own.has(norm(path.join(top, f))));
    return files.length ? [{ ...x, files }] : [];
  });
}

/** A tool without hooks starts in this terminal: from now on, its changes are watched. */
export function watch(tool, panel, cwd = process.cwd(), dir = boardroomDir()) {
  const projects = projectList(dir);
  const here = projects.filter((p) => inside(cwd, p.folder));
  const session = `watch-${panel}-${Date.now()}`;
  const about = (here.length ? here : projects).map((p) => projectKey(p.name));
  note(session, { panel, tool, watch: true }, dir);
  note(session, { panel, about, work: true }, dir);
  return session;
}

/** A change counts as finished once nothing else has changed for this long. */
export const QUIET_MS = 60_000;
const FOLLOW_EVERY_MS = 15_000;

/**
 * A watched terminal came to rest: what it changed and did not present becomes a slide.
 * `quietFor` waits until the newest change is that old, so work in progress is left alone.
 */
export function check(panel, dir = boardroomDir(), quietFor = 0, now = Date.now()) {
  for (const j of journals(dir)) {
    if (!j.name.endsWith(".jsonl") || j.panel !== panel) continue;
    const tool = j.events.find((e) => e.watch)?.tool;
    if (!tool) continue;
    const debts = owed(j.events, panel, dir);
    // Files are named from the repository's top, which may be above the project's folder.
    const top = (d) => gitTop(projectList(dir).find((p) => p.name === d.name).folder);
    const newest = Math.max(0, ...debts.flatMap((d) => d.files.map((f) => fs.statSync(path.join(top(d), f), { throwIfNoEntry: false })?.mtimeMs ?? Infinity)));
    // File times can run a few milliseconds ahead of the clock: no wait asked, none made.
    if (debts.length && (quietFor <= 0 || now - newest >= quietFor)) report(debts, panel, dir, tool);
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH";
  }
};

/** Keeps checking a tool without hooks for as long as its launcher runs, then once more. */
export async function follow(panel, pid, dir = boardroomDir()) {
  // One follower per terminal: a second one would post the same slide twice.
  const lock = path.join(dir, "gate", `follow-${panel}.pid`);
  try {
    const other = Number(fs.readFileSync(lock, "utf8"));
    if (other !== process.pid && alive(other)) return;
  } catch {
    // no follower yet
  }
  fs.writeFileSync(lock, String(process.pid));
  while (alive(pid)) {
    await new Promise((r) => setTimeout(r, FOLLOW_EVERY_MS));
    try {
      check(panel, dir, QUIET_MS);
    } catch (e) {
      console.error(`Boardroom check: ${e.message}`);
    }
  }
  check(panel, dir);
  fs.rmSync(lock, { force: true });
}

function main() {
  const dir = boardroomDir();
  const [, , mode, arg] = process.argv;
  if (mode === "sweep") return sweep(process.argv[4], Number(arg), dir);
  if (mode === "check") return isPanel(arg) && check(arg, dir);
  const panel = process.env.FLOW_PANEL;
  if (mode === "follow") return isPanel(panel) && follow(panel, Number(process.argv[4]), dir);
  if (mode === "watch") {
    if (!isPanel(panel) || !projectList(dir).length) return;
    watch(arg ?? "An agent", panel, process.cwd(), dir);
    // Its launcher (the parent) lives as long as the tool does.
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "follow", "-", String(process.ppid)], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return;
  }
  if (mode === "outside") {
    // Never a refusal: it only notes, and reports what was left unpresented.
    try {
      outside(JSON.parse(fs.readFileSync(0, "utf8")), panel, dir);
    } catch (e) {
      console.error(`Boardroom check: ${e.message}`);
    }
    return;
  }
  if (mode === "agy") {
    // Never a refusal by accident: any failure here lets Antigravity go on.
    try {
      const out = antigravity(JSON.parse(fs.readFileSync(0, "utf8")), panel, dir);
      if (out) process.stdout.write(JSON.stringify(out));
    } catch (e) {
      console.error(`Boardroom check: ${e.message}`);
    }
    return;
  }
  if (!isPanel(panel)) return;
  const d = JSON.parse(fs.readFileSync(0, "utf8"));
  try {
    if (d.hook_event_name === "SessionStart") atStart(d, panel, dir);
    if (d.hook_event_name === "PreToolUse") beforeTool(d, panel, dir);
    if (d.hook_event_name === "SessionEnd") close(journalFile(d.session_id, dir), dir);
    if (d.hook_event_name === "Stop") {
      const reason = atStop(d, panel, dir);
      if (reason) console.log(JSON.stringify({ decision: "block", reason }));
    }
  } catch (e) {
    // A broken check must not pass for a passed one; but it may refuse only once.
    if (d.hook_event_name !== "Stop" || d.stop_hook_active) throw e;
    const reason = `Flow's Boardroom check failed (${e.message}). Tell the director that in your reply, and present any change to a current project.`;
    console.log(JSON.stringify({ decision: "block", reason }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`Boardroom check: ${e.message}`);
    process.exitCode = 1;
  }
}
