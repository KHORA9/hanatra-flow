import { describe, it, expect } from "vitest";
import { BUILTIN_TOOLS } from "./builtin-tools";
import {
  parseToolOverrides,
  effectiveCliCommand,
  applyCliOverride,
  BUILTIN_CLI_TOOLS,
  firstPathToken,
} from "./tool-overrides";

describe("tool-overrides", () => {
  it("parseToolOverrides returns {} for null/corrupt", () => {
    expect(parseToolOverrides(null)).toEqual({});
    expect(parseToolOverrides("{")).toEqual({});
    expect(parseToolOverrides("[]")).toEqual({});
  });

  it("effectiveCliCommand prefers override", () => {
    expect(effectiveCliCommand("b-claude", "claude", { "b-claude": "claude.cmd" })).toBe(
      "claude.cmd"
    );
    expect(effectiveCliCommand("b-claude", "claude", {})).toBe("claude");
  });

  it("applyCliOverride sets, clears empty, and clears catalog default", () => {
    expect(applyCliOverride({}, "b-claude", "claude.cmd", "claude")).toEqual({
      "b-claude": "claude.cmd",
    });
    expect(
      applyCliOverride({ "b-claude": "claude.cmd" }, "b-claude", "", "claude")
    ).toEqual({});
    expect(
      applyCliOverride({ "b-claude": "claude.cmd" }, "b-claude", "claude", "claude")
    ).toEqual({});
  });

  it("maps palette tool ids to deck builtin ids", () => {
    expect(BUILTIN_CLI_TOOLS.find((t) => t.id === "b-claude")?.target).toBe("claude");
  });

  it("BUILTIN_CLI_TOOLS covers every catalog cli tool", () => {
    const catalogCliIds = BUILTIN_TOOLS.filter((t) => t.kind === "cli").map((t) => t.id);
    const probeIds = BUILTIN_CLI_TOOLS.map((t) => t.id);
    expect(probeIds.sort()).toEqual([...catalogCliIds].sort());
    expect(probeIds).toContain("b-pi");
    expect(probeIds).toContain("b-hermes");
    expect(BUILTIN_CLI_TOOLS.find((t) => t.id === "b-claude")?.target).toBe("claude");
  });

  it("firstPathToken strips args", () => {
    expect(firstPathToken("claude.cmd --dangerously")).toBe("claude.cmd");
    expect(firstPathToken("")).toBe("");
  });
});
