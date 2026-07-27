/**
 * Loopback API helpers for CDP smokes.
 *
 * After connecting to a Flow page, call `bindSessionFromPage(page)` once.
 * All subsequent Node-side fetches use the per-process session token.
 */
import { authHeaders, fetchSessionToken } from "./session-token.mjs";

let sessionToken = null;

export { authHeaders, fetchSessionToken };

export async function bindSessionFromPage(page) {
  sessionToken = await fetchSessionToken(page);
  return sessionToken;
}

export function currentSessionToken() {
  if (!sessionToken) {
    throw new Error("loopback API: call bindSessionFromPage(page) before fetch");
  }
  return sessionToken;
}

export async function getSetting(apiBase, key) {
  const r = await fetch(`${apiBase}/settings/${encodeURIComponent(key)}`, {
    headers: authHeaders(currentSessionToken()),
  });
  if (!r.ok) throw new Error(`GET settings/${key} ${r.status}`);
  return (await r.json()).value;
}

export async function saveSetting(apiBase, key, value) {
  const r = await fetch(`${apiBase}/settings`, {
    method: "POST",
    headers: authHeaders(currentSessionToken()),
    body: JSON.stringify({ key, value }),
  });
  if (!r.ok) throw new Error(`POST settings ${r.status}`);
}

/** Poll authenticated /health until ok or timeout. */
export async function waitForHealth(apiBase, ms = 20000, label = "Flow API") {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`${apiBase}/health`, {
        headers: authHeaders(currentSessionToken()),
      });
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} not ready after ${ms}ms`);
}
