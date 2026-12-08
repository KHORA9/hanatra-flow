import { describe, expect, it, vi } from "vitest";
import { registerTerminalInput, writeToTerminal } from "./terminal-input";

describe("terminal input registry", () => {
  it("sends text to the registered area only", () => {
    const one = vi.fn(() => true);
    const two = vi.fn(() => true);
    const offOne = registerTerminalInput("area-1", one);
    registerTerminalInput("area-2", two);

    expect(writeToTerminal("area-1", "review notes")).toBe(true);
    expect(one).toHaveBeenCalledWith("review notes");
    expect(two).not.toHaveBeenCalled();

    offOne();
    expect(writeToTerminal("area-1", "again")).toBe(false);
  });

  it("flattens line breaks so the batch is never submitted", () => {
    const sink = vi.fn(() => true);
    registerTerminalInput("lines", sink);
    writeToTerminal("lines", "Review notes:\n- one\r\n- two");
    expect(sink).toHaveBeenCalledWith("Review notes: - one - two");
  });

  it("reports false when a sink cannot write", () => {
    registerTerminalInput("closed", () => false);
    expect(writeToTerminal("closed", "x")).toBe(false);
    expect(writeToTerminal("missing", "x")).toBe(false);
  });
});
