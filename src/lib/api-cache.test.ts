import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cachedGetSetting, invalidateCachedSetting } from "./api";

// api.ts's cache is module-level and private; exercise it through the public
// functions with vi.mock on fetch to control timing.
const fetchMock = vi.fn();

// The api module gates on __TAURI_INTERNALS__ to mint the session token; fake
// it and serve the token via a stubbed invoke so requests can flow.
beforeEach(() => {
  fetchMock.mockReset();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: vi.fn(async (cmd: string) => {
      if (cmd === "cmd_api_token") return "test-token";
      if (cmd === "cmd_api_port") return 19474;
      throw new Error(`unexpected invoke ${cmd}`);
    }),
    transformCallback: vi.fn(),
  };
  // Simulate a healthy backend answering settings.
  fetchMock.mockImplementation(async (url: RequestInfo | URL) => {
    const u = String(url);
    const key = decodeURIComponent(u.split("/").pop() ?? "");
    return {
      ok: true,
      status: 200,
      json: async () => ({ key, value: `value:${key}`, secret: false, is_set: true }),
    } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  // Fresh cache per test.
  invalidateCachedSetting("a");
  invalidateCachedSetting("b");
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("cachedGetSetting", () => {
  it("caches within the TTL window (one fetch for repeated reads)", async () => {
    const a1 = await cachedGetSetting("a");
    const a2 = await cachedGetSetting("a");
    expect(a1.value).toBe("value:a");
    expect(a2.value).toBe("value:a");
    // Two reads, one underlying fetch (plus auth/api base plumbing).
    const fetches = fetchMock.mock.calls.filter((call) => String(call[0]).includes("/settings/"));
    expect(fetches.length).toBe(1);
  });

  it("re-fetches after the TTL expires (external writes become visible)", async () => {
    await cachedGetSetting("b");
    // Advance past the 5s TTL, then mutate the backing store so a re-fetch
    // would return a different value.
    vi.useFakeTimers();
    vi.advanceTimersByTime(6000);
    fetchMock.mockImplementationOnce(async (url: RequestInfo | URL) => {
      const u = String(url);
      const key = decodeURIComponent(u.split("/").pop() ?? "");
      return {
        ok: true,
        status: 200,
        json: async () => ({ key, value: `fresh:${key}`, secret: false, is_set: true }),
      } as Response;
    });
    const fresh = await cachedGetSetting("b");
    expect(fresh.value).toBe("fresh:b");
    vi.useRealTimers();
  });

  it("invalidateCachedSetting forces a re-fetch immediately", async () => {
    await cachedGetSetting("a");
    invalidateCachedSetting("a");
    const again = await cachedGetSetting("a");
    expect(again.value).toBe("value:a");
    const fetches = fetchMock.mock.calls.filter((call) => String(call[0]).includes("/settings/"));
    expect(fetches.length).toBe(2);
  });
});
