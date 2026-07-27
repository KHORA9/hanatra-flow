/**
 * Security smoke — asserts the hardening of 2026-07-27 holds at runtime.
 *
 * Frame timing and correctness smokes cannot see any of this: CSP, the asset
 * protocol scope and the loopback surface only exist in a real packaged window.
 *
 * Launch Flow with CDP enabled, then run this:
 *
 *   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"
 *   .\target\release\hanatra-flow.exe
 *   node scripts/security-smoke.mjs
 *
 * Exits non-zero on the first failed assertion.
 */
import { chromium } from "playwright";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = "http://127.0.0.1:19473/api/v1";
const WS = "ws://127.0.0.1:19473/ws/terminal";

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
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

  // ---- Loopback API surface ----------------------------------------------
  const exec = await page.evaluate(async (api) => {
    try {
      const res = await fetch(`${api}/exec`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
    const res = await fetch(`${api}/settings/provider-key-openai`);
    return { status: res.status, json: await res.json() };
  }, API);
  check(
    "GET /settings/provider-key-* withholds the credential",
    secret.json?.value === null && secret.json?.secret === true,
    JSON.stringify(secret.json)
  );

  const normal = await page.evaluate(async (api) => {
    const res = await fetch(`${api}/settings/workspace-atmosphere`);
    return await res.json();
  }, API);
  check(
    "non-secret settings still read back",
    normal?.secret === false,
    `is_set=${normal?.is_set}`
  );

  // The app's own origin must still reach the terminal socket.
  const wsOwnOrigin = await page.evaluate(
    (ws) =>
      new Promise((resolve) => {
        const sock = new WebSocket(ws);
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
  check("terminal WebSocket still accepts the app origin", wsOwnOrigin === "open", wsOwnOrigin);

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
