import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flash = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/window-chrome", () => ({ flashTaskbar: flash }));

import { watchRadarAttention } from "./radar-attention";
import { setWindowInFront } from "./window-focus";
import { useRadarStore } from "@/stores/radar-store";

const r = () => useRadarStore.getState();
let stop: () => void;

beforeEach(() => {
  useRadarStore.setState({ entries: {} });
  flash.mockClear();
  setWindowInFront(false);
  stop = watchRadarAttention();
});
afterEach(() => {
  stop();
  setWindowInFront(true);
});

describe("watchRadarAttention", () => {
  it("flashes for a question, an error and a finish raised while away", () => {
    r().report("a", "needs-you", "Proceed?", false);
    r().report("b", "error", "error: boom", false);
    r().report("c", "done", "Task", false);
    expect(flash.mock.calls).toEqual([[true], [true], [true]]);
  });

  it("stays still while Flow is in front", () => {
    setWindowInFront(true);
    r().report("a", "needs-you", "Proceed?", false);
    expect(flash).not.toHaveBeenCalled();
  });

  it("stays still for working and quiet", () => {
    r().report("a", "working", "", false);
    r().report("a", "quiet", "", false);
    expect(flash).not.toHaveBeenCalled();
  });

  it("does not flash for a question they saw before switching away", () => {
    setWindowInFront(true);
    r().report("a", "needs-you", "Proceed?", true);
    setWindowInFront(false);
    r().lookAway("a");
    expect(r().entries.a.attention).toBe(true);
    expect(flash).not.toHaveBeenCalled();
  });

  it("stops when the agent moves on by itself", () => {
    r().report("a", "needs-you", "Proceed?", false);
    r().report("a", "working", "", false);
    expect(flash.mock.calls).toEqual([[true], [false]]);
  });

  it("keeps flashing while another alert is still waiting", () => {
    r().report("a", "needs-you", "Proceed?", false);
    r().report("b", "error", "error: boom", false);
    r().report("a", "working", "", false);
    expect(flash.mock.calls).toEqual([[true], [true]]);
  });
});
