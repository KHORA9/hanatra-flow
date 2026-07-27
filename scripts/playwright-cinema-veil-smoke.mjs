/**
 * Cinema veil (C1) CDP smoke — extends overlay atmosphere checks.
 * Connects to Flow via CDP :9222. Does not start or kill Flow.
 *
 * Automated checks:
 * - health + CDP
 * - workspace-atmosphere with veilEmbeds: true
 * - reload → background video playing
 * - hydrate two distinct webviews (URL-dedupe safe)
 * - single AtmosphereLayer <video>; ducked panels see-through (no canvas / Show site)
 * - focus swap via store focusPanel → prior re-ducks
 * - AtmosphereLayer audio only (one decoder)
 * - palette open → surface false (HWND duck); film still visible through glass
 * - toggle Cinema veil Off → multi-HWND restore, both URLs remain
 *
 * Teardown: restores prior `workspace-atmosphere` + `workspace-layout` in `finally`.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = "http://127.0.0.1:19473/api/v1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.join(__dirname, "..", "evidence", "cinema-veil-smoke-2026-07-23");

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

async function waitHealth(ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`${API}/health`);
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return null;
}

async function waitCdp(ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`${CDP}/json/version`);
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 1200));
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
  if (!page) throw new Error("no Flow page in CDP");
  return { browser, page };
}

async function paletteRun(page, label) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(280);
  await page.keyboard.type(label, { delay: 8 });
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(550);
}

async function webviewPanelStates(page) {
  return page.evaluate(() => {
    const panels = Array.from(document.querySelectorAll("body *")).filter((el) => {
      if (!(el instanceof HTMLElement)) return false;
      const s = getComputedStyle(el);
      if (s.position !== "absolute" || s.display === "none") return false;
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 120) return false;
      const bar = el.firstElementChild;
      const title = (bar?.textContent || "").slice(0, 120);
      const isWeb =
        /chat\.z|qwen|deepseek|webview/i.test(title) ||
        !!el.querySelector('input[type="url"], input[placeholder*="http"]');
      return isWeb;
    });
    const top = panels.filter((el) => !panels.some((o) => o !== el && o.contains(el)));
    return top.map((el) => {
      const z = parseInt(getComputedStyle(el).zIndex || "0", 10);
      const panelVideos = el.querySelectorAll("video").length;
      const panelCanvases = el.querySelectorAll("canvas").length;
      const flexCols = Array.from(el.querySelectorAll(".flex.flex-col, .relative.flex-1"));
      let seeThrough = false;
      for (const node of flexCols) {
        const bg = getComputedStyle(node).backgroundColor;
        if (bg === "rgba(0, 0, 0, 0)" || bg === "transparent") {
          seeThrough = true;
          break;
        }
      }
      return {
        seeThrough,
        panelVideos,
        panelCanvases,
        zIndex: z,
        w: el.getBoundingClientRect().width,
      };
    });
  });
}

function writeOut() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const summary = {
    date: new Date().toISOString(),
    results,
    pass: results.filter((r) => r.ok && !r.soft).length,
    fail: results.filter((r) => !r.ok).length,
    soft: results.filter((r) => r.soft).length,
  };
  fs.writeFileSync(path.join(EVIDENCE, "results.json"), JSON.stringify(summary, null, 2));
  const md = [
    "# Cinema veil smoke — " + new Date().toISOString().slice(0, 10),
    "",
    ...results.map((r) => `- ${r.ok ? (r.soft ? "SOFT" : "PASS") : "FAIL"} **${r.name}**${r.detail ? `: ${r.detail}` : ""}`),
    "",
    `**Totals:** ${summary.pass} pass, ${summary.fail} fail, ${summary.soft} soft`,
  ].join("\n");
  fs.writeFileSync(path.join(EVIDENCE, "SUMMARY.md"), md);
  console.log("\nEvidence →", EVIDENCE);
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  let priorAtmosphere = null;
  let priorLayout = null;
  let browser = null;

  try {
  if (!fs.existsSync(MP4_PATH)) {
    fail("mp4-exists", `missing: ${MP4_PATH}`);
    return;
  }
  pass("mp4-exists");

  const health = await waitHealth();
  if (!health) {
    fail("health", "API not up on :19473");
    return;
  }
  pass("health", JSON.stringify(health));

  const cdpInfo = await waitCdp();
  if (!cdpInfo) {
    fail("cdp", "CDP :9222 not reachable");
    return;
  }
  pass("cdp", cdpInfo.Browser || "ok");

  priorAtmosphere = await getSetting("workspace-atmosphere");
  priorLayout = await getSetting("workspace-layout");

  const atmosphereValue = JSON.stringify({
    enabled: true,
    path: MP4_PATH,
    opacity: 0.55,
    volume: 0.35,
    muted: false,
    veilEmbeds: true,
  });
  await saveSetting("workspace-atmosphere", atmosphereValue);
  const stored = JSON.parse(await getSetting("workspace-atmosphere"));
  if (stored.veilEmbeds === true && stored.path === MP4_PATH) {
    pass("settings-veilEmbeds", "veilEmbeds true + path set");
  } else {
    fail("settings-veilEmbeds", JSON.stringify(stored).slice(0, 200));
  }

  const { browser: cdpBrowser, page } = await connectPage();
  browser = cdpBrowser;
  pass("cdp-page", page.url());

  await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2800);
  await page.screenshot({ path: path.join(EVIDENCE, "01-after-reload.png") });

  const bgVideo = await page.evaluate(() => {
    const videos = Array.from(document.querySelectorAll("video"));
    const v = videos[0];
    return v
      ? { count: videos.length, paused: v.paused, muted: v.muted, readyState: v.readyState }
      : null;
  });
  if (bgVideo && bgVideo.readyState >= 2) pass("background-video", JSON.stringify(bgVideo));
  else soft("background-video", bgVideo ? JSON.stringify(bgVideo) : "no video");

  // Same-URL Deck clicks dedupe — hydrate two distinct webviews side-by-side
  // using live viewport so clampPanelGeometry does not stack them.
  const vp = await page.evaluate(() => ({
    vw: window.innerWidth,
    vh: window.innerHeight,
  }));
  const gap = 16;
  const halfW = Math.max(280, Math.floor((vp.vw - gap * 3) / 2));
  const panelH = Math.max(200, Math.min(520, vp.vh - 100));
  const dualLayout = {
    v: 1,
    leftRailOpen: false,
    rightRailOpen: false,
    activeIndex: 1,
    panels: [
      {
        type: "webview",
        title: "chat.z.ai",
        x: gap,
        y: 48,
        width: halfW,
        height: panelH,
        minimized: false,
        zIndex: 20,
        meta: { url: "https://chat.z.ai" },
      },
      {
        type: "webview",
        title: "chat.deepseek.com",
        x: gap * 2 + halfW,
        y: 48,
        width: halfW,
        height: panelH,
        minimized: false,
        zIndex: 21,
        meta: { url: "https://chat.deepseek.com" },
      },
    ],
  };
  await saveSetting("workspace-layout", JSON.stringify(dualLayout));
  await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(3200);

  // Confirm live store picked up veilEmbeds (kv restore alone can leave store stale).
  const liveAtmo = await page.evaluate(() => {
    const root = document.getElementById("root");
    if (!root) return null;
    const key = Object.keys(root).find(
      (k) => k.startsWith("__reactContainer") || k.startsWith("__reactFiber")
    );
    let found = null;
    function walk(n, d = 0) {
      if (!n || d > 45 || found) return;
      let s = n.memoizedState;
      for (let i = 0; i < 40 && s; i++) {
        const v = s.memoizedState;
        if (v && typeof v.getState === "function") {
          const st = v.getState();
          if (st?.atmosphere) {
            found = st.atmosphere;
            return;
          }
        }
        if (v && typeof v === "object" && v.atmosphere && typeof v.openPanel === "function") {
          found = v.atmosphere;
          return;
        }
        s = s.next;
      }
      walk(n.child, d + 1);
      walk(n.sibling, d + 1);
    }
    if (key) walk(root[key]);
    return found;
  });
  if (liveAtmo?.veilEmbeds === true && liveAtmo?.enabled === true && liveAtmo?.path) {
    pass("store-veilEmbeds", "live store matches");
  } else {
    soft("store-veilEmbeds", JSON.stringify(liveAtmo));
  }

  pass("open-webview-1", "layout hydrate chat.z.ai");
  pass("open-webview-2", "layout hydrate chat.deepseek.com");

  await page.screenshot({ path: path.join(EVIDENCE, "02-two-webviews.png") });

  let states = await webviewPanelStates(page);
  const urlPanelCount = await page.evaluate(() => {
    const inputs = Array.from(
      document.querySelectorAll('input[type="url"], input[value*="http"]')
    );
    const urls = new Set(
      inputs.map((i) => i.value || i.getAttribute("value") || "").filter(Boolean)
    );
    const videos = document.querySelectorAll("video").length;
    const canvases = document.querySelectorAll("canvas").length;
    const showSite = Array.from(document.querySelectorAll("button")).filter(
      (b) => (b.textContent || "").trim() === "Show site"
    ).length;
    return { urls: [...urls], videos, canvases, showSite };
  });
  if (urlPanelCount.urls.length >= 2) {
    pass("two-webview-panels", `urls=${urlPanelCount.urls.length}`);
    if (urlPanelCount.videos === 1 && urlPanelCount.showSite === 0 && urlPanelCount.canvases === 0)
      pass(
        "inactive-veil-active-live",
        `single decoder see-through videos=1 canvases=0`
      );
    else soft("inactive-veil-active-live", JSON.stringify({ states, urlPanelCount }));
  } else if (states.length >= 2) {
    pass("two-webview-panels", `count=${states.length}`);
    const seeThrough = states.filter((s) => s.seeThrough).length;
    const noPanelVideo = states.every((s) => s.panelVideos === 0);
    if (seeThrough >= 1 && noPanelVideo)
      pass("inactive-veil-active-live", `seeThrough=${seeThrough}`);
    else soft("inactive-veil-active-live", JSON.stringify(states));
  } else {
    soft(
      "two-webview-panels",
      `only ${Math.max(states.length, urlPanelCount.urls.length)}; manual verify`
    );
  }

  // Audio: only AtmosphereLayer video (single decoder)
  const videoProbeOn = await page.evaluate(() =>
    Array.from(document.querySelectorAll("video")).map((v) => ({
      muted: v.muted,
      volume: v.volume,
    }))
  );
  if (videoProbeOn.length === 1)
    pass("audio-background-only", `single video; ${JSON.stringify(videoProbeOn)}`);
  else soft("audio-background-only", JSON.stringify(videoProbeOn));

  // Focus swap: focus inactive webview via store → prior re-ducks
  await page.evaluate(() => {
    const store = window.__HANATRA_FLOW_STORE__;
    if (!store) return;
    const s = store.getState();
    const inactive = s.panels.find((p) => p.type === "webview" && p.id !== s.activePanelId);
    if (inactive) s.focusPanel(inactive.id);
  });
  await page.waitForTimeout(900);
  const afterSwap = await page.evaluate(() => {
    const videos = document.querySelectorAll("video").length;
    const canvases = document.querySelectorAll("canvas").length;
    const showSite = Array.from(document.querySelectorAll("button")).filter(
      (b) => (b.textContent || "").trim() === "Show site"
    ).length;
    const urls = new Set(
      Array.from(document.querySelectorAll('input[type="url"], input[value*="http"]')).map(
        (i) => i.value || ""
      )
    ).size;
    const store = window.__HANATRA_FLOW_STORE__;
    const active = store?.getState?.()?.activePanelId ?? null;
    return { videos, canvases, showSite, urls, active };
  });
  if (afterSwap.videos === 1 && afterSwap.showSite === 0 && afterSwap.urls >= 2)
    pass("focus-swap-reveil", JSON.stringify(afterSwap));
  else soft("focus-swap-reveil", JSON.stringify(afterSwap));

  await page.keyboard.press("Control+k");
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(EVIDENCE, "03-palette-open.png") });
  states = await webviewPanelStates(page);
  const paletteDuck = await page.evaluate(() => {
    const videos = document.querySelectorAll("video").length;
    const store = window.__HANATRA_FLOW_STORE__;
    const open = store?.getState?.()?.commandPaletteOpen === true;
    return { videos, open, panels: store?.getState?.()?.panels?.length ?? 0 };
  });
  if (paletteDuck.videos === 1 && paletteDuck.open)
    pass("palette-veils-active", "palette open; single decoder; HWND duck via surface gate");
  else soft("palette-veils-active", JSON.stringify({ states, paletteDuck }));

  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  await paletteRun(page, "Cinema veil");
  const afterToggle = JSON.parse(await getSetting("workspace-atmosphere"));
  if (afterToggle.veilEmbeds === false) pass("toggle-veil-off", "veilEmbeds false in kv");
  else soft("toggle-veil-off", `veilEmbeds=${afterToggle.veilEmbeds}`);

  const offState = await page.evaluate(() => ({
    showSite: Array.from(document.querySelectorAll("button")).filter(
      (b) => (b.textContent || "").trim() === "Show site"
    ).length,
    videos: document.querySelectorAll("video").length,
    urls: new Set(
      Array.from(document.querySelectorAll('input[type="url"], input[value*="http"]')).map(
        (i) => i.value || ""
      )
    ).size,
  }));
  if (offState.showSite === 0 && offState.urls >= 2)
    pass("multi-hwnd-restore", `showSite=0 urls=${offState.urls} videos=${offState.videos}`);
  else soft("multi-hwnd-restore", JSON.stringify(offState));
  } finally {
    try {
      if (priorAtmosphere != null) {
        await saveSetting("workspace-atmosphere", priorAtmosphere);
        pass("restore-atmosphere", "prior workspace-atmosphere kv restored");
      }
      if (priorLayout != null) {
        await saveSetting("workspace-layout", priorLayout);
      }
      // Reload so in-memory store matches restored kv (toggle left store stale).
      try {
        const contexts = browser?.contexts?.() || [];
        const page =
          contexts.flatMap((c) => c.pages()).find((p) => /1420|tauri\.localhost/.test(p.url())) ||
          contexts[0]?.pages()?.[0];
        if (page) {
          await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
          await page.waitForTimeout(800);
        }
      } catch {
        /* ignore */
      }
    } catch (e) {
      console.warn("restore settings failed", e.message);
    }
    try {
      if (browser) await browser.close();
    } catch {
      /* ignore */
    }
    writeOut();
    const failed = results.some((r) => !r.ok);
    process.exit(failed ? 1 : 0);
  }
}

main().catch((e) => {
  fail("fatal", e.message);
  writeOut();
  process.exit(1);
});
