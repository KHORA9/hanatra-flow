import { describe, it, expect } from "vitest";
import {
  parseWorkspaceTools,
  paletteIdForCustom,
  WORKSPACE_TOOLS_KEY,
} from "./workspace-tools";

describe("workspace-tools", () => {
  it("exports the Deck settings key", () => {
    expect(WORKSPACE_TOOLS_KEY).toBe("workspace-tools");
  });

  it("parseWorkspaceTools returns [] for null/corrupt", () => {
    expect(parseWorkspaceTools(null)).toEqual([]);
    expect(parseWorkspaceTools("{")).toEqual([]);
    expect(parseWorkspaceTools("{}")).toEqual([]);
  });

  it("parseWorkspaceTools keeps valid customs and drops junk", () => {
    const raw = JSON.stringify([
      { id: "c-1", name: "My CLI", kind: "cli", target: "foo" },
      { id: "c-2", name: "Site", kind: "web", target: "https://example.com" },
      { id: "", name: "bad", kind: "cli", target: "x" },
      { id: "c-3", name: "NoUrl", kind: "web", target: "" },
      { id: "c-4", name: "Shellish", kind: "cli", target: "" },
    ]);
    expect(parseWorkspaceTools(raw)).toEqual([
      { id: "c-1", name: "My CLI", kind: "cli", target: "foo" },
      { id: "c-2", name: "Site", kind: "web", target: "https://example.com" },
      { id: "c-4", name: "Shellish", kind: "cli", target: "" },
    ]);
  });

  it("paletteIdForCustom is stable", () => {
    expect(
      paletteIdForCustom({ id: "c-9", name: "X", kind: "cli", target: "x" })
    ).toBe("custom-c-9");
  });
});
