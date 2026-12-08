import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const calls: { cmd: string; args?: unknown }[] = [];
let jobs: Record<string, unknown>[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, string>) => {
    calls.push({ cmd, args });
    if (cmd === "cmd_night_tonight") return { jobs, projects: ["HANATRA FLOW", "TENANT"], startHour: 1, maxJobs: 3, lockReady: true };
    if (cmd === "cmd_night_add") {
      const job = { id: "n1", project: args!.project, task: args!.task, done: args!.done, status: "waiting", createdAt: 0, summary: null, error: null, changedFiles: null, slideId: null, finishedAt: null };
      jobs = [job];
      return job;
    }
    return undefined;
  }),
}));

import { TonightPanelContent } from "./TonightPanel";

afterEach(() => {
  cleanup();
  calls.length = 0;
  jobs = [];
});

describe("Tonight panel", () => {
  it("adds a job for the chosen project and lists it as waiting", async () => {
    render(<TonightPanelContent />);
    await screen.findByText("No jobs yet. Add one above.");
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "TENANT" } });
    fireEvent.change(screen.getByLabelText("What should be done?"), { target: { value: "Add a test for saving." } });
    fireEvent.click(screen.getByRole("button", { name: /Add to tonight/ }));
    await screen.findByText("Add a test for saving.");
    expect(await screen.findByText(/Waiting for tonight/)).toBeTruthy();
    expect(calls.find((c) => c.cmd === "cmd_night_add")?.args).toEqual({ project: "TENANT", task: "Add a test for saving.", done: "" });
  });

  it("Start now is only offered when a job is waiting", async () => {
    render(<TonightPanelContent />);
    const start = await screen.findByRole("button", { name: "Start now" });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    jobs = [{ id: "n1", project: "TENANT", task: "t", done: "", status: "waiting", createdAt: 0, summary: null, error: null, changedFiles: null, slideId: null, finishedAt: null }];
    cleanup();
    render(<TonightPanelContent />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Start now" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Start now" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "cmd_night_start_now")).toBe(true));
  });
});
