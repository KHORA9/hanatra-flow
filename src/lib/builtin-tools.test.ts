import { describe, it, expect } from "vitest";
import {
  BUILTIN_TOOLS,
  QWEN_CHAT_URL,
  builtinToolsByKind,
  findBuiltinTool,
  paletteIdForBuiltin,
} from "./builtin-tools";

describe("builtin-tools", () => {
  it("includes known Deck CLI and web ids", () => {
    const ids = BUILTIN_TOOLS.map((t) => t.id);
    for (const id of [
      "b-claude",
      "b-opencode",
      "b-codex",
      "b-kimi",
      "b-pi",
      "b-cursor",
      "b-hermes",
      "b-ohmypi",
      "b-shell",
      "b-zai",
      "b-qwen",
      "b-deepseek",
      "b-youtube",
      "b-google",
    ]) {
      expect(ids).toContain(id);
    }
  });

  it("Qwen uses canonical chat.qwen.ai (not qwenlm)", () => {
    expect(QWEN_CHAT_URL).toBe("https://chat.qwen.ai");
    expect(findBuiltinTool("b-qwen")?.target).toBe(QWEN_CHAT_URL);
    expect(findBuiltinTool("b-qwen")?.target).not.toContain("qwenlm");
  });

  it("builtinToolsByKind filters cli", () => {
    const cli = builtinToolsByKind("cli");
    expect(cli.every((t) => t.kind === "cli")).toBe(true);
    expect(cli.map((t) => t.id)).toContain("b-pi");
    expect(cli.map((t) => t.id)).not.toContain("b-qwen");
  });

  it("every entry is marked builtin with unique id", () => {
    const ids = BUILTIN_TOOLS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(BUILTIN_TOOLS.every((t) => t.builtin === true)).toBe(true);
  });

  it("paletteIdForBuiltin keeps legacy lens ids for Qwen and Claude", () => {
    expect(paletteIdForBuiltin(findBuiltinTool("b-qwen")!)).toBe("web-qwen");
    expect(paletteIdForBuiltin(findBuiltinTool("b-claude")!)).toBe("cli-claude");
  });
});
