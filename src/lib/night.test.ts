import { describe, expect, it } from "vitest";
import { openJobs, startTime, statusLabel, type NightJob } from "./night";

const job = (status: NightJob["status"], extra: Partial<NightJob> = {}): NightJob => ({
  id: "j", project: "HANATRA FLOW", task: "t", done: "", status, createdAt: 0,
  summary: null, error: null, changedFiles: null, slideId: null, finishedAt: null, ...extra,
});

describe("Tonight wording", () => {
  it("says every state in plain words", () => {
    expect(statusLabel(job("waiting")).text).toBe("Waiting for tonight");
    expect(statusLabel(job("running")).text).toBe("Working on it");
    expect(statusLabel(job("ready")).text).toContain("Boardroom");
    expect(statusLabel(job("failed")).text).toBe("Couldn't start");
    expect(statusLabel(job("failed", { slideId: "s" })).text).toContain("Boardroom");
  });
  it("counts only jobs not yet finished toward the limit", () => {
    expect(openJobs([job("waiting"), job("running"), job("ready"), job("kept")])).toBe(2);
  });
  it("shows the start hour as a clock time", () => {
    expect(startTime(1)).toBe("01:00");
  });
});
