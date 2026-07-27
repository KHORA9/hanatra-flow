/**
 * Fetch the loopback session token from a live Flow page over CDP.
 * The token is only exposed via Tauri IPC — never over HTTP.
 *
 * Uses `__TAURI_INTERNALS__.invoke` because dynamic `import("@tauri-apps/api/core")`
 * is not resolvable inside a packaged webview (bare specifier).
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<string>}
 */
export async function fetchSessionToken(page) {
  const token = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke !== "function") {
      throw new Error("__TAURI_INTERNALS__.invoke missing");
    }
    return invoke("cmd_api_token");
  });
  if (!token || typeof token !== "string") {
    throw new Error("cmd_api_token returned empty");
  }
  return token;
}

/**
 * Auth headers for Node-side fetch against the loopback API.
 * @param {string} token
 * @param {Record<string, string>} [extra]
 */
export function authHeaders(token, extra = {}) {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}
