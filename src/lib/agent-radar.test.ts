import { describe, it, expect } from "vitest";
import {
  classifyTail,
  stripAnsi,
  RadarTracker,
  QUIET_MS,
  type RadarState,
} from "./agent-radar";

function fakeClock() {
  let t = 1_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  return {
    now: () => t,
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clearTimeout: (h: unknown) => {
      const i = timers.findIndex((x) => x.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        t = next.at;
        next.fn();
      }
      t = end;
    },
  };
}

describe("stripAnsi", () => {
  it("removes colour codes and turns cursor-forward into spaces", () => {
    expect(stripAnsi("\x1b[31mred\x1b[0m")).toBe("red");
    expect(stripAnsi("Do\x1b[1Cyou\x1b[2Cwant")).toBe("Do you  want");
  });
  it("drops OSC titles and treats bare CR as a new line", () => {
    expect(stripAnsi("\x1b]0;title\x07hi")).toBe("hi");
    expect(stripAnsi("10%\r20%")).toBe("10%\n20%");
  });
});

describe("classifyTail", () => {
  it("never leaves a tab in the detail (the UI joins fields with tabs)", () => {
    const v = classifyTail("error: boom\tat line 3\n", 100);
    expect(v).toEqual({ state: "error", detail: "error: boom at line 3" });
  });

  it("spots a y/n question", () => {
    const v = classifyTail("Installing deps\nOverwrite config.json? (y/n) ", 5000);
    expect(v.state).toBe("needs-you");
    expect(v.detail).toContain("Overwrite");
  });

  it("spots a numbered choice menu with a cursor (Claude Code style)", () => {
    const raw =
      "Do you want to make this edit to App.tsx?\n\x1b[36m❯ 1. Yes\x1b[0m\n  2. Yes, and don't ask again\n  3. No";
    expect(classifyTail(raw, 2000).state).toBe("needs-you");
  });

  it("spots errors", () => {
    expect(classifyTail("compiling\nerror[E0308]: mismatched types\n", 4000).state).toBe("error");
    expect(classifyTail("Traceback (most recent call last):\n  File x", 100).state).toBe("error");
    expect(classifyTail("'foo' is not recognized as an internal or external command,", 10).state).toBe("error");
  });

  it("does not cry wolf on '0 errors' style summaries", () => {
    expect(classifyTail("Build finished: 0 errors, 0 warnings\n", 9000).state).toBe("quiet");
  });

  it("reports a long shell command returning to the prompt as finished", () => {
    expect(classifyTail("line 1\nline 2\nD:\\HANATRA>", 8000).state).toBe("done");
  });

  it("ignores a quick command at the shell prompt (typing echo)", () => {
    expect(classifyTail("dir\nD:\\HANATRA>", 400).state).toBe("quiet");
  });

  it("does not treat a question already answered above the prompt as pending", () => {
    expect(classifyTail("Continue? (y/n) y\ndone\nD:\\HANATRA>", 100).state).toBe("quiet");
  });

  it("needs-you outranks an earlier error", () => {
    const raw = "error: lint failed\nRetry the build? (y/n)";
    expect(classifyTail(raw, 5000).state).toBe("needs-you");
  });
});

describe("RadarTracker", () => {
  function setup() {
    const clock = fakeClock();
    const events: [RadarState, string][] = [];
    const t = new RadarTracker((s, d) => events.push([s, d]), clock);
    return { clock, events, t };
  }

  it("goes working on output, then judges once quiet", () => {
    const { clock, events, t } = setup();
    t.feed("thinking...\n");
    expect(events[events.length - 1]?.[0]).toBe("working");
    clock.advance(QUIET_MS - 1);
    expect(events.length).toBe(1);
    t.feed("Proceed with the migration? (y/n) ");
    clock.advance(QUIET_MS + 5);
    expect(events[events.length - 1]?.[0]).toBe("needs-you");
  });

  it("does not judge while output keeps streaming", () => {
    const { clock, events, t } = setup();
    for (let i = 0; i < 50; i++) {
      t.feed(`line ${i}\n`);
      clock.advance(100);
    }
    expect(events.map((e) => e[0])).toEqual(["working"]);
  });

  it("returns to working when the agent resumes after a question", () => {
    const { clock, events, t } = setup();
    t.feed("Allow write? (y/n)");
    clock.advance(QUIET_MS + 1);
    t.feed("writing file...\n");
    expect(events.map((e) => e[0])).toEqual(["working", "needs-you", "working"]);
  });

  it("emits done when the session closes, and nothing afterwards", () => {
    const { clock, events, t } = setup();
    t.feed("bye\n");
    t.close();
    t.feed("late\n");
    clock.advance(QUIET_MS * 3);
    expect(events.map((e) => e[0])).toEqual(["working", "done"]);
  });
});
