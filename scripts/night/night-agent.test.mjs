import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inside, makeTools, runJob } from "./night-agent.mjs";

const made = [];
function jobDir(job = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "night-agent-"));
  made.push(dir);
  fs.mkdirSync(path.join(dir, "repo"));
  fs.writeFileSync(path.join(dir, "repo", "hello.txt"), "hello world\n");
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ task: "say goodbye", baseUrl: "http://127.0.0.1:1", model: "m", ...job }));
  return dir;
}
afterEach(() => made.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A pretend model that plays back a list of tool calls. */
function scripted(steps) {
  let i = 0;
  return async () => {
    const s = steps[Math.min(i++, steps.length - 1)];
    if (!s) return { role: "assistant", content: "thinking" };
    return { role: "assistant", content: "", tool_calls: [{ id: `c${i}`, function: { name: s[0], arguments: JSON.stringify(s[1]) } }] };
  };
}

describe("night agent", () => {
  it("keeps every path inside the project and out of .git", () => {
    const repo = path.resolve("/tmp/repo");
    expect(() => inside(repo, "../secret.env")).toThrow(/outside/);
    expect(() => inside(repo, path.join(path.parse(repo).root, "Windows", "win.ini"))).toThrow(/outside/);
    expect(() => inside(repo, ".git/config")).toThrow(/off limits/);
    expect(() => inside(repo, ".GIT/hooks/pre-commit")).toThrow(/off limits/);
    expect(() => inside(repo, "src/.Git/config")).toThrow(/off limits/);
    expect(inside(repo, "src/a.ts")).toBe(path.join(repo, "src", "a.ts"));
  });

  it("won't follow a link out of the project", () => {
    const dir = jobDir();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "night-outside-"));
    made.push(outside);
    try {
      fs.symlinkSync(outside, path.join(dir, "repo", "door"), "junction");
    } catch {
      return; // links not allowed for this user: nothing to test
    }
    const tools = makeTools(path.join(dir, "repo"), {});
    expect(() => tools.write_file.run({ file: "door/x.txt", content: "x" })).toThrow(/link/);
    expect(fs.existsSync(path.join(outside, "x.txt"))).toBe(false);
  });

  it("changes a file only when the old text appears exactly once", () => {
    const dir = jobDir();
    const tools = makeTools(path.join(dir, "repo"), {});
    expect(() => tools.replace_in_file.run({ file: "hello.txt", old_text: "nope", new_text: "x" })).toThrow(/0 times/);
    tools.replace_in_file.run({ file: "hello.txt", old_text: "world", new_text: "night" });
    expect(fs.readFileSync(path.join(dir, "repo", "hello.txt"), "utf8")).toBe("hello night\n");
  });

  it("does the job with tools, then reports what it did", async () => {
    const dir = jobDir();
    const r = await runJob(dir, {
      askFn: scripted([
        ["read_file", { file: "hello.txt" }],
        ["replace_in_file", { file: "hello.txt", old_text: "hello", new_text: "goodbye" }],
        ["finish", { summary: "Changed hello to goodbye.", done: true }],
      ]),
    });
    expect(r).toMatchObject({ ok: true, done: true, summary: "Changed hello to goodbye.", steps: 3 });
    expect(fs.readFileSync(path.join(dir, "repo", "hello.txt"), "utf8")).toBe("goodbye world\n");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "transcript.jsonl"), "utf8").trim().split("\n").length).toBeGreaterThan(3);
  });

  it("an escape attempt is refused and the job goes on", async () => {
    const dir = jobDir();
    const r = await runJob(dir, {
      askFn: scripted([
        ["write_file", { file: "../../evil.txt", content: "x" }],
        ["finish", { summary: "Could not.", done: false }],
      ]),
    });
    expect(r.ok).toBe(true);
    expect(r.done).toBe(false);
    expect(fs.existsSync(path.join(dir, "..", "evil.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "transcript.jsonl"), "utf8")).toContain("outside the project");
  });

  it("stops after its step limit and says so", async () => {
    const dir = jobDir({ maxSteps: 3 });
    const r = await runJob(dir, { askFn: scripted([["list_files", { folder: "." }]]) });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/3 steps/);
  });

  it("a model that can't be reached ends the job with a reason", async () => {
    const dir = jobDir();
    const r = await runJob(dir, { askFn: async () => { throw new Error("connection refused"); } });
    expect(r).toMatchObject({ ok: false, error: "connection refused" });
  });
});
