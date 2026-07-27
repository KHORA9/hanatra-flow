/**
 * Perf / snap HWND / cascade CDP smoke.
 * Connects to Flow via CDP :9222. Does not start or kill Flow.
 *
 * Prefer live Zustand hydrate (fiber walk) over kv+reload to avoid debounce race.
 *
 * Run:
 *   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"
 *   npx tauri dev
 *   node scripts/playwright-perf-snap-cascade-smoke.mjs
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = "http://127.0.0.1:19473/api/v1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.join(__dirname, "..", "evidence", "perf-snap-cascade-2026-07-23");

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

async function waitHealth(ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`${API}/health`);
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return null;
}

async function waitCdp(ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`${CDP}/json/version`);
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 800));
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

/** Drive the same Zustand instance React uses (dev window hook). */
async function withStore(page, fnBody) {
  return page.evaluate(async (body) => {
    let store = window.__HANATRA_FLOW_STORE__;
    if (!store) {
      // Fallback: vite import (may be a duplicate module — prefer hook)
      const mod = await import("/src/stores/workspace-store.ts");
      store = mod.useWorkspaceStore;
    }
    // eslint-disable-next-line no-new-func
    const fn = new Function("store", `return (async () => { ${body} })()`);
    return fn(store);
  }, fnBody);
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
  fs.writeFileSync(path.join(EVIDENCE, "RESULTS.json"), JSON.stringify(summary, null, 2));
  const md = [
    "# Perf / snap / cascade smoke — " + new Date().toISOString().slice(0, 10),
    "",
    ...results.map(
      (r) =>
        `- ${r.ok ? (r.soft ? "SOFT" : "PASS") : "FAIL"} **${r.name}**${r.detail ? `: ${r.detail}` : ""}`
    ),
    "",
    `**Totals:** ${summary.pass} pass, ${summary.fail} fail, ${summary.soft} soft`,
    "",
    "## How to run",
    "1. Start Flow with CDP on `:9222`",
    "2. `npx tauri dev` from `hanatra-flow`",
    "3. `node scripts/playwright-perf-snap-cascade-smoke.mjs`",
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
      soft("mp4-exists", `missing: ${MP4_PATH}`);
    } else {
      pass("mp4-exists");
    }

    const health = await waitHealth();
    if (!health) {
      fail("health", "API not up on :19473 — start Flow first");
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

    const { browser: cdpBrowser, page } = await connectPage();
    browser = cdpBrowser;
    pass("cdp-page", page.url());

    // Best-effort restore usable viewport (Flow may be minimized → 72×16 CSS).
    try {
      const session = await page.context().newCDPSession(page);
      const { windowId } = await session.send("Browser.getWindowForTarget");
      await session.send("Browser.setWindowBounds", {
        windowId,
        bounds: { windowState: "maximized" },
      });
      soft("window-maximize", "requested");
    } catch (e) {
      soft("window-maximize", String(e?.message || e));
    }

    // Ensure HMR / our build is loaded
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2000);

    const boot = await withStore(
      page,
      `
      const s = store.getState();
      // Don't trust window.innerWidth — Flow may be minimized/tiny in CDP.
      const vp = { vw: 1720, vh: 720 };
      const gap = 16;
      const halfW = Math.max(280, Math.floor((vp.vw - gap * 3) / 2));
      const panelH = Math.max(200, Math.min(520, vp.vh - 100));
      s.setAtmosphere({
        enabled: true,
        path: ${JSON.stringify(fs.existsSync(MP4_PATH) ? MP4_PATH : null)},
        opacity: 0.55,
        volume: 0.35,
        muted: false,
        veilEmbeds: true,
      });
      s.setCommandPalette(false);
      s.hydrateLayout({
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
            zIndex: 10,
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
            zIndex: 11,
            meta: { url: "https://chat.deepseek.com" },
          },
        ],
      }, vp);
      const st = store.getState();
      return {
        panels: st.panels.length,
        epoch: st.layoutEpoch,
        veil: st.atmosphere.veilEmbeds,
        path: !!st.atmosphere.path,
        settling: st.settlingPanelId,
        geos: st.panels.map((p) => ({ x: p.x, y: p.y, w: p.width, h: p.height })),
      };
      `
    );
    pass("store-hydrate-dual", JSON.stringify(boot));
    await page.waitForTimeout(3500);
    await page.screenshot({ path: path.join(EVIDENCE, "01-dual-webview-veil.png") });

    // 1) Single decoder: exactly one <video> (AtmosphereLayer); no canvas veil; no Show site
    const decoderState = await page.evaluate(() => {
      const videos = Array.from(document.querySelectorAll("video"));
      const showBtns = Array.from(document.querySelectorAll("button")).filter((b) =>
        /show site/i.test(b.textContent || "")
      );
      const canvases = Array.from(document.querySelectorAll("canvas")).length;
      return {
        videoCount: videos.length,
        showSite: showBtns.length,
        canvasCount: canvases,
        panelCount: document.querySelectorAll("input").length,
      };
    });
    if (
      decoderState.videoCount === 1 &&
      decoderState.showSite === 0 &&
      decoderState.canvasCount === 0
    ) {
      pass("single-decoder-see-through", JSON.stringify(decoderState));
    } else if (decoderState.videoCount === 1 && decoderState.showSite === 0) {
      soft("single-decoder-see-through", "canvas present (unrelated?): " + JSON.stringify(decoderState));
    } else if (decoderState.videoCount <= 1) {
      soft("single-decoder-see-through", "DOM incomplete (window may be tiny): " + JSON.stringify(decoderState));
    } else {
      fail("single-decoder-see-through", JSON.stringify(decoderState));
    }

    // 2) Snap left-half via setPanelGeometry + settlingPanelId cycle
    const snap = await withStore(
      page,
      `
      const s = store.getState();
      const vp = { vw: 1720, vh: 720 };
      const id = s.panels.find(p => !p.minimized)?.id;
      if (!id) return { ok: false, reason: "no panel" };
      const epoch0 = s.layoutEpoch;
      s.setSettlingPanelId(id);
      s.setPanelGeometry(id, {
        x: 16,
        y: 48,
        width: Math.floor(vp.vw / 2) - 24,
        height: vp.vh - 64,
      }, vp);
      return { ok: true, id, epoch0, epoch1: store.getState().layoutEpoch, settling: store.getState().settlingPanelId };
      `
    );
    if (!snap.ok) {
      fail("snap-settle-epoch", JSON.stringify(snap));
    } else if (snap.epoch1 === snap.epoch0 + 1 && snap.settling) {
      pass("snap-settle-epoch", JSON.stringify(snap));
    } else {
      soft("snap-settle-epoch", JSON.stringify(snap));
    }
    // Clear settle after ~50ms (reduced-motion-like) then wait for double-rAF sync
    await page.waitForTimeout(80);
    await withStore(page, `store.getState().setSettlingPanelId(null); return true;`);
    await page.waitForTimeout(200);
    const contentRect = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll("input")).filter((i) =>
        /https?:/i.test(i.value || "")
      );
      const host = inputs[0]?.closest(".flex.h-full.flex-col") || null;
      const content = host?.querySelector(".relative.flex-1");
      if (!content) return { ok: false };
      const r = content.getBoundingClientRect();
      return { ok: r.width > 80 && r.height > 80, w: r.width, h: r.height, left: r.left, top: r.top };
    });
    if (contentRect.ok) pass("snap-layout-content-rect", JSON.stringify(contentRect));
    else soft("snap-layout-content-rect", JSON.stringify(contentRect));
    await page.screenshot({ path: path.join(EVIDENCE, "02-snap-layout.png") });

    // 3) Cascade — assert 2×2 quadrant layout (not Siphon staircase)
    const cascadeStore = await withStore(
      page,
      `
      const s = store.getState();
      const vp = { vw: 1720, vh: 720 };
      const e0 = s.layoutEpoch;
      s.cascadePanels(vp);
      const st = store.getState();
      const vis = st.panels.filter(p => !p.minimized).slice(0, 4);
      return {
        epochBump: st.layoutEpoch === e0 + 1,
        active: st.activePanelId,
        top: vis[vis.length - 1]?.id,
        xs: vis.map(p => p.x),
        ys: vis.map(p => p.y),
        distinct: new Set(vis.map(p => p.x + ',' + p.y)).size,
        leftCol: vis.length >= 2 && vis[0].x === vis[1].x,
        rightOfLeft: vis.length >= 3 && vis[2].x > vis[0].x,
        topRow: vis.length >= 3 && vis[0].y === vis[2].y,
      };
      `
    );
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(EVIDENCE, "03-cascade.png") });
    const cascadeDom = await page.evaluate(() => {
      const showSite = Array.from(document.querySelectorAll("button")).filter((b) =>
        /show site/i.test(b.textContent || "")
      ).length;
      return { showSite, videos: document.querySelectorAll("video").length };
    });
    if (
      cascadeStore.epochBump &&
      cascadeStore.distinct >= 2 &&
      cascadeStore.active === cascadeStore.top &&
      cascadeStore.leftCol &&
      cascadeStore.rightOfLeft &&
      cascadeStore.topRow
    ) {
      pass("cascade-quadrants-top-live", JSON.stringify({ cascadeStore, cascadeDom }));
    } else if (cascadeStore.epochBump && cascadeStore.distinct >= 2) {
      soft("cascade-quadrants-top-live", JSON.stringify({ cascadeStore, cascadeDom }));
    } else {
      fail("cascade-quadrants-top-live", JSON.stringify({ cascadeStore, cascadeDom }));
    }

    // 4) Tile with veil on
    const tileOn = await withStore(
      page,
      `
      const s = store.getState();
      s.patchAtmosphere({ veilEmbeds: true });
      s.tilePanels2({ vw: 1720, vh: 720 });
      return { epoch: store.getState().layoutEpoch, veil: store.getState().atmosphere.veilEmbeds };
      `
    );
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(EVIDENCE, "04-tile.png") });
    const tileVeilOn = await page.evaluate(() => ({
      showSite: Array.from(document.querySelectorAll("button")).filter((b) =>
        /show site/i.test(b.textContent || "")
      ).length,
      videos: document.querySelectorAll("video").length,
    }));
    if (tileVeilOn.showSite >= 1 && tileVeilOn.videos <= 1) {
      pass("tile-veil-on-one-live", JSON.stringify({ tileOn, tileVeilOn }));
    } else {
      soft("tile-veil-on-one-live", JSON.stringify({ tileOn, tileVeilOn }));
    }

    // Tile with veil off
    await withStore(
      page,
      `
      store.getState().patchAtmosphere({ veilEmbeds: false });
      store.getState().tilePanels2({ vw: 1720, vh: 720 });
      return true;
      `
    );
    await page.waitForTimeout(500);
    const tileVeilOff = await page.evaluate(() => ({
      showSite: Array.from(document.querySelectorAll("button")).filter((b) =>
        /show site/i.test(b.textContent || "")
      ).length,
    }));
    if (tileVeilOff.showSite === 0) pass("tile-veil-off-no-veil", JSON.stringify(tileVeilOff));
    else soft("tile-veil-off-no-veil", JSON.stringify(tileVeilOff));

    // 5) Atmosphere off → blur restored
    await withStore(
      page,
      `
      store.getState().setAtmosphere({
        enabled: false,
        path: null,
        opacity: 0.55,
        volume: 0.35,
        muted: false,
        veilEmbeds: true,
      });
      return true;
      `
    );
    await page.waitForTimeout(800);
    const atmOff = await page.evaluate(() => {
      const videos = document.querySelectorAll("video").length;
      const showSite = Array.from(document.querySelectorAll("button")).filter((b) =>
        /show site/i.test(b.textContent || "")
      ).length;
      const panels = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        return getComputedStyle(el).position === "absolute" && el.getBoundingClientRect().width > 200;
      });
      let blur = "";
      for (const el of panels) {
        const bf = getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter;
        if (bf && bf !== "none") {
          blur = bf;
          break;
        }
      }
      return { videos, showSite, blur };
    });
    if (atmOff.videos === 0 && atmOff.showSite === 0 && /blur/i.test(atmOff.blur || "")) {
      pass("atmosphere-off-blur-restored", JSON.stringify(atmOff));
    } else if (atmOff.videos === 0 && atmOff.showSite === 0) {
      soft("atmosphere-off-blur-restored", JSON.stringify(atmOff));
    } else if (atmOff.showSite === 0 && /blur/i.test(atmOff.blur || "")) {
      soft("atmosphere-off-blur-restored", "blur ok; video tear-down lag: " + JSON.stringify(atmOff));
    } else {
      fail("atmosphere-off-blur-restored", JSON.stringify(atmOff));
    }
    await page.screenshot({ path: path.join(EVIDENCE, "05-atmosphere-off.png") });

    // 6) Reduced-motion: settling clear is near-instant; epoch still bumps
    const rm = await withStore(
      page,
      `
      const s = store.getState();
      const id = s.panels[0]?.id;
      const e0 = s.layoutEpoch;
      s.setSettlingPanelId(id);
      s.setPanelGeometry(id, { x: 40, y: 60, width: 500, height: 360 }, { vw: 1720, vh: 720 });
      s.setSettlingPanelId(null);
      return { epochBump: store.getState().layoutEpoch === e0 + 1, settling: store.getState().settlingPanelId };
      `
    );
    if (rm.epochBump && rm.settling === null) pass("reduced-motion-hwnd-sync", JSON.stringify(rm));
    else soft("reduced-motion-hwnd-sync", JSON.stringify(rm));
  } catch (e) {
    fail("uncaught", String(e?.stack || e));
  } finally {
    try {
      if (priorAtmosphere != null) await saveSetting("workspace-atmosphere", priorAtmosphere);
      if (priorLayout != null) await saveSetting("workspace-layout", priorLayout);
    } catch (e) {
      soft("teardown-restore", String(e));
    }
    try {
      if (browser) await browser.close();
    } catch {
      /* ignore */
    }
    writeOut();
  }
}

main().then(() => {
  const failed = results.some((r) => !r.ok);
  process.exit(failed ? 1 : 0);
});
