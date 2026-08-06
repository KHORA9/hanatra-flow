import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  startPerfSession,
  stopPerfSession,
  perfCount,
  perfTtv,
  installPerfProbe,
} from "./perf-probe";

/**
 * Drives the probe with a scripted sequence of frame deltas so the derived
 * statistics are checked against known input instead of whatever the test
 * machine happens to render.
 */
function runFrames(deltas: number[]): void {
  let clock = 0;
  const callbacks: FrameRequestCallback[] = [];

  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    callbacks.push(cb);
    return callbacks.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});

  startPerfSession("scripted");
  // First tick lands on the session's own t0, so its delta is dropped by design.
  for (const delta of deltas) {
    clock += delta;
    const cb = callbacks.shift();
    cb?.(clock);
  }
}

describe("perf probe", () => {
  beforeEach(() => {
    stopPerfSession();
  });

  afterEach(() => {
    stopPerfSession();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("returns null when stopped without a session", () => {
    expect(stopPerfSession()).toBeNull();
  });

  it("refuses to start a second overlapping session", () => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    expect(startPerfSession("first")).toBe(true);
    expect(startPerfSession("second")).toBe(false);
  });

  it("infers a 60Hz budget from steady 16.7ms frames", () => {
    runFrames(Array.from({ length: 120 }, () => 16.7));
    const report = stopPerfSession();
    expect(report?.estimatedHz).toBe(60);
    expect(report?.budgetMs).toBeCloseTo(16.67, 1);
    expect(report?.jank.count).toBe(0);
  });

  it("infers a 144Hz budget from fast frames", () => {
    runFrames(Array.from({ length: 200 }, () => 1000 / 144));
    expect(stopPerfSession()?.estimatedHz).toBe(144);
  });

  it("counts frames over 1.5x budget as jank and reports the worst", () => {
    // 96 good 60Hz frames plus 4 dropped ones.
    runFrames([...Array.from({ length: 96 }, () => 16.7), 40, 50, 33, 120]);
    const report = stopPerfSession();
    expect(report?.estimatedHz).toBe(60);
    expect(report?.jank.count).toBe(4);
    expect(report?.jank.worstMs).toBe(120);
    expect(report?.jank.pct).toBeGreaterThan(3);
    expect(report?.frameMs.max).toBe(120);
  });

  it("computes percentiles across the sample window", () => {
    runFrames(Array.from({ length: 100 }, (_, i) => i + 1));
    const report = stopPerfSession();
    // Deltas are 2..100 after the first sample is dropped.
    expect(report?.frames).toBe(99);
    expect(report?.frameMs.p50).toBeGreaterThan(45);
    expect(report?.frameMs.p50).toBeLessThan(55);
    expect(report?.frameMs.max).toBe(100);
  });

  it("buckets frames into the histogram", () => {
    runFrames([16, 16, 16, 30, 200]);
    const histogram = stopPerfSession()?.histogramMs ?? {};
    expect(histogram["<=17"]).toBe(2);
    expect(histogram["<=34"]).toBe(1);
    expect(histogram[">100"]).toBe(1);
  });

  it("ignores counter hits when no session is running", () => {
    perfCount("ipc.webviewSetBounds", 5);
    runFrames([16, 16]);
    expect(stopPerfSession()?.counters["ipc.webviewSetBounds"]).toBeUndefined();
  });

  it("records counters and derives per-second rates", () => {
    runFrames(Array.from({ length: 61 }, () => 16.7));
    perfCount("ipc.webviewSetBounds", 30);
    perfCount("pty.frameLive");
    const report = stopPerfSession();
    expect(report?.counters["ipc.webviewSetBounds"]).toBe(30);
    expect(report?.counters["pty.frameLive"]).toBe(1);
    // ~1s of frames, so the rate should be close to the raw count.
    expect(report?.rates["ipc.webviewSetBounds"]).toBeGreaterThan(20);
  });

  it("reports empty responsiveness sections when the observers are unavailable", () => {
    // jsdom has no long-animation-frame or event timing support, which is exactly
    // the degraded case the probe has to survive on older runtimes.
    runFrames([16, 16, 16]);
    const report = stopPerfSession();
    expect(report?.longAnimationFrames).toEqual({
      count: 0,
      maxMs: 0,
      maxBlockingMs: 0,
      totalStyleLayoutMs: 0,
    });
    expect(report?.input).toEqual({ count: 0, p95Ms: 0, maxMs: 0, slowestType: "" });
  });

  it("exposes the probe on window for the CDP harness", () => {
    installPerfProbe();
    const api = (window as unknown as { __HANATRA_PERF__?: { isActive: () => boolean } })
      .__HANATRA_PERF__;
    expect(api).toBeDefined();
    expect(api?.isActive()).toBe(false);
  });

  it("records time-to-visible samples and summarizes them on stop", () => {
    runFrames([16, 16, 16]);
    perfTtv("palette.open", 40);
    perfTtv("palette.open", 80);
    perfTtv("palette.open", 120);
    perfTtv("embed.create", 12);
    const report = stopPerfSession();
    expect(report?.ttv["palette.open"]).toMatchObject({ count: 3, p50: 80, max: 120 });
    expect(report?.ttv["embed.create"]).toMatchObject({ count: 1, p50: 12, max: 12 });
  });

  it("ignores ttv hits when no session is running", () => {
    perfTtv("palette.open", 999);
    runFrames([16, 16]);
    expect(stopPerfSession()?.ttv["palette.open"]).toBeUndefined();
  });
});
