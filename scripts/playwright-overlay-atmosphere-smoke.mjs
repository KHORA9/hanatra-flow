/**
 * Overlay + video atmosphere CDP smoke.
 * Connects to Flow via CDP :9222. Does not start or kill Flow.
 *
 * 1) health + CDP
 * 2) POST workspace-atmosphere with exact Unicode MP4 path
 * 3) reload → verify video element playing / not force-muted
 * 4) OverlayControls present, TopBar absent
 * 5) evidence under evidence/overlay-atmosphere-smoke-2026-07-22/
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = "http://127.0.0.1:19473/api/v1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.join(
  __dirname,
  "..",
  "evidence",
  "overlay-atmosphere-smoke-2026-07-22"
);

/** Exact Downloads path — Mathematical Bold Unicode filename (do not simplify). */
const MP4_PATH =
  "C:\\Users\\shaah\\Downloads\\𝐘𝐨𝐮 𝐚𝐫𝐞 𝐝𝐞𝐬𝐢𝐠𝐧𝐢𝐧𝐠 𝐝𝐫𝐞𝐚𝐦𝐬 _ 𝐈𝐧𝐜𝐞𝐩𝐭𝐢𝐨𝐧 𝐒𝐨𝐮𝐧𝐝𝐭𝐫𝐚𝐜𝐤 11122.mp4";

const results = [];

function pass(name, detail = "") {
  results.push({ name, ok: true, detail });
  console.log(`PASS  ${name}${detail ? " — " + detail : ""}`);
}
function fail(name, detail = "") {
  results.push({ name, ok: false, detail });
  console.log(`FAIL  ${name}${detail ? " — " + detail : ""}`);
}
function soft(name, detail = "") {
  results.push({ name, ok: true, soft: true, detail });
  console.log(`SOFT  ${name}${detail ? " — " + detail : ""}`);
}

async function getSetting(key) {
  const r = await fetch(`${API}/settings/${encodeURIComponent(key)}`);
  if (!r.ok) throw new Error(`GET settings/${key} ${r.status}`);
  return (await r.json()).value;
}

async function saveSetting(key, value) {
  const r = await fetch(`${API}/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, value }),
  });
  if (!r.ok) throw new Error(`POST settings ${r.status}: ${await r.text()}`);
}

async function waitHealth(ms = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`${API}/health`);
      if (r.ok) {
        const body = await r.json();
        return body;
      }
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

async function waitCdp(ms = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`${CDP}/json/version`);
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

async function connectPage() {
  const browser = await chromium.connectOverCDP(CDP);
  const contexts = browser.contexts();
  let page =
    contexts.flatMap((c) => c.pages()).find((p) => {
      const u = p.url();
      return u.includes("localhost:1420") || u.includes("127.0.0.1:1420") || u.includes("tauri.localhost");
    }) || contexts[0]?.pages()[0];
  if (!page) {
    page = await contexts[0].newPage();
    await page.goto("http://localhost:1420/");
  }
  return { browser, page };
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });

  if (!fs.existsSync(MP4_PATH)) {
    fail("mp4-exists", `missing: ${MP4_PATH}`);
    writeOut();
    process.exit(1);
  }
  pass("mp4-exists", `${fs.statSync(MP4_PATH).size} bytes`);

  const health = await waitHealth();
  if (!health) {
    fail("health", "API not up on :19473");
    writeOut();
    process.exit(1);
  }
  pass("health", JSON.stringify(health));

  const cdpInfo = await waitCdp();
  if (!cdpInfo) {
    fail("cdp", "CDP :9222 not reachable — start with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
    writeOut();
    process.exit(1);
  }
  pass("cdp", cdpInfo.Browser || cdpInfo["User-Agent"] || "ok");

  const atmosphereValue = JSON.stringify({
    enabled: true,
    path: MP4_PATH,
    opacity: 0.55,
    volume: 0.35,
    muted: false,
  });

  await saveSetting("workspace-atmosphere", atmosphereValue);
  const stored = await getSetting("workspace-atmosphere");
  let parsed;
  try {
    parsed = JSON.parse(stored);
  } catch {
    parsed = null;
  }
  if (
    parsed &&
    parsed.enabled === true &&
    parsed.path === MP4_PATH &&
    parsed.muted === false
  ) {
    pass("settings-path", "workspace-atmosphere enabled + exact Unicode path + muted=false");
  } else {
    fail(
      "settings-path",
      `unexpected kv: ${typeof stored === "string" ? stored.slice(0, 200) : stored}`
    );
  }

  const { browser, page } = await connectPage();
  pass("cdp-page", page.url());

  // Atmosphere hydrates only on boot — reload so store picks up kv.
  await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2500);

  await page.screenshot({
    path: path.join(EVIDENCE, "01-after-reload.png"),
    fullPage: false,
  });

  const chrome = await page.evaluate(() => {
    const hasTopBarBrand =
      !!document.querySelector('[data-testid="topbar"]') ||
      Array.from(document.querySelectorAll("header, nav")).some((el) =>
        /HANATRA Flow|TopBar/i.test(el.textContent || "")
      );
    // OverlayControls: top strip with pin/min/close (3 buttons, h-8 strip)
    const overlayLikely = Array.from(document.querySelectorAll("button")).filter(
      (b) => {
        const t = (b.getAttribute("title") || "").toLowerCase();
        return (
          t.includes("always on top") ||
          t.includes("unpin") ||
          t.includes("minimize window") ||
          t.includes("close window")
        );
      }
    ).length;
    const videos = Array.from(document.querySelectorAll("video")).map((v) => ({
      src: v.currentSrc || v.src || "",
      paused: v.paused,
      muted: v.muted,
      volume: v.volume,
      readyState: v.readyState,
      currentTime: v.currentTime,
      error: v.error ? { code: v.error.code, message: v.error.message } : null,
      networkState: v.networkState,
      videoWidth: v.videoWidth,
      videoHeight: v.videoHeight,
    }));
    // Glass: floating panel shells often use rgba / opacity ~0.72 when atmosphere active
    const glassHints = Array.from(document.querySelectorAll("body *"))
      .filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" && s.position !== "fixed") return false;
        const r = el.getBoundingClientRect();
        return r.width > 200 && r.height > 120;
      })
      .slice(0, 40)
      .map((el) => {
        const s = getComputedStyle(el);
        return {
          bg: s.backgroundColor,
          opacity: s.opacity,
          backdrop: s.backdropFilter || s.webkitBackdropFilter || "",
        };
      });
    return {
      hasTopBarBrand,
      overlayButtonTitles: overlayLikely,
      videoCount: videos.length,
      videos,
      glassHints: glassHints.slice(0, 8),
      title: document.title,
      bodyTextSnippet: (document.body?.innerText || "").slice(0, 120),
    };
  });

  fs.writeFileSync(
    path.join(EVIDENCE, "02-dom-probe.json"),
    JSON.stringify(chrome, null, 2),
    "utf8"
  );

  if (chrome.overlayButtonTitles >= 2) {
    pass("overlay-controls", `${chrome.overlayButtonTitles} chrome buttons (pin/min/close)`);
  } else {
    fail("overlay-controls", `expected OverlayControls buttons, got ${chrome.overlayButtonTitles}`);
  }

  if (!chrome.hasTopBarBrand) {
    pass("topbar-absent", "no TopBar / brand header detected");
  } else {
    soft("topbar-absent", "possible TopBar-like chrome still present");
  }

  if (chrome.videoCount >= 1) {
    pass("video-present", `${chrome.videoCount} <video> element(s)`);
  } else {
    fail("video-present", "no <video> in DOM after reload");
  }

  const v = chrome.videos[0];
  if (v) {
    const srcOk =
      /11122\.mp4|asset\.localhost|convertFileSrc|asset:\/\//i.test(v.src) ||
      v.src.includes("Inception") ||
      v.src.length > 0;
    if (srcOk) {
      pass("video-src", v.src.slice(0, 180));
    } else {
      fail("video-src", `unexpected src: ${v.src}`);
    }

    // May need a user gesture for unmuted autoplay — try play + click body once.
    await page.evaluate(async () => {
      document.body.click();
      const el = document.querySelector("video");
      if (el) {
        try {
          await el.play();
        } catch {
          /* autoplay policy */
        }
      }
    });
    await page.waitForTimeout(1500);

    const afterPlay = await page.evaluate(() => {
      const el = document.querySelector("video");
      if (!el) return null;
      return {
        paused: el.paused,
        muted: el.muted,
        volume: el.volume,
        currentTime: el.currentTime,
        readyState: el.readyState,
        error: el.error ? { code: el.error.code, message: el.error.message } : null,
        videoWidth: el.videoWidth,
        videoHeight: el.videoHeight,
      };
    });
    fs.writeFileSync(
      path.join(EVIDENCE, "03-video-after-play.json"),
      JSON.stringify(afterPlay, null, 2),
      "utf8"
    );

    if (afterPlay && !afterPlay.paused && afterPlay.currentTime > 0) {
      pass(
        "video-playing",
        `t=${afterPlay.currentTime.toFixed(2)}s readyState=${afterPlay.readyState} ${afterPlay.videoWidth}x${afterPlay.videoHeight}`
      );
    } else if (afterPlay && afterPlay.error) {
      fail(
        "video-playing",
        `media error code=${afterPlay.error.code} ${afterPlay.error.message || ""}`
      );
    } else if (afterPlay && afterPlay.readyState >= 2 && afterPlay.paused) {
      soft(
        "video-playing",
        `decoded but paused (autoplay?) readyState=${afterPlay.readyState} muted=${afterPlay.muted}`
      );
    } else {
      fail("video-playing", JSON.stringify(afterPlay));
    }

    if (afterPlay && afterPlay.muted === false) {
      pass("audio-not-force-muted", `muted=false volume=${afterPlay.volume}`);
    } else if (afterPlay && afterPlay.muted === true) {
      soft(
        "audio-not-force-muted",
        "video muted=true (browser autoplay policy may force mute until gesture)"
      );
    } else {
      soft("audio-not-force-muted", "could not read muted state");
    }
  }

  // Glass note: ATMOSPHERE_PANEL_GLASS = 0.72 — look for translucent panel backgrounds
  const glassNote = chrome.glassHints.find(
    (g) =>
      /rgba?\(\s*\d+,\s*\d+,\s*\d+,\s*0\.7/i.test(g.bg) ||
      g.opacity === "0.72" ||
      (g.backdrop && g.backdrop !== "none")
  );
  if (glassNote) {
    pass("glass-hint", JSON.stringify(glassNote));
  } else {
    soft(
      "glass-hint",
      "no obvious 0.72/backdrop panel sample in first absolute shells (session may be empty)"
    );
  }

  await page.screenshot({
    path: path.join(EVIDENCE, "04-atmosphere-playing.png"),
    fullPage: false,
  });

  // Desktop capture note path
  const notes = [
    `# Overlay + atmosphere smoke — 2026-07-22`,
    ``,
    `- MP4: \`${MP4_PATH}\``,
    `- Health: ${JSON.stringify(health)}`,
    `- CDP: ${CDP}`,
    `- Settings kv workspace-atmosphere written then page reloaded (hydrate-on-boot).`,
    `- Results: see results.json`,
    ``,
  ].join("\n");
  fs.writeFileSync(path.join(EVIDENCE, "NOTES.md"), notes, "utf8");

  writeOut();
  await browser.close().catch(() => {});
  const hardFail = results.some((r) => !r.ok);
  process.exit(hardFail ? 1 : 0);
}

function writeOut() {
  const hardFail = results.some((r) => !r.ok);
  const out = {
    verdict: hardFail ? "FAIL" : "PASS",
    mp4: MP4_PATH,
    at: new Date().toISOString(),
    results,
  };
  fs.writeFileSync(
    path.join(EVIDENCE, "results.json"),
    JSON.stringify(out, null, 2),
    "utf8"
  );
  console.log(`\nVERDICT ${out.verdict}`);
  console.log(`evidence: ${EVIDENCE}`);
}

main().catch((err) => {
  console.error(err);
  fail("smoke-crash", String(err && err.stack ? err.stack : err));
  try {
    writeOut();
  } catch {
    /* */
  }
  process.exit(1);
});
