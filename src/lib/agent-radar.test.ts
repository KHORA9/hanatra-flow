import { Terminal } from "@xterm/xterm";
import recordedMenu from "./fixtures/claude-permission-menu.json";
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

  it("spots a start-up menu without numbers (Claude Code trust screen)", () => {
    const raw = "\x1b[3G\u276f\x1b[5GNo, exit\r\n    Yes, I trust this folder\r\n\r\n  Enter\x1b[9Gto\x1b[12Gconfirm \u00b7 Esc to cancel";
    expect(classifyTail(raw, 2000).state).toBe("needs-you");
  });

  it("keeps words apart when the tool moves by column", () => {
    const v = classifyTail("Do you want to create\x1b[24Ghello.txt?\r\n \u276f 1. Yes", 2000);
    expect(v.detail).toBe("Do you want to create hello.txt?");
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

  // Byte shapes recorded from Claude Code 2.1.336 on 2026-12-04.
  const title = (t: string) => `\x1b]0;${t}\x1b\\`;

  it("reports an agent CLI finished when its title stops spinning", () => {
    const { clock, events, t } = setup();
    for (let i = 0; i < 5; i++) {
      t.feed(title(`${i % 2 ? "\u25d1" : "\u25d0"} Fix the build`));
      clock.advance(800);
    }
    t.feed("\u25cf All fixed.\r\n\u276f\u00a0\r\n? for shortcuts" + title("\u2733 Fix the build"));
    clock.advance(QUIET_MS + 1);
    expect(events[events.length - 1]).toEqual(["done", "Fix the build"]);
    // Typing at the idle input box is not another finished run.
    t.feed("h");
    clock.advance(QUIET_MS + 1);
    expect(events[events.length - 1]?.[0]).toBe("quiet");
  });

  it("an agent question is needs-you, then finished once it is answered", () => {
    const { clock, events, t } = setup();
    t.feed(title("\u25d0 Task"));
    clock.advance(800);
    t.feed(title("\u2733 Task") + "Do you want to proceed?\r\n \u276f 1. Yes\r\n   2. No");
    clock.advance(QUIET_MS + 1);
    expect(events[events.length - 1]?.[0]).toBe("needs-you");
    t.feed("\x1b[2J" + "\r\n".repeat(3) + Array.from({ length: 8 }, (_, i) => `result ${i}`).join("\r\n"));
    clock.advance(QUIET_MS + 1);
    expect(events[events.length - 1]).toEqual(["done", "Task"]);
  });

  it("still notices the finish when a big redraw follows the last title", () => {
    const { clock, events, t } = setup();
    t.feed(title("◐ Task"));
    clock.advance(800);
    t.feed(title("✳ Task"));
    for (let i = 0; i < 30; i++) t.feed("x".repeat(1000) + "\r\n");
    clock.advance(QUIET_MS * 2);
    expect(events[events.length - 1]).toEqual(["done", "Task"]);
  });

  it("sees the shell prompt after a redraw from column 1", () => {
    expect(classifyTail("progress 100%\x1b[1GD:\\HANATRA>", 8000).state).toBe("done");
  });

  it("does not call an agent finished while its title still spins, or before it ran", () => {
    const { clock, events, t } = setup();
    t.feed(title("\u2733 Claude Code") + "welcome");
    clock.advance(QUIET_MS + 1);
    expect(events[events.length - 1]?.[0]).toBe("quiet");
    t.feed(title("\u25d0 Task") + "thinking");
    clock.advance(QUIET_MS * 3);
    expect(events.map((e) => e[0])).not.toContain("done");
  });

  it("finds the permission menu in a recorded Claude Code 2.1.337 session", async () => {
    const term = new Terminal({ cols: 48, rows: 27, allowProposedApi: true });
    const written = () => new Promise<void>((done) => term.write("", done));
    const screen = () =>
      Array.from({ length: term.rows }, (_, y) =>
        term.buffer.active.getLine(term.buffer.active.baseY + y)?.translateToString(true) ?? ""
      );
    const clock = fakeClock();
    const events: string[] = [];
    let asked: ((lines: string[]) => void) | null = null;
    const t = new RadarTracker((s, d) => events.push(`${s} ${d}`.trim()), clock, (then) => { asked = then; });
    const dec = new TextDecoder();
    const settle = async () => {
      if (!asked) return;
      const then = asked;
      asked = null;
      await written();
      then(screen());
    };
    let now = 0;
    for (const [at, bytes] of recordedMenu as [number, string][]) {
      clock.advance(at - now);
      now = at;
      await settle();
      const text = dec.decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)), { stream: true });
      term.write(text);
      t.feed(text);
    }
    clock.advance(QUIET_MS * 2);
    await settle();
    expect(events[events.length - 1]).toBe("needs-you ❯ 1. Yes");
    expect(events).not.toContainEqual(expect.stringMatching(/^done/));

    // Answered: it works again, then comes to rest without a menu.
    t.feed(title("◐ Task"));
    expect(events[events.length - 1]).toBe("working");
    term.write("\x1b[2J\x1b[HAll set.");
    t.feed(title("✳ Task") + "\x1b[2J\x1b[HAll set.");
    clock.advance(QUIET_MS + 1);
    await settle();
    expect(events[events.length - 1]).toBe("done Task");
    term.dispose();
  });

  it("notices shell work again after Claude Code was left without a new title", () => {
    const clock = fakeClock();
    const events: string[] = [];
    let lines = ["❯", "? for shortcuts"];
    const t = new RadarTracker((s) => events.push(s), clock, (then) => then(lines));
    t.feed(title("✳ Claude Code"));
    clock.advance(QUIET_MS + 1);
    lines = ["Bye", "D:\\HANATRA>", ""];
    t.feed("Bye\r\nD:\\HANATRA>");
    clock.advance(QUIET_MS + 1);
    events.length = 0;
    for (let i = 0; i < 10; i++) {
      t.feed(`building ${i}\r\n`);
      clock.advance(500);
    }
    t.feed("D:\\HANATRA>");
    clock.advance(QUIET_MS + 1);
    expect(events).toEqual(["working", "done"]);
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
