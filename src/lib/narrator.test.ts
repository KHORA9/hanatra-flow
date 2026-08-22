import { describe, it, expect, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  narratorFetch,
  getNarratorFeed,
  getNarratorScoreboard,
  getPortfolio,
  postOperatorNote,
} from "./narrator";

describe("narrator lib", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
  });

  it("narratorFetch proxies via cmd_narrator_fetch", async () => {
    invokeMock.mockResolvedValue('{"ok":true}');
    const out = await narratorFetch("/health");
    expect(out).toBe('{"ok":true}');
    expect(invokeMock).toHaveBeenCalledWith("cmd_narrator_fetch", {
      path: "/health",
    });
  });

  it("getNarratorFeed returns the lines array", async () => {
    invokeMock.mockResolvedValue(
      JSON.stringify({
        lines: [
          { ts: "2026-08-22 14:00:00", kind: "event", type: "x", text: "hello" },
        ],
      })
    );
    const lines = await getNarratorFeed();
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("hello");
  });

  it("getNarratorFeed tolerates a malformed payload", async () => {
    invokeMock.mockResolvedValue(JSON.stringify({ nope: true }));
    expect(await getNarratorFeed()).toEqual([]);
  });

  it("getNarratorScoreboard parses the scoreboard object", async () => {
    invokeMock.mockResolvedValue(
      JSON.stringify({ backend_up: true, brain: "qwen3.8-27b@iq2_m" })
    );
    const sb = await getNarratorScoreboard();
    expect(sb.backend_up).toBe(true);
    expect(sb.brain).toContain("iq2_m");
  });

  it("getPortfolio returns the projects array", async () => {
    invokeMock.mockResolvedValue(
      JSON.stringify({
        projects: [
          {
            project: "Human-Layer",
            status: "Active",
            open_tasks: 1,
            blockers: 0,
            last_updated: "2026-08-21",
          },
        ],
      })
    );
    const projects = await getPortfolio();
    expect(projects).toHaveLength(1);
    expect(projects[0].project).toBe("Human-Layer");
    expect(projects[0].status).toBe("Active");
  });

  it("getPortfolio tolerates a malformed payload", async () => {
    invokeMock.mockResolvedValue(JSON.stringify({ nope: true }));
    expect(await getPortfolio()).toEqual([]);
  });

  it("surfaces narrator errors (unreachable) as rejections", async () => {
    invokeMock.mockRejectedValue("narrator unreachable: timeout");
    await expect(getNarratorFeed()).rejects.toContain("unreachable");
  });

  it("postOperatorNote routes through cmd_narrator_post_note", async () => {
    invokeMock.mockResolvedValue('{"ok":true}');
    await postOperatorNote("steer left");
    expect(invokeMock).toHaveBeenCalledWith("cmd_narrator_post_note", {
      text: "steer left",
    });
  });

  it("postOperatorNote propagates failures", async () => {
    invokeMock.mockRejectedValue("narrator /note -> 503");
    await expect(postOperatorNote("x")).rejects.toContain("503");
  });
});
