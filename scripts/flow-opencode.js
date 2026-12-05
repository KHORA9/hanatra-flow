/**
 * opencode plugin: presenting is mandatory inside Flow, as for Claude Code.
 * Loaded only through Flow's `opencode` launcher (OPENCODE_CONFIG), see gate.rs.
 *
 * - before a tool: notes which project the session is on (gate.mjs beforeTool)
 * - when the session goes idle: if a change was not presented, Flow sends the
 *   agent back to work with the reason, as Claude's Stop hook does
 * - the director's answers arrive as a message in the session that asked
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const gate = await import(pathToFileURL(path.join(here, "gate.mjs")).href);
const present = await import(pathToFileURL(path.join(here, "present.mjs")).href);

const ANSWERS_EVERY_MS = 3000;
const EDITS = /^(?:edit|write|patch|multiedit|apply_patch)$/;

/** opencode's tool call in Claude Code's terms, for gate.mjs. */
export function asClaude(input, args, directory) {
  const a = args ?? {};
  const tool_name = input.tool === "bash" ? "Bash" : EDITS.test(input.tool) ? "Edit" : "Read";
  // A patch names its files inside its text.
  const patched = /\*\*\* (?:Update|Add|Delete) File: (.+)/.exec(a.patchText ?? a.patch ?? "")?.[1]?.trim();
  const file_path = a.filePath ?? a.path ?? patched;
  return { session_id: input.sessionID, cwd: directory, tool_name, tool_input: { file_path, command: a.command } };
}

export const FlowBoardroom = async ({ client, directory }) => {
  const panel = process.env.FLOW_PANEL;
  if (!/^[\w-]{1,64}$/.test(panel ?? "")) return {};
  let last = "";
  const failed = new Set();
  const say = (id, text) =>
    client.session.prompt({ path: { id }, body: { parts: [{ type: "text", text }] } }).catch((e) => {
      // The answer is kept on disk as received: "present.mjs wait <id>" still shows it.
      console.error(`Boardroom: could not pass on a message: ${e?.message ?? e}`);
    });

  setInterval(() => {
    if (!last) return;
    try {
      for (const told of present.collectPanel(panel)) void say(last, told);
    } catch (e) {
      console.error(`Boardroom answers: ${e.message}`);
    }
  }, ANSWERS_EVERY_MS).unref?.();

  return {
    "tool.execute.before": async (input, output) => {
      last = input.sessionID;
      try {
        gate.beforeTool(asClaude(input, output.args, directory), panel);
      } catch (e) {
        console.error(`Boardroom check: ${e.message}`);
      }
    },
    event: async ({ event }) => {
      if (event.type !== "session.idle") return;
      const id = event.properties.sessionID;
      last = id;
      let reason = null;
      try {
        reason = gate.atStop({ session_id: id }, panel);
        failed.delete(id);
      } catch (e) {
        // Said once: a check that keeps failing must not keep the agent going for ever.
        if (failed.has(id)) return;
        failed.add(id);
        reason = `Flow's Boardroom check failed (${e.message}). Tell the director, and present any change to a current project.`;
      }
      if (reason) await say(id, reason);
    },
  };
};
