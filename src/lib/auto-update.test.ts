import { describe, expect, it, vi } from "vitest";
import { noteIfUpdated, startAutoUpdate, type UpdateDeps, type UpdateState } from "./auto-update";
import { updateWord } from "@/stores/update-store";

const deps = (installed: boolean, found: boolean) => {
  let beforeClose: () => Promise<void> = async () => {};
  const states: UpdateState[] = [];
  let restart: (() => void) | null = null;
  const pending = {
    version: "0.3.2",
    download: vi.fn(async (onProgress: (f: number | null) => void) => {
      onProgress(0.5);
      onProgress(1);
    }),
    install: vi.fn(async () => {}),
  };
  const d: UpdateDeps = {
    installed: async () => installed,
    find: vi.fn(async () => (found ? pending : null)),
    onClose: (fn) => {
      beforeClose = fn;
    },
    every: vi.fn(),
    report: (s, r) => {
      states.push(s);
      restart = r;
    },
    showCard: vi.fn(async () => {}),
  };
  return { d, pending, states, restart: () => restart, close: () => beforeClose() };
};

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("automatic updates", () => {
  it("downloads quietly showing progress, and installs when Flow closes, on the small card", async () => {
    const { d, pending, states, close } = deps(true, true);
    expect(await startAutoUpdate(d)).toBe("ready");
    expect(states.map((s) => `${s.phase} ${s.progress}`)).toEqual([
      "downloading null",
      "downloading 0.5",
      "downloading 1",
      "ready 1",
    ]);
    expect(pending.install).not.toHaveBeenCalled();
    await close();
    expect(d.showCard).toHaveBeenCalledOnce();
    expect(states[states.length - 1]?.phase).toBe("installing");
    expect(pending.install).toHaveBeenCalledOnce();
  });

  it("Restart now installs at once, only once", async () => {
    const { d, pending, restart, close } = deps(true, true);
    await startAutoUpdate(d);
    restart()?.();
    await tick();
    expect(pending.install).toHaveBeenCalledOnce();
    await close();
    expect(pending.install).toHaveBeenCalledOnce();
  });

  it("a failed install goes back to Ready", async () => {
    const { d, pending, states, restart } = deps(true, true);
    pending.install.mockRejectedValueOnce(new Error("no"));
    await startAutoUpdate(d);
    restart()?.();
    await tick();
    expect(states[states.length - 1]?.phase).toBe("ready");
    expect(restart()).not.toBeNull();
  });

  it("closed mid-download, finishes the download and then installs", async () => {
    let finish: () => void = () => {};
    const { d, pending, close } = deps(true, true);
    pending.download.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    d.wait = () => new Promise(() => {}); // the time limit never runs out here
    void startAutoUpdate(d);
    await tick(); // the download has started
    const closing = close();
    await tick();
    expect(d.showCard).toHaveBeenCalledOnce();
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
    await tick();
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
    expect(none.d.showCard).not.toHaveBeenCalled();
    expect(none.pending.install).not.toHaveBeenCalled();
    expect(none.states).toEqual([]);
  });
});

describe("after an update", () => {
  const storage = (v: string | null) => {
    let value = v;
    return { getItem: () => value, setItem: (_k: string, x: string) => void (value = x), value: () => value };
  };

  it("says 'Updated to x' for a few seconds, once", async () => {
    const s = storage("0.3.1");
    const seen: UpdateState[] = [];
    const later: (() => void)[] = [];
    expect(await noteIfUpdated(async () => "0.3.2", s, (x) => seen.push(x), (fn) => later.push(fn))).toBe(true);
    expect(seen[0]).toMatchObject({ phase: "updated", version: "0.3.2" });
    later[0]();
    expect(seen[1].phase).toBe("idle");
    expect(s.value()).toBe("0.3.2");
    expect(await noteIfUpdated(async () => "0.3.2", s, () => {}, () => {})).toBe(false);
  });

  it("says nothing on the first start, or when the version didn't change", async () => {
    const seen: UpdateState[] = [];
    const first = storage(null);
    expect(await noteIfUpdated(async () => "0.3.1", first, (x) => seen.push(x), () => {})).toBe(false);
    expect(first.value()).toBe("0.3.1");
    expect(await noteIfUpdated(async () => "0.3.1", storage("0.3.1"), (x) => seen.push(x), () => {})).toBe(false);
    expect(seen).toEqual([]);
  });

  it("puts it in one word", () => {
    expect(updateWord("downloading", 0.423, "0.3.2")).toBe("Updating 42%");
    expect(updateWord("downloading", null, "0.3.2")).toBe("Updating");
    expect(updateWord("ready", 1, "0.3.2")).toBe("Ready");
    expect(updateWord("updated", null, "0.3.2")).toBe("Updated to 0.3.2");
  });
});
