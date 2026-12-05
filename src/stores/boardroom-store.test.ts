import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { answerLabel, newsLine, nextLine, parseSlide, sinceLastHere, type Slide } from "@/lib/boardroom";
import { readNotes } from "@/lib/project-windows";
import { AWAY_MS, OPENING, unpreparedAlerts, useBoardroomStore } from "@/stores/boardroom-store";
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
let projs: { name: string; folder: string }[] = [];
const board = () => useBoardroomStore.getState();

beforeEach(async () => {
  disk = [];
  projs = [];
  // Node's own localStorage is not the browser's; a plain one stands in.
  const mem = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  });
  useWorkspaceStore.setState({ panels: [], boardroomOpen: false });
  useRadarStore.setState({ entries: {} });
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { id: string; verdict: string; text: string }) => {
    if (cmd === "cmd_boardroom_list") return structuredClone(disk);
    if (cmd === "cmd_boardroom_projects") return structuredClone(projs);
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

describe("since you were last here", () => {
  const three = [
    { name: "ZERO MERIDIAN", folder: "D:/zm" },
    { name: "TENANT", folder: "D:/tenant" },
    { name: "HANATRA FLOW", folder: "D:/flow" },
  ];

  it("opens with it after a long time away, and goes straight to work after a short one", async () => {
    projs = three;
    disk = [raw("a", { project: "TENANT", created: Date.now() })];
    await board().refresh();
    board().open();
    expect(board().current).toBe(OPENING);
    board().goNext(OPENING);
    expect(board().current).toBe("a");
    board().close();
    board().open();
    expect(board().current).toBe("a");
    localStorage.setItem("boardroom-last-sitting", String(Date.now() - AWAY_MS - 1));
    board().open();
    expect(board().current).toBe(OPENING);
    await board().refresh(); // the opening slide is not a slide that can be taken back
    expect(board().current).toBe(OPENING);
  });

  it("tells each project's story in the director's order", () => {
    const s = (id: string, project: string, created: number, more: object = {}) => parseSlide(raw(id, { project, created, ...more }, more))!;
    const slides: Slide[] = [
      s("t1", "Tenant", 5, { title: "Old fight" }),
      s("t2", "TENANT", 20, { title: "New fight", next: "you play it" }),
      s("t3", "TENANT", 30, { title: "Hub", picture: "picture.png", answer: { verdict: "accept", text: "", at: 1 } }),
      s("f1", "HANATRA FLOW", 4, { title: "Bubble", answer: { verdict: "rework", text: "lower", at: 1 } }),
    ];
    const [zm, tenant, flow] = sinceLastHere(slides, three, 10);
    expect([zm.project.name, newsLine(zm), nextLine(zm)]).toEqual(["ZERO MERIDIAN", "Nothing presented here yet.", ""]);
    expect([newsLine(tenant), nextLine(tenant), tenant.picture?.id]).toEqual(["Hub (and 1 more)", "your answers (2)", "t3"]);
    expect([newsLine(flow), nextLine(flow)]).toEqual(["Nothing new. Last: Bubble", "rework: “lower”"]);
  });

  it("brings a project's windows back, without opening them twice", async () => {
    projs = three;
    useWorkspaceStore.getState().openPanel("terminal", { cmd: "claude", title: "Tenant work" });
    const panel = useWorkspaceStore.getState().panels[0];
    disk = [raw("a", { project: "TENANT", panel: panel.id, created: Date.now() })];
    await board().refresh();
    expect(readNotes().tenant).toMatchObject([{ panelId: panel.id, cmd: "claude", title: "Tenant work" }]);

    useWorkspaceStore.getState().closePanel(panel.id);
    board().reopen(three[1]);
    board().reopen(three[1]);
    const terms = useWorkspaceStore.getState().panels.filter((p) => p.type === "terminal");
    expect(terms.map((p) => p.meta)).toEqual([{ title: "Tenant work", cwd: "D:/tenant", cmd: "claude" }]);

    board().reopen(three[0]); // nothing remembered: one Claude in its folder, once
    board().reopen(three[0]);
    const zm = useWorkspaceStore.getState().panels.filter((p) => p.meta?.cwd === "D:/zm");
    expect(zm.map((p) => p.meta)).toEqual([{ title: "ZERO MERIDIAN", cwd: "D:/zm", cmd: "claude" }]);
  });

  it("never links a window through a slide from an earlier run, and keeps to four terminals", async () => {
    projs = three;
    for (let i = 0; i < 3; i++) useWorkspaceStore.getState().openPanel("terminal", { cmd: "claude", title: `t${i}` });
    const [first] = useWorkspaceStore.getState().panels;
    disk = [raw("old", { project: "TENANT", panel: first.id, created: 1 })];
    await board().refresh();
    expect(readNotes().tenant).toBeUndefined();

    board().reopen(three[0]); // fourth terminal: fits
    board().reopen(three[1]); // a fifth would not
    expect(useWorkspaceStore.getState().panels.filter((p) => p.type === "terminal")).toHaveLength(4);
  });
});
