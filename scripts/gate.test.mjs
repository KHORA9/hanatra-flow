// @vitest-environment node
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { atStop, beforeTool, MAX_BLOCKS, onlyReads, sweep } from "./gate.mjs";
import { handIn, setProjects } from "./present.mjs";

let base = "", dir = "", game = "", other = "";
const git = (...a) => execFileSync("git", ["-C", game, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" });
const tick = () => new Promise((r) => setTimeout(r, 30));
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

it("finishes a report that was cut off, even beside one that can't be made", () => {
  tool("Bash", { command: "node x" });
  write("a.txt", "two\n");
  const gate = path.join(dir, "gate");
  fs.renameSync(path.join(gate, "s1.jsonl"), path.join(gate, `s1.${Date.now() - 300_000}.closing`));
  // OTHER is no git folder, so this one fails.
  fs.writeFileSync(path.join(gate, "a0.jsonl"), JSON.stringify({ t: 1, panel: "panel-9", about: ["other"], work: true }) + "\n");
  expect(() => sweep(undefined, Infinity, dir)).toThrow();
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
