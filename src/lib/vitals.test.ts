import { describe, expect, it } from "vitest";
import { agentNames, hoursText, workPerMinute, agoLong, agoShort, compact, projectNext, shortName } from "./vitals";
import type { ProjectNews, Slide } from "./boardroom";

describe("left bar wording", () => {
  it("shortens project names to fit the slim bar", () => {
    expect(shortName("ZERO MERIDIAN")).toBe("ZM");
    expect(shortName("TENANT")).toBe("TEN");
    expect(shortName("HANATRA FLOW")).toBe("HF");
  });

  it("says how long ago, short and long", () => {
    const now = 10 * 86_400_000;
    expect(agoShort(null, now)).toBe("–");
    expect(agoShort(now - 20_000, now)).toBe("now");
    expect(agoShort(now - 12 * 60_000, now)).toBe("12m");
    expect(agoShort(now - 3 * 3_600_000, now)).toBe("3h");
    expect(agoShort(now - 2 * 86_400_000, now)).toBe("2d");
    expect(agoLong(now - 12 * 60_000, now)).toBe("12 min ago");
    expect(agoLong(now - 3_600_000, now)).toBe("an hour ago");
    expect(agoLong(now - 86_400_000, now)).toBe("yesterday");
  });

  it("writes big numbers compactly", () => {
    expect(compact(8_012_345)).toBe("8.0M");
    expect(compact(650_400)).toBe("650K");
    expect(compact(900)).toBe("900");
  });

  it("names agents by their window titles", () => {
    expect(agentNames(["p1", "outside", "gone1", "gone2"], { p1: "Studio ZM" })).toEqual([
      "Studio ZM",
      "one outside Flow",
      "2 closed windows",
    ]);
  });
});

describe("what's next for a project", () => {
  const slide = (over: Partial<Slide>): Slide => ({
    id: "x", project: "TENANT", kind: "done", title: "t", points: [], checked: { state: "no" },
    options: [], created: 1, answer: null, received: false, listening: false, ...over,
  });
  const news = (waiting = 0): ProjectNews => ({ project: { name: "TENANT", folder: "D:/t" }, fresh: 0, waiting });
  it("skips Flow's own slides for the newest one an agent made", () => {
    const slides = [
      slide({ created: 1, next: "Sound pass", answer: { verdict: "accept", text: "", at: 1 } }),
      slide({ created: 2, next: "Rework asks the next agent to explain", points: ["Flow made this slide. The last agent working there made none."] }),
      slide({ created: 3, project: "ZERO MERIDIAN", next: "Other project" }),
    ];
    expect(projectNext(news(), slides)).toBe("Sound pass");
    expect(projectNext(news(2), slides)).toBe("your answers (2)");
    expect(projectNext(news(), [])).toBe("");
  });
});

describe("night-shift measure", () => {
  const week = { agentHours: 100, activeMinutes: 600, todayAgentHours: 4, todayActiveMinutes: 90, measuringSince: "2026-12-08" };
  it("is agent minutes per active minute", () => {
    expect(workPerMinute(week)).toBe(10);
  });
  it("stays blank until there is an hour of active time", () => {
    expect(workPerMinute({ ...week, activeMinutes: 59 })).toBeNull();
    expect(workPerMinute(null)).toBeNull();
  });
  it("writes hours plainly", () => {
    expect(hoursText(0.5)).toBe("30 min");
    expect(hoursText(3.25)).toBe("3.3 h");
    expect(hoursText(103.9)).toBe("104 h");
  });
});
