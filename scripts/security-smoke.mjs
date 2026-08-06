/**
 * Security smoke — asserts the hardening of 2026-07-27 holds at runtime,
 * plus P3-A loopback session token (2026-07-27).
 *
 * Frame timing and correctness smokes cannot see any of this: CSP, the asset
 * protocol scope and the loopback surface only exist in a real packaged window.
 *
 * Launch Flow with CDP enabled, then run this:
 *
 *   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"
 *   .\src-tauri\target\release\hanatra-flow.exe
 *   node scripts/security-smoke.mjs
 *
 * Exits non-zero on the first failed assertion.
 */
import { chromium } from "playwright";
import { spawnSync } from "node:child_process";
import {
  authHeaders,
  bindSessionFromPage,
  currentSessionToken,
} from "./lib/loopback-api.mjs";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = process.env.FLOW_API_URL || "http://127.0.0.1:19473/api/v1";
const WS = process.env.FLOW_WS_URL || "ws://127.0.0.1:19473/ws/terminal";
const WS_HTTP = process.env.FLOW_WS_URL || "http://127.0.0.1:19473/ws/terminal";

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/** Probe a WS upgrade with curl — Node fetch rejects Upgrade headers. */
function curlWsStatus(extraHeaders = [], url = WS_HTTP) {
  const args = [
    "-sS",
    "-o",
    "NUL",
    "-w",
    "%{http_code}",
    "-H",
    "Upgrade: websocket",
    "-H",
    "Connection: Upgrade",
    "-H",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
    "-H",
    "Sec-WebSocket-Version: 13",
    ...extraHeaders.flatMap((h) => ["-H", h]),
    url,
  ];
  const r = spawnSync("curl.exe", args, { encoding: "utf8" });
  if (r.error) throw r.error;
  return (r.stdout || "").trim();
}

async function main() {
  const browser = await chromium.connectOverCDP(CDP);
  const contexts = browser.contexts();
  let page = null;
  for (const ctx of contexts) {
    for (const p of ctx.pages()) {
      const url = p.url();
      if (url.includes("tauri.localhost") || url.includes("localhost:1420")) page = p;
    }
  }
  if (!page) throw new Error("no Flow page found over CDP");

  await bindSessionFromPage(page);
  const token = currentSessionToken();
  check("session token handed out over IPC", token.length >= 32, `len=${token.length}`);

  // ---- External process (no IPC) must be rejected -----------------------
  const noTokenHealth = await fetch(`${API}/health`);
  check(
    "external /health without token → 401",
    noTokenHealth.status === 401,
    `status ${noTokenHealth.status}`
  );

  const badTokenHealth = await fetch(`${API}/health`, {
    headers: authHeaders("00000000000000000000000000000000"),
  });
  check(
    "external /health with wrong token → 401",
    badTokenHealth.status === 401,
    `status ${badTokenHealth.status}`
  );

  const withTokenHealth = await fetch(`${API}/health`, {
    headers: authHeaders(token),
  });
  check(
    "external /health with session token → 200",
    withTokenHealth.status === 200,
    `status ${withTokenHealth.status}`
  );

  const noTokenWs = curlWsStatus(["Origin: http://tauri.localhost"]);
  check(
    "WS upgrade without token → 401",
    noTokenWs === "401",
    `status ${noTokenWs}`
  );

  const foreignOrigin = curlWsStatus(
    ["Origin: https://evil.example"],
    `${WS_HTTP}?token=${encodeURIComponent(token)}`
  );
  check(
    "WS upgrade with token but foreign Origin → 403",
    foreignOrigin === "403",
    `status ${foreignOrigin}`
  );

  // ---- CSP: collect violations from document start ------------------------
  // Installed before a reload so a policy that breaks the app's own startup
  // (fonts, xterm styles, the asset video) shows up rather than being missed.
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push(`${e.violatedDirective} <- ${e.blockedURI}`);
    });
  });
  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(4000); // hydrate layout, mount panels, start video

  // Token is process-lifetime; re-bind after reload is fine (same value).
  await bindSessionFromPage(page);

  const startupViolations = await page.evaluate(() => window.__cspViolations || []);
  check(
    "app starts with no CSP violations",
    startupViolations.length === 0,
    startupViolations.slice(0, 3).join(" | ")
  );

  // Tauri serves the policy as a response header on the app protocol, not as a
  // meta tag, so read it off the document response.
  const csp = await page.evaluate(async () => {
    const res = await fetch(location.href, { cache: "no-store" });
    return res.headers.get("content-security-policy");
  });
  check("CSP header is served with the app document", !!csp, csp ? `${csp.slice(0, 70)}…` : "none");
  check(
    "CSP restricts default-src and object-src",
    !!csp && /default-src 'self'/.test(csp) && /object-src 'none'/.test(csp)
  );

  // Functional proof, not just a string: an inline script added at runtime has
  // no build-time hash or nonce, so script-src must refuse to run it.
  const inlineRan = await page.evaluate(
    () =>
      new Promise((resolve) => {
        window.__inlineRan = false;
        const s = document.createElement("script");
        s.textContent = "window.__inlineRan = true;";
        document.head.appendChild(s);
        setTimeout(() => resolve(window.__inlineRan), 150);
      })
  );
  check("injected inline script is blocked by CSP", inlineRan === false, `ran=${inlineRan}`);

  // connect-src must not permit exfiltration to an arbitrary host.
  const exfil = await page.evaluate(async () => {
    try {
      await fetch("https://example.com/", { mode: "no-cors" });
      return "allowed";
    } catch (e) {
      return `blocked: ${String(e).slice(0, 60)}`;
    }
  });
  check("outbound fetch to a foreign host is blocked", exfil.startsWith("blocked"), exfil);

  // ---- Loopback API surface (authenticated via app's own token) ---------
  const exec = await page.evaluate(async (api) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const token = await invoke("cmd_api_token");
    try {
      const res = await fetch(`${api}/exec`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ command: "whoami", cwd: "." }),
      });
      return { status: res.status, body: (await res.text()).slice(0, 120) };
    } catch (e) {
      return { status: 0, body: String(e) };
    }
  }, API);
  check(
    "POST /api/v1/exec is gone (no shell endpoint)",
    exec.status === 404 || exec.status === 405,
    `status ${exec.status}`
  );

  const secret = await page.evaluate(async (api) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const token = await invoke("cmd_api_token");
    const res = await fetch(`${api}/settings/provider-key-openai`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { status: res.status, json: await res.json() };
  }, API);
  check(
    "GET /settings/provider-key-* withholds the credential",
    secret.json?.value === null && secret.json?.secret === true,
    JSON.stringify(secret.json)
  );

  const normal = await page.evaluate(async (api) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const token = await invoke("cmd_api_token");
    const res = await fetch(`${api}/settings/workspace-atmosphere`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return await res.json();
  }, API);
  check(
    "non-secret settings still read back",
    normal?.secret === false,
    `is_set=${normal?.is_set}`
  );

  // The app's own origin + token must still reach the terminal socket.
  const wsOwnOrigin = await page.evaluate(
    (ws) =>
      new Promise(async (resolve) => {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        const token = await invoke("cmd_api_token");
        const sock = new WebSocket(`${ws}?token=${encodeURIComponent(token)}`);
        const done = (v) => {
          try {
            sock.close();
          } catch {}
          resolve(v);
        };
        sock.onopen = () => done("open");
        sock.onerror = () => done("error");
        setTimeout(() => done("timeout"), 4000);
      }),
    WS
  );
  check("terminal WebSocket still accepts the app origin + token", wsOwnOrigin === "open", wsOwnOrigin);

  // ---- Asset protocol: atmosphere video still plays -----------------------
  const media = await page.evaluate(async () => {
    const video = document.querySelector("video");
    if (!video) return { present: false };
    const start = video.currentTime;
    await new Promise((r) => setTimeout(r, 1200));
    return {
      present: true,
      src: video.currentSrc || video.src,
      readyState: video.readyState,
      advanced: video.currentTime > start,
      error: video.error ? video.error.code : null,
    };
  });
  if (media.present) {
    check(
      "atmosphere video loads through the narrowed asset scope",
      media.readyState >= 2 && !media.error,
      `readyState=${media.readyState} src=${String(media.src).slice(0, 48)}…`
    );
    check("atmosphere video is decoding frames", media.advanced === true);
  } else {
    check("atmosphere video present", false, "no <video> — enable atmosphere before running");
  }

  // Only the deliberate probes above should have tripped the policy.
  const allViolations = await page.evaluate(() => window.__cspViolations || []);
  const unexpected = allViolations.filter(
    (v) => !/script-src-elem <- inline|connect-src <- https:\/\/example\.com/.test(v)
  );
  check("no unexpected CSP violations", unexpected.length === 0, unexpected.slice(0, 3).join(" | "));
  check(
    "probes were actually observed by the policy",
    allViolations.length >= 2,
    `${allViolations.length} recorded`
  );

  await browser.close();

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
