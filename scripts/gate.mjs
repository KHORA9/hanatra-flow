#!/usr/bin/env node
/**
 * Makes presenting mandatory for Claude Code inside Flow's terminals.
 *
 * Flow puts a `claude` launcher first on the PATH of its terminals; that adds
 * these hooks (see src-tauri/src/gate.rs). No Claude settings file is touched.
 *
 *   SessionStart  tells the agent the rule and hands over kept answers
 *   PreToolUse    notes which project the session is on, and when it may change it
 *   Stop          refuses to let the agent finish while a change was not presented
 *   SessionEnd    a change nobody presented becomes a slide that says exactly that
 *
 *   node gate.mjs sweep <time> [panel]   the same for sessions that were cut off (run by Flow)
 *
 * What counts as a change is read from git, not from what the agent says.
 * Notes (.md) and ignored files don't count. A slide covers everything up to
 * the moment it was handed in.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  boardroomDir, changedSince, collect, handIn, journals, norm, othersFiles,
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
  return projectList(dir).flatMap((p) => {
    const key = projectKey(p.name);
    if (!journal.some((e) => e.about?.includes(key))) return [];
    const ours = slides.filter((s) => projectKey(s.project) === key);
    const last = Math.max(0, ...ours.filter((s) => s.panel === panel).map((s) => s.created));
    // A command that names no project may be a script that changes any this session is on.
    const work = journal.find(
      (e) => e.work && (!e.about.length || e.about.includes(key)) && e.t > last - (e.file ? SAME_MOMENT_MS : 0)
    );
    if (!work) return [];
    const files = changedSince(p.folder, Math.max(work.t, last), ours.map((s) => s.seen), othersFiles(panel, dir));
    return files.length ? [{ name: p.name, files, since: last }] : [];
  });
}

/** Flow speaks up itself: the director must never miss a change because an agent kept quiet. */
function report(debts, panel, dir) {
  for (const d of debts) {
    handIn(
      {
        project: d.name,
        kind: "done",
        title: "This project changed, but nobody presented it",
        points: ["Flow made this slide. The last agent working there made none."],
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
  if (panel) report(owed(journal, panel, dir), panel, dir);
  fs.rmSync(taken, { force: true });
}

/** `before`: sessions that began later belong to a terminal that was opened again. */
export function sweep(panel, before = Date.now(), dir = boardroomDir()) {
  const failed = [];
  for (const j of journals(dir)) {
    const cutOff = Number(/\.(\d+)\.closing$/.exec(j.name)?.[1] ?? NaN);
    const due = j.name.endsWith(".jsonl")
      ? (!panel || j.panel === panel) && !(j.events[0]?.t >= before)
      : Date.now() - cutOff > CLOSING_MS;
    try {
      if (due) close(j.file, dir);
    } catch (e) {
      failed.push(e.message); // tried again by a later sweep; the others go on
    }
  }
  if (failed.length) throw new Error(failed.join("; "));
}

function atStart(d, panel, dir) {
  const projects = projectList(dir);
  if (!projects.length) return;
  note(d.session_id, { panel }, dir);
  const tool = path.join(import.meta.dirname, "present.mjs").replace(/\\/g, "/");
  console.log(
    `You are running inside HANATRA Flow. Rule from the director: when you change one of the current projects (${projects.map((p) => p.name).join(", ")}), you present it in the Boardroom before you finish, and decisions only they can make go there too. Flow checks this each time you stop. Format and rules: node "${tool}" help. Run the hand-in in the background; its output is their answer.`
  );
  // Only what belongs to the folder it starts in: an answer is delivered once.
  for (const p of projects) if (inside(d.cwd, p.folder)) collect(p.name, dir).told.forEach((x) => console.log(x));
}

function main() {
  const dir = boardroomDir();
  if (process.argv[2] === "sweep") return sweep(process.argv[4], Number(process.argv[3]), dir);
  const panel = process.env.FLOW_PANEL;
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
