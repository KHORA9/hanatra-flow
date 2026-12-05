import { describe, it, expect, vi } from "vitest";
import { loadSettingsState, probeCliPaths } from "./settings-load";
import { BUILTIN_CLI_TOOLS } from "./tool-overrides";

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Counting stub that resolves only when all expected calls have started. */
function gateFetch() {
  const started: string[] = [];
  const gates: Record<string, ReturnType<typeof deferred<void>>> = {};
  const getSetting = vi.fn((key: string) => {
    started.push(key);
    const gate = gates[key] ?? (gates[key] = deferred<void>());
    return gate.promise.then(() => ({ value: key, is_set: true }));
  });
  return { getSetting, started, release: () => Object.values(gates).forEach((g) => g.resolve()) };
}

describe("loadSettingsState", () => {
  it("fires ALL settings loads in parallel (no serial await chain)", async () => {
    const { getSetting, started, release } = gateFetch();
    const pending = loadSettingsState({ getSetting });
    // Microtasks flush: every load must have STARTED (its fetch invoked)
    // while none have resolved yet — proves no request waits on a prior one.
    await Promise.resolve();
    await Promise.resolve();
    const expected = [
      "provider-key-openai",
      "provider-key-anthropic",
      "provider-key-deepseek",
      "terminal-cwd",
      "tool-overrides",
      "workspace-scenes",
      "workspace-presets",
      "workspace-rituals",
    ];
    for (const key of expected) {
      expect(getSetting).toHaveBeenCalledWith(key);
    }
    expect(started.length).toBe(expected.length);
    release();
    const result = await pending;
    expect(result.cwd).toBe("terminal-cwd");
    expect(result.providerKeys.openai.isSet).toBe(true);
  });

  it("survives individual load failures without failing the batch", async () => {
    const getSetting = vi.fn((key: string) => {
      if (key === "workspace-scenes") return Promise.reject(new Error("boom"));
      return Promise.resolve({ value: null, is_set: false });
    });
    const result = await loadSettingsState({ getSetting });
    expect(result.scenes).toEqual([]);
    expect(result.cwd).toBe("");
    expect(result.providerKeys.deepseek.isSet).toBe(false);
  });

  it("renders CLI rows from effective overrides", async () => {
    const getSetting = vi.fn((key: string) =>
      key === "tool-overrides"
        ? Promise.resolve({ value: JSON.stringify({ "b-claude": "claude-custom" }), is_set: true })
        : Promise.resolve({ value: null, is_set: false })
    );
    const result = await loadSettingsState({ getSetting });
    const claude = result.cliRows.find((r) => r.id === "b-claude");
    expect(claude?.cmd).toBe("claude-custom");
    const shell = result.cliRows.find((r) => r.id === "b-shell");
    expect(shell?.cmd).toBe("");
  });
});

describe("probeCliPaths", () => {
  it("runs every probe concurrently and maps found/missing/skipped", async () => {
    const which = vi.fn((bin: string) =>
      bin === "claude" ? Promise.resolve("C:\\bin\\claude.exe") : Promise.resolve(null)
    );
    const rows = BUILTIN_CLI_TOOLS.map((t) => ({ id: t.id, cmd: t.target }));
    const result = await probeCliPaths({ which }, rows);
    expect(result["b-claude"]).toBe("C:\\bin\\claude.exe");
    expect(result["b-codex"]).toBeNull();
    expect(result["b-shell"]).toBe("skipped"); // empty target -> skipped
    // Every CLI row (10) probed exactly once, none skipped early.
    const probed = rows.filter((r) => r.cmd).length;
    expect(probed).toBe(10);
    expect(which).toHaveBeenCalledTimes(10);
  });

  it("treats probe errors as missing without failing the batch", async () => {
    const which = vi.fn(() => Promise.reject(new Error("spawn failed")));
    const rows = [{ id: "x", cmd: "tool" }];
    const result = await probeCliPaths({ which }, rows);
    expect(result).toEqual({ x: null });
  });
});
