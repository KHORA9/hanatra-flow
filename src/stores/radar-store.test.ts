import { describe, it, expect, beforeEach } from "vitest";
import { useRadarStore, pendingAlerts, jumpToNextAlert } from "./radar-store";
import { useWorkspaceStore } from "./workspace-store";

const r = () => useRadarStore.getState();

beforeEach(() => {
  useRadarStore.setState({ entries: {} });
});

describe("radar-store", () => {
  it("flags an alert only when the operator is not looking", () => {
    r().report("a", "needs-you", "Proceed? (y/n)", true);
    expect(r().entries.a.attention).toBe(false);
    r().report("b", "needs-you", "Proceed? (y/n)", false);
    expect(r().entries.b.attention).toBe(true);
  });

  it("clears a pending question when the agent moves on by itself", () => {
    r().report("a", "needs-you", "Allow? (y/n)", false);
    r().report("a", "working", "", false);
    expect(r().entries.a.attention).toBe(false);
  });

  it("keeps an error flagged (with its reason) after output resumes", () => {
    r().report("a", "error", "error: boom", false);
    r().report("a", "working", "", false);
    expect(r().entries.a).toMatchObject({ attention: true, state: "error", detail: "error: boom" });
  });

  it("acknowledge clears attention", () => {
    r().report("a", "done", "Session ended", false);
    r().acknowledge("a");
    expect(r().entries.a.attention).toBe(false);
  });

  it("re-flags a seen question left unanswered, but not a seen error or finish", () => {
    r().report("ask", "needs-you", "Proceed? (y/n)", true);
    r().report("err", "error", "error: boom", true);
    r().report("fin", "done", "Session ended", true);
    for (const id of ["ask", "err", "fin", "unknown"]) r().lookAway(id);
    expect(pendingAlerts(r().entries).map((a) => a.panelId)).toEqual(["ask"]);
  });

  it("does not re-flag a question that was answered before looking away", () => {
    r().report("ask", "needs-you", "Proceed? (y/n)", true);
    r().report("ask", "working", "", true);
    r().lookAway("ask");
    expect(pendingAlerts(r().entries)).toEqual([]);
  });

  it("orders alerts by urgency, then age", () => {
    r().report("done1", "done", "", false);
    r().report("err1", "error", "", false);
    r().report("ask1", "needs-you", "", false);
    expect(pendingAlerts(r().entries).map((a) => a.panelId)).toEqual(["ask1", "err1", "done1"]);
  });

  it("jumpToNextAlert restores + focuses the flagged panel and acknowledges it", () => {
    const ws = useWorkspaceStore.getState();
    ws.openPanel("terminal");
    ws.openPanel("chat");
    const term = useWorkspaceStore.getState().panels.find((p) => p.type === "terminal")!;
    useWorkspaceStore.getState().minimizePanel(term.id);
    r().report(term.id, "needs-you", "Continue? (y/n)", false);

    expect(jumpToNextAlert()).toBe(true);
    const after = useWorkspaceStore.getState();
    expect(after.activePanelId).toBe(term.id);
    expect(after.panels.find((p) => p.id === term.id)!.minimized).toBe(false);
    expect(r().entries[term.id].attention).toBe(false);
    expect(jumpToNextAlert()).toBe(false);
  });
});
