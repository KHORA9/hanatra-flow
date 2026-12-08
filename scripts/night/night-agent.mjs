// Flow's own night agent: the "setup" around a local model (docs/NIGHT-SHIFT-PLAN.md, laws 3-4).
//
// Runs as the locked flow-night user, one job at a time:
//   node night-agent.mjs <job folder>
// The job folder holds job.json (written by Flow) and repo/ (a clone of the
// project on its own branch). The agent may only look at and change files
// inside repo/, and may run nothing except the job's own check command.
// It writes transcript.jsonl as it goes and result.json at the end.
//
// No packages: it talks to the local model's OpenAI-compatible address with fetch.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const MAX_READ_BYTES = 60_000;
const MAX_LIST = 400;
const MAX_HITS = 60;
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", "build", ".venv", "__pycache__"]);

/** A path the model gave, resolved inside the repo, or an error. */
export function inside(repo, rel) {
  if (typeof rel !== "string" || !rel.trim()) throw new Error("A path is needed.");
  const full = path.resolve(repo, rel);
  const root = path.resolve(repo);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`${rel} is outside the project.`);
  // Windows ignores case: ".GIT" is the same folder as ".git".
  if (full.split(path.sep).some((part) => part.toLowerCase() === ".git")) throw new Error("The .git folder is off limits.");
  // No following links out: every existing folder on the way must be a real folder.
  let at = root;
  for (const part of path.relative(root, full).split(path.sep).filter(Boolean)) {
    at = path.join(at, part);
    let st;
    try {
      st = fs.lstatSync(at);
    } catch {
      break; // the rest doesn't exist yet
    }
    if (st.isSymbolicLink()) throw new Error(`${rel} goes through a link; links are off limits.`);
  }
  return full;
}

function walk(dir, repo, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= MAX_LIST) return;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), repo, out);
    } else {
      out.push(path.relative(repo, path.join(dir, e.name)).split(path.sep).join("/"));
    }
  }
}

/** The tools the model may call. Each returns text for the model. */
export function makeTools(repo, job) {
  return {
    list_files: {
      description: "List the project's files under a folder (recursive, skips .git and build folders).",
      parameters: { type: "object", properties: { folder: { type: "string", description: "Folder relative to the project root; '.' for all." } }, required: ["folder"] },
      run: ({ folder }) => {
        const out = [];
        walk(inside(repo, folder || "."), repo, out);
        return out.join("\n") + (out.length >= MAX_LIST ? `\n… (first ${MAX_LIST} only)` : "");
      },
    },
    read_file: {
      description: "Read a text file of the project.",
      parameters: { type: "object", properties: { file: { type: "string" } }, required: ["file"] },
      run: ({ file }) => {
        const text = fs.readFileSync(inside(repo, file), "utf8");
        return text.length > MAX_READ_BYTES ? text.slice(0, MAX_READ_BYTES) + "\n… (cut: file is longer)" : text;
      },
    },
    search: {
      description: "Find lines containing some text, across the project's files.",
      parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      run: ({ text }) => {
        const files = [];
        walk(repo, repo, files);
        const hits = [];
        for (const f of files) {
          let body;
          try {
            body = fs.readFileSync(path.join(repo, f), "utf8");
          } catch {
            continue;
          }
          body.split("\n").forEach((line, i) => {
            if (hits.length < MAX_HITS && line.includes(text)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 200)}`);
          });
          if (hits.length >= MAX_HITS) break;
        }
        return hits.join("\n") || "No matches.";
      },
    },
    write_file: {
      description: "Create or completely replace a file of the project.",
      parameters: { type: "object", properties: { file: { type: "string" }, content: { type: "string" } }, required: ["file", "content"] },
      run: ({ file, content }) => {
        const full = inside(repo, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, String(content ?? ""));
        return `Wrote ${file}.`;
      },
    },
    replace_in_file: {
      description: "Replace one exact piece of text in a file with new text. The old text must appear exactly once.",
      parameters: { type: "object", properties: { file: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" } }, required: ["file", "old_text", "new_text"] },
      run: ({ file, old_text, new_text }) => {
        const full = inside(repo, file);
        const body = fs.readFileSync(full, "utf8");
        const n = body.split(old_text).length - 1;
        if (n !== 1) throw new Error(`The old text appears ${n} times; it must appear exactly once.`);
        fs.writeFileSync(full, body.replace(old_text, () => new_text));
        return `Changed ${file}.`;
      },
    },
    run_check: {
      description: job.check ? `Run the job's check (${job.check}) and see whether it passes.` : "No check command was given for this job.",
      parameters: { type: "object", properties: {} },
      run: () => {
        if (!job.check) return "No check command for this job.";
        const r = spawnSync(job.check, { cwd: repo, shell: true, encoding: "utf8", timeout: 10 * 60_000 });
        const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-8000);
        return `${r.status === 0 ? "PASSED" : `FAILED (exit ${r.status})`}\n${out}`;
      },
    },
    finish: {
      description: "Call when the job is done, or cannot be done. Say plainly what you changed, or why not.",
      parameters: { type: "object", properties: { summary: { type: "string" }, done: { type: "boolean", description: "true if the job is done" } }, required: ["summary", "done"] },
      run: () => "ok",
    },
  };
}

export function systemPrompt(job) {
  return [
    "You are Flow's night agent. You work alone, at night, on one job in a copy of a software project.",
    "Nobody can answer questions. Work it out from the files.",
    "Use the tools to look at the project, make the change, and check it.",
    "Keep changes small and focused on the job. Do not touch unrelated files.",
    "When finished (or if it cannot be done), call finish with a short plain-English summary for the director.",
    "",
    `The job: ${job.task}`,
    job.done ? `What done looks like: ${job.done}` : "",
  ].join("\n");
}

/** One chat round with the local model. */
async function ask(job, messages, tools, signal) {
  const res = await fetch(`${job.baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
    body: JSON.stringify({
      model: job.model,
      messages,
      temperature: 0.2,
      tools: Object.entries(tools).map(([name, t]) => ({ type: "function", function: { name, description: t.description, parameters: t.parameters } })),
    }),
  });
  if (!res.ok) throw new Error(`The local model answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return data.choices?.[0]?.message ?? { role: "assistant", content: "" };
}

export async function runJob(jobDir, { askFn = ask, now = () => Date.now() } = {}) {
  const job = JSON.parse(fs.readFileSync(path.join(jobDir, "job.json"), "utf8"));
  const repo = path.join(jobDir, "repo");
  const tools = makeTools(repo, job);
  const log = (entry) => fs.appendFileSync(path.join(jobDir, "transcript.jsonl"), JSON.stringify({ t: now(), ...entry }) + "\n");
  const started = now();
  const deadline = started + (job.maxMinutes ?? 90) * 60_000;
  const maxSteps = job.maxSteps ?? 40;
  const messages = [
    { role: "system", content: systemPrompt(job) },
    { role: "user", content: "Start the job now." },
  ];
  let result = { ok: false, done: false, summary: "", steps: 0 };
  try {
    for (let step = 1; step <= maxSteps; step++) {
      result.steps = step;
      if (now() > deadline) throw new Error("Ran out of time.");
      const signal = AbortSignal.timeout(Math.max(1000, deadline - now()));
      const reply = await askFn(job, messages, tools, signal);
      messages.push(reply);
      log({ role: "assistant", content: reply.content ?? "", calls: (reply.tool_calls ?? []).map((c) => c.function?.name) });
      const calls = reply.tool_calls ?? [];
      if (!calls.length) {
        // Plain text without a tool call: nudge once toward the tools.
        messages.push({ role: "user", content: "Use the tools to do the job, then call finish." });
        continue;
      }
      for (const call of calls) {
        const name = call.function?.name;
        let args = {};
        try {
          args = JSON.parse(call.function?.arguments || "{}");
        } catch {
          // keep {}
        }
        if (name === "finish") {
          result = { ok: true, done: args.done === true, summary: String(args.summary ?? "").slice(0, 2000), steps: step };
          log({ role: "finish", ...result });
          return finishJob(jobDir, result, started, now);
        }
        let output;
        try {
          if (!tools[name]) throw new Error(`There is no tool called ${name}.`);
          output = String(tools[name].run(args));
        } catch (e) {
          output = `Error: ${e.message}`;
        }
        log({ role: "tool", name, args: summarize(args), output: output.slice(0, 500) });
        messages.push({ role: "tool", tool_call_id: call.id, content: output });
      }
    }
    throw new Error(`Stopped after ${maxSteps} steps without finishing.`);
  } catch (e) {
    result = { ...result, ok: false, done: false, summary: result.summary || "", error: e.message };
    log({ role: "error", error: e.message });
    return finishJob(jobDir, result, started, now);
  }
}

function summarize(args) {
  const out = {};
  for (const [k, v] of Object.entries(args)) out[k] = typeof v === "string" && v.length > 120 ? `${v.slice(0, 120)}… (${v.length} chars)` : v;
  return out;
}

function finishJob(jobDir, result, started, now) {
  const full = { ...result, startedAt: started, finishedAt: now() };
  const tmp = path.join(jobDir, "result.json.tmp");
  fs.writeFileSync(tmp, JSON.stringify(full, null, 2));
  fs.renameSync(tmp, path.join(jobDir, "result.json"));
  return full;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node night-agent.mjs <job folder>");
    process.exit(2);
  }
  runJob(path.resolve(dir)).then((r) => process.exit(r.ok ? 0 : 1));
}
