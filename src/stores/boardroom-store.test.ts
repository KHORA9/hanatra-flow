import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { answerLabel, parseSlide } from "@/lib/boardroom";
import { unpreparedAlerts, useBoardroomStore } from "@/stores/boardroom-store";
import { useRadarStore } from "@/stores/radar-store";
import { useWorkspaceStore } from "@/stores/workspace-store";

const raw = (id: string, slide: object = {}, rest: object = {}) => ({
  id,
  slide: { project: id.toUpperCase(), kind: "done", title: "It works", created: 1, checked: { state: "no" }, ...slide },
  answer: null,
  received: false,
  listening: true,
  ...rest,
});
const decision = { kind: "decision", options: [{ name: "A" }, { name: "B", recommended: true }] };

let disk: ReturnType<typeof raw>[] = [];
const board = () => useBoardroomStore.getState();

beforeEach(async () => {
  disk = [];
  useWorkspaceStore.setState({ panels: [], boardroomOpen: false });
  useRadarStore.setState({ entries: {} });
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { id: string; verdict: string; text: string }) => {
    if (cmd === "cmd_boardroom_list") return structuredClone(disk);
    const s = disk.find((x) => x.id === args.id)!;
    if (cmd === "cmd_boardroom_answer") s.answer = { verdict: args.verdict, text: args.text, at: 1 } as never;
    if (cmd === "cmd_boardroom_undo") {
      if (s.received) return false;
      s.answer = null;
      return true;
    }
  });
  await board().refresh();
  useBoardroomStore.setState({ order: [], unprepared: [], later: [], current: null, lastAnswered: null });
});

describe("parseSlide", () => {
  it("never shows 'checked' without a named checker", () => {
    expect(parseSlide(raw("a", { checked: { state: "yes" } }))!.checked.state).toBe("no");
    expect(parseSlide(raw("a", { checked: { state: "yes", by: "a second agent" } }))!.checked.state).toBe("yes");
  });

  it("drops unusable slides instead of crashing", () => {
    for (const bad of [null, {}, { id: "a" }, raw("a", { title: "" }), raw("a", { kind: "x" }), raw("a", { kind: "decision", options: [null, 3] })]) {
      expect(parseSlide(bad)).toBeNull();
    }
  });
});

describe("boardroom queue", () => {
  it("puts decisions first, then the oldest work", async () => {
    disk = [raw("new", { created: 9 }), raw("old", { created: 2 }), raw("ask", { ...decision, created: 5 })];
    await board().refresh();
    board().open();
    expect(board().order).toEqual(["ask", "old", "new"]);
    expect(board().current).toBe("ask");
  });

  it("walks past answered and put-aside slides to the recap", async () => {
    disk = [raw("a", { created: 1 }), raw("b", { created: 2 }), raw("c", { created: 3 })];
    await board().refresh();
    board().open();
    board().putAside("b");
    await board().answer("c", "accept", "");
    board().goNext("a");
    expect(board().current).toBeNull();
  });

  it("undoes the last answer, but not one the agent already has", async () => {
    disk = [raw("a")];
    await board().refresh();
    board().open();
    await board().answer("a", "rework", "bigger");
    expect(answerLabel(board().slides[0])).toBe("Rework: “bigger”");
    expect(await board().undo()).toBe(true);
    expect(board().slides[0].answer).toBeNull();
    await board().answer("a", "accept", "");
    disk[0].received = true;
    expect(await board().undo()).toBe(false);
    expect(board().slides[0].answer).not.toBeNull();
  });

  it("moves on when the slide on stage is taken back, and lets late arrivals join", async () => {
    disk = [raw("a", { created: 1 }), raw("b", { created: 2 })];
    await board().refresh();
    board().open();
    disk = [disk[1], raw("c", { created: 3 })];
    await board().refresh();
    expect(board().current).toBe("b");
    expect(board().order).toEqual(["b", "c"]);
  });

  it("counts a terminal with a waiting slide once, and clears its alert when judged", async () => {
    useRadarStore.getState().report("p1", "done", "", false);
    useRadarStore.getState().report("p2", "needs-you", "", false);
    disk = [raw("a", { panel: "p1" })];
    await board().refresh();
    const alerts = () => unpreparedAlerts(board().slides, useRadarStore.getState().entries).map((a) => a.panelId);
    expect(alerts()).toEqual(["p2"]);
    await board().answer("a", "accept", "");
    expect(alerts()).toEqual(["p2"]);
  });
});
