import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ writes: [] as string[], sockets: [] as any[] }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    textarea = document.createElement("textarea");
    loadAddon() {}
    open() {}
    onData() {}
    focus() {}
    blur() {}
    dispose() {}
    write(t: string) {
      h.writes.push(t);
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@/lib/api", () => ({
  api: { getSetting: async () => null },
  sessionTokenQuery: async () => "token=t",
  wsBase: async () => "ws://test",
}));

import { TerminalPanelContent } from "./TerminalPanel";
import { useRadarStore } from "@/stores/radar-store";

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  onopen?: () => void;
  onmessage?: (e: { data: ArrayBuffer }) => void;
  onclose?: () => void;
  constructor() {
    h.sockets.push(this);
  }
  send() {}
  close() {}
  print(text: string) {
    const b = new TextEncoder().encode(text);
    this.onmessage?.({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer });
  }
}

let focused = true;
const setFocus = (on: boolean) =>
  act(() => {
    focused = on;
    window.dispatchEvent(new Event(on ? "focus" : "blur"));
  });
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const attention = () => useRadarStore.getState().entries.p1?.attention;

async function mount(props: Partial<Parameters<typeof TerminalPanelContent>[0]> = {}) {
  const view = render(<TerminalPanelContent cmd="tool" panelId="p1" {...props} />);
  await tick(0);
  return { view, socket: h.sockets[0] as FakeSocket };
}

beforeEach(() => {
  vi.useFakeTimers();
  h.writes.length = 0;
  h.sockets.length = 0;
  focused = true;
  useRadarStore.setState({ entries: {} });
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TerminalPanelContent", () => {
  it("clears Starting… for a fast tool that prints once and waits", async () => {
    const { socket } = await mount();
    act(() => socket.print("ready"));
    expect(screen.queryByText(/Starting tool/)).not.toBeNull();
    await tick(1600);
    expect(screen.queryByText(/Starting tool/)).toBeNull();
  });

  it("keeps Starting… up while a slow tool has only sent setup codes", async () => {
    const { socket } = await mount();
    act(() => socket.print("\x1b[?1049h\x1b[2J\x1b[H"));
    await tick(5000);
    expect(screen.queryByText(/Starting tool/)).not.toBeNull();
    act(() => socket.print("hello"));
    expect(screen.queryByText(/Starting tool/)).toBeNull();
  });

  it("clears Starting… when the session ends", async () => {
    const { socket } = await mount();
    act(() => socket.onclose?.());
    expect(screen.queryByText(/Starting tool/)).toBeNull();
  });

  it("prints a hidden terminal's backlog before [session ended]", async () => {
    const { socket } = await mount({ ghosted: true, seen: false });
    act(() => socket.print("last words"));
    act(() => socket.onclose?.());
    const out = h.writes.join("");
    expect(out).toContain("last words");
    expect(out.indexOf("last words")).toBeLessThan(out.indexOf("[session ended]"));
  });

  it("flags a question asked while the operator is in another app, until they return", async () => {
    const { socket } = await mount();
    setFocus(false);
    act(() => socket.print("Proceed? (y/n) "));
    await tick(1000);
    expect(attention()).toBe(true);
    setFocus(true);
    expect(attention()).toBe(false);
  });

  it("re-flags a question they saw but left unanswered", async () => {
    const { view, socket } = await mount();
    act(() => socket.print("Proceed? (y/n) "));
    await tick(1000);
    expect(attention()).toBe(false);
    view.rerender(<TerminalPanelContent cmd="tool" panelId="p1" seen={false} />);
    expect(attention()).toBe(true);
  });
});
