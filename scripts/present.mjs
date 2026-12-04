#!/usr/bin/env node
/**
 * Present finished work, or a decision, to the director in Flow's Boardroom.
 *
 *   node present.mjs slide.json              hand in the slide, then wait for the answer
 *   node present.mjs slide.json --no-wait    hand it in and return its id
 *   node present.mjs wait <id>               wait for (or collect) the answer to a slide
 *   node present.mjs answers <project>       collect kept answers of a project
 *   node present.mjs withdraw <id>           take back a slide nobody needs to judge any more
 *   node present.mjs projects [A B C]        show, or on the director's word set, who may present
 *   node present.mjs help                    when to present, and the slide format
 *
 * Run the waiting forms in the background: the process ends when the answer
 * arrives, which is what wakes the agent up.
 *
 * Hand-off protocol (one folder per slide, see src-tauri/src/boardroom.rs):
 *   slide.json     written once, the folder appears complete (atomic rename)
 *   alive          touched while an agent is waiting
 *   answer.json    written by Flow; the director can still undo it
 *   received.json  answer.json renamed by the agent. A rename has one winner,
 *                  so an answer is either undone or delivered, never both.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const MAX_WORDS = 60;
/** The director can undo an answer for this long. */
export const UNDO_MS = 6000;
const POLL_MS = 1000;
const MAX_PICTURE_BYTES = 15 * 1024 * 1024;
const ID = /^[a-z0-9-]{1,80}$/;

/** The director's rule (2026-12-04): never more than three projects at a time. */
export const MAX_PROJECTS = 3;

const HELP = `When: you finished something the director should judge, or need a decision only they can make.
Run it in the background. When it ends, its output is their answer: act on it.
An accept covers the work shown, not publishing, pushing, spending or deleting.
When you pick up a project, run "present.mjs answers <project>" for answers kept meanwhile.
Only the director's current projects may present (at most ${MAX_PROJECTS}): see "present.mjs projects".

A slide is a JSON file. Plain English, at most ${MAX_WORDS} words in all, no code, no file paths.

Finished work:
{ "project": "TENANT", "kind": "done",
  "title": "The first mission plays from start to finish",
  "points": ["A test player finished it, dying once."],
  "picture": "C:/path/after.png",  "before": "C:/path/before.png",
  "checked": { "state": "partly", "note": "Two fixes came after the check." },
  "risk": "You haven't played this version yet.",
  "next": "You play it" }

A decision (2 or 3 options, exactly one recommended):
{ "project": "ZERO MERIDIAN", "kind": "decision",
  "title": "Which map should the trailer open on?",
  "options": [ { "name": "Black Wells", "detail": "Strongest picture.", "picture": "C:/path/a.png", "recommended": true },
               { "name": "Serac Field", "detail": "Most unusual, but dark." } ] }

"picture", "before", "points", "risk" and "next" are optional; a picture is nearly always better.
"checked" is required for finished work: state is "yes", "partly" or "no".
"yes" also needs "by": who checked it independently. Your own tests are not an independent check.`;

export function boardroomDir() {
  if (process.env.FLOW_BOARDROOM_DIR) return process.env.FLOW_BOARDROOM_DIR;
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
  return path.join(base, "hanatra-flow", "boardroom");
}

/** "ZERO-MERIDIAN" and "Zero Meridian" are the same project. boardroom.rs does the same. */
export const projectKey = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, "");

/** Names of the projects that may present, or null when no list was set. */
export function activeProjects(dir = boardroomDir()) {
  const file = path.join(dir, "projects.json");
  if (!fs.existsSync(file)) return null;
  const list = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(list)) throw new Error("projects.json is not a list");
  return list.slice(0, MAX_PROJECTS);
}

export function setProjects(names, dir = boardroomDir()) {
  const keys = new Set(names.map(projectKey));
  if (names.length > MAX_PROJECTS) throw new Error(`At most ${MAX_PROJECTS} projects. Ask the director which one makes room.`);
  if (keys.size !== names.length || keys.has("")) throw new Error("Project names must be real and different.");
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, "projects.tmp");
  fs.writeFileSync(tmp, JSON.stringify(names));
  fs.renameSync(tmp, path.join(dir, "projects.json"));
}

const isText = (v) => typeof v === "string" && v.trim().length > 0;
const PATH_OR_CODE = /[A-Za-z]:[\\/]|`|\b[\w-]+[\\/][\w-]+[\\/]|\b[\w-]+\.(?:tsx?|jsx?|mjs|rs|py|md|json|cpp|cs|h)\b/;

/** Everything wrong with a slide, in words the agent can act on. */
export function problems(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return ["the slide is not a JSON object"];
  const bad = [];
  const spoken = [];
  const say = (label, v, required, max) => {
    if (v === undefined || v === null) {
      if (required) bad.push(`"${label}" is missing`);
      return;
    }
    if (!isText(v)) return bad.push(`"${label}" must be text`);
    if (v.length > max) bad.push(`"${label}" is over ${max} characters`);
    if (PATH_OR_CODE.test(v)) bad.push(`"${label}" contains a file path, file name or code`);
    spoken.push(v);
  };
  if (!isText(s.project) || s.project.length > 40) bad.push(`"project" must be a name of up to 40 characters`);
  say("title", s.title, true, 90);
  if (s.points !== undefined && (!Array.isArray(s.points) || s.points.length > 4)) bad.push(`"points" must be a list of at most 4`);
  else (s.points ?? []).forEach((p, i) => say(`points[${i}]`, p, true, 110));
  say("risk", s.risk, false, 110);
  say("next", s.next, false, 60);

  if (s.kind === "done") {
    const c = s.checked;
    if (!c || !["yes", "partly", "no"].includes(c.state)) bad.push(`"checked.state" must be "yes", "partly" or "no"`);
    else {
      if (c.state === "yes") say("checked.by", c.by, true, 60);
      say("checked.note", c.note, c.state === "partly", 110);
    }
    if (s.options !== undefined) bad.push(`"options" belongs on a decision`);
    if (s.before && !s.picture) bad.push(`"before" needs a "picture" to compare with`);
  } else if (s.kind === "decision") {
    const o = s.options;
    if (!Array.isArray(o) || o.length < 2 || o.length > 3) bad.push("a decision needs 2 or 3 options");
    else {
      o.forEach((x, i) => {
        say(`options[${i}].name`, x?.name, true, 40);
        say(`options[${i}].detail`, x?.detail, true, 110);
      });
      if (o.filter((x) => x?.recommended === true).length !== 1) bad.push("exactly one option must be recommended");
      if (new Set(o.map((x) => x?.name)).size !== o.length) bad.push("option names must differ");
    }
  } else bad.push(`"kind" must be "done" or "decision"`);

  const words = spoken.join(" ").split(/\s+/).filter(Boolean).length;
  if (words > MAX_WORDS) bad.push(`${words} words; the limit is ${MAX_WORDS}`);

  const pics = [["picture", s.picture], ["before", s.before]];
  if (Array.isArray(s.options)) s.options.forEach((x, i) => pics.push([`options[${i}].picture`, x?.picture]));
  for (const [label, p] of pics) {
    if (p === undefined || p === null) continue;
    if (!isText(p) || !/\.(png|jpe?g|webp)$/i.test(p)) bad.push(`"${label}" must be a png, jpg or webp file`);
    else if (!fs.existsSync(p)) bad.push(`"${label}" does not exist: ${p}`);
    else if (fs.statSync(p).size > MAX_PICTURE_BYTES) bad.push(`"${label}" is over 15 MB`);
  }
  return bad;
}

/** Copy the slide and its pictures into a new folder that appears in one step. */
export function handIn(s, dir = boardroomDir()) {
  const bad = problems(s);
  if (bad.length) throw new Error("Slide not accepted:\n- " + bad.join("\n- "));
  const active = activeProjects(dir);
  if (active && !active.some((p) => projectKey(p) === projectKey(s.project))) {
    throw new Error(`${s.project} is not one of the director's current projects (${active.join(", ")}). Report in the chat instead.`);
  }
  const slug = s.project.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "project";
  const id = `${Date.now()}-${slug}-${Math.random().toString(36).slice(2, 6)}`;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-${id}`);
  fs.mkdirSync(tmp);
  try {
    const take = (file, name) => {
      if (!file) return undefined;
      const to = name + path.extname(file).toLowerCase();
      fs.copyFileSync(file, path.join(tmp, to));
      return to;
    };
    const { project, kind, title, points, risk, next, checked } = s;
    const out = { project: project.trim(), kind, title, points: points ?? [], risk, next, checked, created: Date.now() };
    // Set by Flow's own terminals: links the slide to the panel it came from.
    if (/^[\w-]{1,64}$/.test(process.env.FLOW_PANEL ?? "")) out.panel = process.env.FLOW_PANEL;
    out.picture = take(s.picture, "picture");
    out.before = take(s.before, "before");
    if (kind === "decision") {
      out.options = s.options.map((o, i) => ({
        name: o.name,
        detail: o.detail,
        recommended: o.recommended === true,
        picture: take(o.picture, `option-${i}`),
      }));
    }
    fs.writeFileSync(path.join(tmp, "slide.json"), JSON.stringify(out, null, 2));
    fs.renameSync(tmp, path.join(dir, id));
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return id;
}

function folder(id, dir) {
  if (!ID.test(id ?? "")) throw new Error(`Not a slide id: ${id}`);
  const f = path.join(dir, id);
  if (!fs.existsSync(path.join(f, "slide.json"))) throw new Error(`No such slide: ${id}`);
  return f;
}

/** Claim the answer if its undo time is over. Null while there is nothing to take. */
export function claim(id, dir = boardroomDir(), now = Date.now()) {
  const f = folder(id, dir);
  let a;
  try {
    a = JSON.parse(fs.readFileSync(path.join(f, "answer.json"), "utf8"));
  } catch {
    return null;
  }
  // Written so that a missing time also counts as "too early".
  if (!(now - a.at >= UNDO_MS)) return null;
  try {
    fs.renameSync(path.join(f, "answer.json"), path.join(f, "received.json"));
  } catch {
    return null; // undone in the same moment
  }
  // Read what was actually claimed: an undo plus a new answer may have slipped in.
  return JSON.parse(fs.readFileSync(path.join(f, "received.json"), "utf8"));
}

export function tell(id, a, dir = boardroomDir()) {
  const s = JSON.parse(fs.readFileSync(path.join(folder(id, dir), "slide.json"), "utf8"));
  const head = `The director answered your Boardroom slide "${s.title}" (${s.project}): `;
  if (a.verdict === "accept") return head + "ACCEPTED. This covers the work shown, not publishing, spending or deleting.";
  if (a.verdict === "rework" && s.kind === "decision") return head + `NONE OF THE OPTIONS. In the director's words: "${a.text}"`;
  if (a.verdict === "rework") return head + `REWORK. In the director's words: "${a.text}"`;
  return head + `they chose "${a.text}".`;
}

const SHELLS = /^(?:bash|sh|cmd|powershell|pwsh|node|conhost)(?:\.exe)?$/i;

/**
 * The processes this waiter reports to: its shells, up to the agent itself.
 * Windows leaves a child running when its parent is closed, and an orphaned
 * waiter would collect an answer that nobody reads.
 */
export function sessionPids() {
  if (process.platform !== "win32") return [process.ppid];
  try {
    const ps =
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{n='T';e={$_.CreationDate.Ticks}} | ConvertTo-Json -Compress";
    const raw = execFileSync("powershell", ["-NoProfile", "-Command", ps], { maxBuffer: 1e8, windowsHide: true });
    const all = new Map(JSON.parse(raw.toString()).map((p) => [p.ProcessId, p]));
    const pids = [];
    for (let p = all.get(process.pid); p; ) {
      const parent = all.get(p.ParentProcessId);
      // A "parent" younger than its child is a reused number, not the parent.
      if (!parent || parent.T > p.T) break;
      pids.push(parent.ProcessId);
      if (!SHELLS.test(parent.Name)) break;
      p = parent;
    }
    return pids.length ? pids : [process.ppid];
  } catch {
    return [process.ppid];
  }
}

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH";
  }
}

async function wait(id, dir) {
  const f = folder(id, dir);
  const alive = path.join(f, "alive");
  const done = path.join(f, "received.json");
  if (fs.existsSync(done)) return console.log(tell(id, JSON.parse(fs.readFileSync(done, "utf8")), dir));
  const session = sessionPids();
  const gone = () => fs.rmSync(alive, { force: true });
  process.on("exit", gone);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));
  for (;;) {
    // Session closed: leave the answer where it is. Flow says it is kept.
    if (!session.every(running)) {
      console.log(`The session that was waiting has closed. The answer is kept: wait ${id}`);
      return process.exit(1);
    }
    if (!fs.existsSync(path.join(f, "slide.json"))) return console.log("This slide was withdrawn.");
    if (fs.existsSync(done)) return console.log(`Another waiter has already collected this answer. To read it again: wait ${id}`);
    fs.writeFileSync(alive, String(process.pid));
    const a = claim(id, dir);
    if (a) return console.log(tell(id, a, dir));
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

async function main([first, second, ...rest]) {
  const dir = boardroomDir();
  if (!first || first === "help" || first === "--help") return console.log(HELP);
  if (first === "wait") return wait(second, dir);
  if (first === "projects") {
    if (second) setProjects([second, ...rest], dir);
    return console.log(activeProjects(dir)?.join(", ") ?? "No list set: every project may present.");
  }
  if (first === "withdraw") {
    const f = folder(second, dir);
    if (fs.existsSync(path.join(f, "answer.json"))) throw new Error("The director has just answered this slide. Use wait.");
    fs.rmSync(f, { recursive: true });
    return console.log("Withdrawn.");
  }
  if (first === "answers") {
    const want = projectKey(second ?? "");
    let n = 0;
    let soon = 0;
    for (const id of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
      if (!ID.test(id) || !fs.existsSync(path.join(dir, id, "answer.json"))) continue;
      // Its own agent is still waiting for this one.
      const alive = fs.statSync(path.join(dir, id, "alive"), { throwIfNoEntry: false });
      if (alive && Date.now() - alive.mtimeMs < 5000) continue;
      const s = JSON.parse(fs.readFileSync(path.join(dir, id, "slide.json"), "utf8"));
      if (projectKey(s.project) !== want) continue;
      const a = claim(id, dir);
      if (a && ++n) console.log(tell(id, a, dir));
      if (!a) soon++;
    }
    if (soon) return console.log("An answer was given just now and can still be undone. Ask again in 10 seconds.");
    return n || console.log("No kept answers.");
  }
  const id = handIn(JSON.parse(fs.readFileSync(first, "utf8").replace(/^\uFEFF/, "")), dir);
  console.log(`Handed in: ${id}`);
  if (second !== "--no-wait") await wait(id, dir);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
