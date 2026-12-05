// @vitest-environment node
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { antigravity, atStop, beforeTool, check, MAX_BLOCKS, onlyReads, OUTSIDE, outside, QUIET_MS, sweep, watch } from "./gate.mjs";
import { asClaude } from "./flow-opencode.js";
import { claim, collectPanel, handIn, setProjects, UNDO_MS } from "./present.mjs";

let base = "", dir = "", game = "", other = "";
const git = (...a) => execFileSync("git", ["-C", game, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" });
const tick = () => new Promise((r) => setTimeout(r, 120));
const write = (f, text) => fs.writeFileSync(path.join(game, f), text);
const tool = (tool_name, tool_input, cwd = game) => beforeTool({ session_id: "s1", cwd, tool_name, tool_input }, "panel-1", dir);
const stop = (more = {}) => atStop({ session_id: "s1", ...more }, "panel-1", dir);
const present = (project = "TENANT") => handIn({ project, kind: "done", title: "It plays", checked: { state: "no" } }, dir, "panel-1");
const slides = () => fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, "slide.json")))
  .map((d) => JSON.parse(fs.readFileSync(path.join(dir, d, "slide.json"), "utf8")));

beforeEach(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "gate-"));
  [dir, game, other] = ["room", "Tenant", "Other"].map((n) => path.join(base, n));
  for (const d of [dir, game, other]) fs.mkdirSync(d);
  git("init", "-q", "-b", "main");
  write(".gitignore", "build/\n");
  write("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-qm", "start");
  setProjects([`TENANT=${game}`, `OTHER=${other}`], dir);
  await tick();
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

it("refuses to finish until the change is presented, and again after a later change", async () => {
  tool("Edit", { file_path: path.join(game, "a.txt") });
  expect(stop()).toBeNull(); // nothing really changed
  write("a.txt", "two\n");
  expect(stop()).toMatch(/TENANT.*a\.txt/);
  present("OTHER");
  expect(stop()).toMatch(/TENANT/); // a slide for another project does not count
  present();
  expect(stop()).toBeNull();
  await tick();
  tool("Bash", { command: "node build.js" });
  write("b.txt", "new\n");
  expect(stop()).toMatch(/b\.txt/);
});

it("sees changes made by a script that never names the project, and committed ones", () => {
  tool("Read", { file_path: path.join(game, "a.txt") }, base);
  tool("Bash", { command: "python /tmp/fix.py" }, base);
  write("a.txt", "two\n");
  git("commit", "-qam", "quiet");
  expect(stop()).toMatch(/a\.txt/);
});

it("lets looking, notes, ignored files and other folders pass", () => {
  tool("Bash", { command: "git status && cat a.txt | head -3" });
  write("a.txt", "changed by somebody else\n");
  expect(stop()).toBeNull();
  git("checkout", "--", "a.txt");
  tool("Write", { file_path: path.join(game, "notes.md") });
  write("notes.md", "x");
  fs.mkdirSync(path.join(game, "build"));
  write("build/out.txt", "x");
  expect(stop()).toBeNull();
  expect(onlyReads("cat a > b")).toBe(false);
  expect(onlyReads("ls; rm a")).toBe(false);
  expect(onlyReads("git log 2>&1 | tail -2")).toBe(true);
});

it("does not ask again when presented work is committed and merged", async () => {
  git("checkout", "-qb", "dev");
  tool("Bash", { command: "node make.js" });
  write("a.txt", "two\n");
  write("new.txt", "three\n");
  present();
  await tick();
  tool("Bash", { command: "git commit and merge" });
  git("add", "-A");
  git("commit", "-qm", "work");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "dev", "-m", "merge");
  expect(stop()).toBeNull();
});

it("waits for a running build once, but not for ever for the hand-in itself", () => {
  tool("Bash", { command: "node x" });
  write("a.txt", "two\n");
  const build = { id: "b1", type: "shell", status: "running", command: "npm run build" };
  const waiter = { id: "b2", type: "shell", status: "running", command: "node present.mjs s.json" };
  expect(stop({ background_tasks: [waiter] })).toMatch(/TENANT/);
  expect(stop({ background_tasks: [build] })).toBeNull();
  expect(stop({ background_tasks: [build] })).toMatch(/TENANT/);
}, 20000);

it("waits for a hand-in that is still landing", async () => {
  tool("Bash", { command: "node x" });
  write("a.txt", "two and more");
  const tmp = path.join(base, "slide.json");
  fs.writeFileSync(tmp, JSON.stringify({ project: "TENANT", kind: "done", title: "It plays", checked: { state: "no" } }));
  const cli = path.resolve("scripts/present.mjs");
  const late = spawn(process.execPath, ["-e", `setTimeout(() => require("child_process").spawnSync(process.execPath, [${JSON.stringify(cli)}, ${JSON.stringify(tmp)}, "--no-wait"]), 1200)`], {
    env: { ...process.env, FLOW_BOARDROOM_DIR: dir, FLOW_PANEL: "panel-1" },
  });
  const gone = new Promise((r) => late.on("exit", r));
  expect(stop({ background_tasks: [{ id: "b", status: "running", command: "node present.mjs slide.json" }] })).toBeNull();
  await gone;
}, 20000);

it("puts up its own slide when the agent keeps refusing", () => {
  tool("Bash", { command: "node x" });
  write("a.txt", "two\n");
  for (let i = 0; i < MAX_BLOCKS; i++) expect(stop()).toMatch(/TENANT/);
  expect(slides()).toEqual([]);
  expect(stop()).toBeNull();
  expect(slides()).toMatchObject([{ project: "TENANT", panel: "panel-1", checked: { state: "no" } }]);
  expect(stop()).toBeNull();
  expect(slides()).toHaveLength(1);
}, 20000);

it("reports a session that was cut off, once, and only for its own window", () => {
  tool("Bash", { command: "node x" });
  write("a.txt", "two\n");
  sweep("panel-2", Infinity, dir);
  expect(slides()).toEqual([]);
  sweep("panel-1", Date.now() - 60_000, dir); // a session opened after that moment
  expect(slides()).toEqual([]);
  sweep("panel-1", Infinity, dir);
  sweep(undefined, Infinity, dir);
  expect(slides()).toHaveLength(1);
  expect(fs.readdirSync(path.join(dir, "gate"))).toEqual([]);
});

it("finishes a report that was cut off, even beside a project that cannot be read", () => {
  tool("Bash", { command: "node x" });
  write("a.txt", "two\n");
  const gate = path.join(dir, "gate");
  fs.renameSync(path.join(gate, "s1.jsonl"), path.join(gate, `s1.${Date.now() - 300_000}.closing`));
  // OTHER is no git folder, so this one fails.
  fs.writeFileSync(path.join(gate, "a0.jsonl"), JSON.stringify({ t: 1, panel: "panel-9", about: ["other"], work: true }) + "\n");
  sweep(undefined, Infinity, dir); // the broken one is skipped, not fatal
  expect(slides()).toMatchObject([{ project: "TENANT" }]);
});

it("does not blame one agent for what another one edits, and still asks that one", async () => {
  const as = (session_id, panel, f) => beforeTool({ session_id, cwd: game, tool_name: "Edit", tool_input: { file_path: path.join(game, f) } }, panel, dir);
  tool("Bash", { command: "npm test" });
  as("s2", "panel-2", "a.txt");
  write("a.txt", "by the other one\n");
  expect(stop()).toBeNull();
  const other = () => atStop({ session_id: "s2" }, "panel-2", dir);
  present(); // the first agent's slide does not cover the second one's file
  expect(other()).toMatch(/a\.txt/);
  handIn({ project: "TENANT", kind: "done", title: "Mine", checked: { state: "no" } }, dir, "panel-2");
  expect(other()).toBeNull();
  await tick();
  fs.rmSync(path.join(dir, "gate", "s2.jsonl")); // it has left; its work stays presented
  expect(stop()).toBeNull();
}, 20000);

it("catches an edit written in the same moment as the hand-in", async () => {
  tool("Edit", { file_path: path.join(game, "a.txt") });
  present();
  await tick();
  write("a.txt", "just after\n");
  expect(stop()).toMatch(/a\.txt/);
});

describe("Antigravity", () => {
  const agy = (hookEventName, more = {}, panel = "panel-1") => // null: outside Flow
    antigravity({ hookEventName, conversationId: "c1", cwd: game, ...more }, panel, dir);
  const writes = (f) => agy("PreToolUse", { toolCall: { name: "write_file", args: { Path: path.join(game, f) } } });

  it("is told the rule, sent back to present, and lets go once it has", () => {
    expect(agy("SessionStart").injectSteps[0].systemMessage.systemMessage).toMatch(/Boardroom/);
    expect(writes("a.txt")).toBeNull(); // nothing at all before a tool: "{}" would refuse it
    write("a.txt", "two\n");
    expect(agy("Stop", { terminationReason: "NO_TOOL_CALL" })).toMatchObject({ decision: "continue", reason: expect.stringMatching(/a\.txt/) });
    expect(agy("Stop", { terminationReason: "USER_CANCELED" })).toBeNull();
    present();
    expect(agy("Stop", { terminationReason: "NO_TOOL_CALL" })).toBeNull();
  });

  it("outside Flow never holds the agent back, and blames it only for its own edits", () => {
    agy("PreToolUse", { toolCall: { name: "run_command", args: { CommandLine: "node gen.js" } } }, null);
    write("b.txt", "somebody else\n");
    expect(agy("Stop", { terminationReason: "NO_TOOL_CALL" }, null)).toBeNull();
    expect(slides()).toEqual([]);
    agy("PreToolUse", { toolCall: { name: "write_file", args: { Path: path.join(game, "a.txt") } } }, null);
    write("a.txt", "two\n");
    expect(agy("Stop", { terminationReason: "NO_TOOL_CALL" }, null)).toBeNull();
    expect(slides()).toMatchObject([{ project: "TENANT", panel: OUTSIDE, points: [expect.stringMatching(/Antigravity/)] }]);
    agy("Stop", { terminationReason: "NO_TOOL_CALL" }, null);
    expect(slides()).toHaveLength(1);
  });
});

describe("tools without hooks", () => {
  it("Freebuff: Flow notices its change when the terminal comes to rest, once", async () => {
    watch("Freebuff", "panel-3", base, dir);
    await tick();
    check("panel-3", dir);
    expect(slides()).toEqual([]);
    write("a.txt", "two\n");
    check("panel-3", dir, QUIET_MS); // still being worked on: wait
    expect(slides()).toEqual([]);
    check("panel-3", dir, QUIET_MS, Date.now() + QUIET_MS);
    check("panel-3", dir);
    expect(slides()).toMatchObject([{ project: "TENANT", panel: "panel-3", points: [expect.stringMatching(/Freebuff/)] }]);
    await tick();
    write("b.txt", "later\n"); // the same session goes on working
    check("panel-3", dir);
    expect(slides()).toHaveLength(2);
  });

  it("opencode: its tools read as Claude's, and answers reach the terminal that asked", async () => {
    expect(asClaude({ tool: "edit", sessionID: "s" }, { filePath: "x" }, "D:/w")).toMatchObject({ tool_name: "Edit", tool_input: { file_path: "x" } });
    expect(asClaude({ tool: "bash", sessionID: "s" }, { command: "ls" }, "D:/w").tool_name).toBe("Bash");
    expect(asClaude({ tool: "apply_patch", sessionID: "s" }, { patchText: "*** Begin Patch\n*** Update File: src/a.ts\n@@" }, "D:/w").tool_input.file_path).toBe("src/a.ts");
    const id = present();
    fs.writeFileSync(path.join(dir, id, "answer.json"), JSON.stringify({ verdict: "accept", text: "", at: Date.now() - UNDO_MS - 1 }));
    expect(collectPanel("panel-2", dir)).toEqual([]);
    expect(collectPanel("panel-1", dir)).toEqual([expect.stringMatching(/ACCEPTED/)]);
    expect(collectPanel("panel-1", dir)).toEqual([]);
  });
});

describe("a studio window outside Flow", () => {
  const studio = (hook_event_name, more = {}, panel = "studio-tenant") =>
    outside({ hook_event_name, session_id: "st1", cwd: game, ...more }, panel, dir);
  const shell = (command) => {
    studio("PreToolUse", { tool_name: "Bash", tool_input: { command } });
    return () => studio("PostToolUse", { tool_name: "Bash", tool_input: { command } });
  };

  it("its changes are its own: a watched Freebuff is not blamed for them", async () => {
    studio("SessionStart");
    watch("Freebuff", "panel-3", base, dir);
    await tick();
    const done = shell("python make.py");
    write("made.txt", "by the studio\n");
    done();
    check("panel-3", dir);
    expect(slides()).toEqual([]);
    write("theirs.txt", "by Freebuff\n"); // still noticed: only the studio's files moved
    check("panel-3", dir);
    expect(slides()).toMatchObject([{ panel: "panel-3", points: [expect.stringMatching(/Freebuff/)] }]);
  });

  it("is never held back; what it leaves unpresented becomes a slide naming it, once; a hand-in clears it", async () => {
    await tick();
    studio("PreToolUse", { tool_name: "Edit", tool_input: { file_path: path.join(game, "a.txt") } });
    write("a.txt", "studio edit\n");
    expect(studio("Stop", { background_tasks: [{ id: "x", status: "running", command: "bash tools/evidence.sh" }] })).toBeNull();
    expect(slides()).toEqual([]); // still waiting on its own long check
    expect(studio("Stop")).toBeNull();
    expect(slides()).toMatchObject([{ project: "TENANT", panel: "studio-tenant", points: [expect.stringMatching(/studio window/)] }]);
    studio("Stop");
    expect(slides()).toHaveLength(1);
    await tick();
    const done = shell("python more.py");
    write("b.txt", "more\n");
    done();
    handIn({ project: "TENANT", kind: "done", title: "More", checked: { state: "no" } }, dir, "studio-tenant");
    studio("Stop");
    expect(slides()).toHaveLength(2); // its own hand-in, no new Flow slide
  });

  it("when it ends it answers only for its own files; Flow's start-up leaves a live one alone", async () => {
    studio("SessionStart");
    await tick();
    write("other.txt", "someone else\n"); // not this window's
    studio("PreToolUse", { tool_name: "Edit", tool_input: { file_path: path.join(game, "mine.txt") } });
    write("mine.txt", "studio\n");
    sweep(undefined, Date.now() + 1000, dir); // Flow starting up
    expect(slides()).toEqual([]);
    expect(fs.existsSync(path.join(dir, "gate", "st1.jsonl"))).toBe(true);
    studio("SessionEnd");
    const s = slides();
    expect(s).toHaveLength(1);
    expect(s[0].points[0]).toMatch(/studio window/);
    expect(JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((d) => fs.existsSync(path.join(dir, d, "seen.json"))), "seen.json"), "utf8"))).not.toHaveProperty("other.txt");
    expect(fs.existsSync(path.join(dir, "gate", "st1.jsonl"))).toBe(false);
  });

  it("Flow's own terminals keep their normal hooks", () => {
    expect(outside({ hook_event_name: "SessionStart", session_id: "x", cwd: game }, "panel-1", dir)).toBeNull();
    expect(fs.existsSync(path.join(dir, "gate", "x.jsonl"))).toBe(false);
  });
});

