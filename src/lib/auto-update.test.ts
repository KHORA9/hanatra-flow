import { describe, expect, it, vi } from "vitest";
import { startAutoUpdate, type UpdateDeps } from "./auto-update";

const deps = (installed: boolean, found: boolean) => {
  let beforeClose: () => Promise<void> = async () => {};
  const pending = { download: vi.fn(async () => {}), install: vi.fn(async () => {}) };
  const d: UpdateDeps = {
    installed: async () => installed,
    find: vi.fn(async () => (found ? pending : null)),
    onClose: (fn) => {
      beforeClose = fn;
    },
    every: vi.fn(),
  };
  return { d, pending, close: () => beforeClose() };
};

describe("automatic updates", () => {
  it("downloads quietly and installs only when Flow closes", async () => {
    const { d, pending, close } = deps(true, true);
    expect(await startAutoUpdate(d)).toBe("ready");
    expect(pending.download).toHaveBeenCalledOnce();
    expect(pending.install).not.toHaveBeenCalled();
    await close();
    expect(pending.install).toHaveBeenCalledOnce();
  });

  it("closed mid-download, finishes the download and then installs", async () => {
    let finish: () => void = () => {};
    const { d, pending, close } = deps(true, true);
    pending.download.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    d.wait = () => new Promise(() => {}); // the time limit never runs out here
    void startAutoUpdate(d);
    await new Promise((r) => setTimeout(r, 0)); // the download has started
    const closing = close();
    expect(pending.install).not.toHaveBeenCalled();
    finish();
    await closing;
    expect(pending.install).toHaveBeenCalledOnce();
  });

  it("gives up waiting for a download that never ends", async () => {
    const { d, pending, close } = deps(true, true);
    pending.download.mockImplementation(() => new Promise<void>(() => {}));
    d.wait = async () => {};
    void startAutoUpdate(d);
    await new Promise((r) => setTimeout(r, 0)); // the download has started
    await close();
    expect(pending.install).not.toHaveBeenCalled();
  });

  it("leaves a copy run from source alone, and closes normally without an update", async () => {
    const src = deps(false, true);
    expect(await startAutoUpdate(src.d)).toBe("skipped");
    expect(src.d.find).not.toHaveBeenCalled();
    const none = deps(true, false);
    expect(await startAutoUpdate(none.d)).toBe("none");
    await none.close();
    expect(none.pending.install).not.toHaveBeenCalled();
  });
});
