/**
 * Ultrawide edge-snap feel check via CDP :9222.
 * Does not start Flow. Evidence → evidence/edge-snap-feel-2026-07-23/
 */
import { chromium } from "playwright";
import { bindSessionFromPage, getSetting as apiGetSetting, saveSetting as apiSaveSetting, waitForHealth, authHeaders, currentSessionToken } from "./lib/loopback-api.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = process.env.FLOW_API_URL || "http://127.0.0.1:19473/api/v1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.resolve(
  __dirname,
  "..",
  "evidence",
  "edge-snap-feel-2026-07-23"
);
const ENTER = 48;
const EXIT = 72;
const PAD_X = 16;
const PAD_TOP = 48;

const results = [];
function verdict(name, status, detail = "") {
  results.push({ name, status, detail });
  console.log(`${status.padEnd(7)} ${name}${detail ? " — " + detail : ""}`);
}

async function getSetting(key) {
  return apiGetSetting(API, key);
}

async function saveSetting(key, value) {
  return apiSaveSetting(API, key, value);
}

async function waitLayout(pred, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const raw = await getSetting("workspace-layout");
    let snap = null;
    try {
      snap = raw ? JSON.parse(raw) : null;
    } catch {
      snap = null;
    }
    if (snap && pred(snap)) return snap;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

async function paletteRun(page, label) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(280);
  await page.keyboard.type(label, { delay: 12 });
  await page.waitForTimeout(180);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
}

function previewProbe() {
  const el = [...document.querySelectorAll("[aria-hidden]")].find((n) => {
    const bg = n.style?.background || "";
    return bg.includes("255, 196, 155") || bg.includes("255,196,155");
  });
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    w: Math.round(r.width),
    h: Math.round(r.height),
  };
}

function panelProbe(title) {
  const bars = [...document.querySelectorAll(".cursor-grab")];
  const bar = bars.find((b) => b.textContent?.includes(title));
  if (!bar) return null;
  const shell = bar.closest(".absolute.flex.flex-col");
  if (!shell) return null;
  const r = shell.getBoundingClientRect();
  const br = bar.getBoundingClientRect();
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    w: Math.round(r.width),
    h: Math.round(r.height),
    handleX: Math.round(br.left + br.width / 2),
    handleY: Math.round(br.top + br.height / 2),
  };
}

async function dragTo(page, from, to, opts = {}) {
  const steps = opts.steps ?? 24;
  const pauseMs = opts.pauseMs ?? 16;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.waitForTimeout(40);
  await page.mouse.move(to.x, to.y, { steps });
  if (opts.holdMs) await page.waitForTimeout(opts.holdMs);
  if (opts.beforeUp) await opts.beforeUp();
  if (!opts.keepDown) {
    await page.mouse.up();
    await page.waitForTimeout(pauseMs);
  }
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });

  const browser = await chromium.connectOverCDP(CDP);
  const context = browser.contexts()[0];
  if (!context) {
    verdict("cdp", "FAIL", "no browser context");
    process.exit(1);
  }
  const page =
    context.pages().find((p) => /localhost:1420|tauri:\/\//.test(p.url())) ||
    context.pages()[0];
  if (!page) {
    verdict("cdp", "FAIL", "no Flow page");
    process.exit(1);
  }
  await bindSessionFromPage(page);
  const health = await waitForHealth(API, 20000).catch(() => null);
  if (health?.status !== "ok") {
    verdict("health", "FAIL", JSON.stringify(health));
    process.exit(1);
  }
  verdict("health", "PASS", JSON.stringify(health));

  // Ensure edge snap default-on (null → on; force "1" for clarity)
  const priorSnap = await getSetting("workspace-edge-snap");
  await saveSetting("workspace-edge-snap", "1");
  verdict(
    "edge-snap-setting",
    "PASS",
    `prior=${priorSnap ?? "null(default-on)"} → 1`
  );

  await page.bringToFront().catch(() => {});
  verdict("cdp", "PASS", page.url());

  const vp = await page.evaluate(() => ({
    vw: window.innerWidth,
    vh: window.innerHeight,
    dpr: window.devicePixelRatio,
  }));
  verdict(
    "viewport",
    "PASS",
    `CSS ${vp.vw}×${vp.vh} dpr=${vp.dpr} (expect ultrawide-ish)`
  );

  // Prefer Command Deck (no native child webview stealing mouse). Open if missing.
  async function anyPanel(preferTitle) {
    return page.evaluate((prefer) => {
      const bars = [...document.querySelectorAll(".cursor-grab")].filter(
        (b) => {
          const shell = b.closest(".absolute.flex.flex-col");
          return shell && getComputedStyle(shell).display !== "none";
        }
      );
      const bar =
        (prefer &&
          bars.find((b) => (b.textContent || "").includes(prefer))) ||
        bars.find((b) => (b.textContent || "").includes("Command Deck")) ||
        bars[0];
      if (!bar) return null;
      const shell = bar.closest(".absolute.flex.flex-col");
      const r = shell.getBoundingClientRect();
      const br = bar.getBoundingClientRect();
      return {
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height),
        handleX: Math.round(br.left + Math.min(90, br.width * 0.35)),
        handleY: Math.round(br.top + br.height / 2),
        title: (bar.textContent || "panel").trim().slice(0, 48),
      };
    }, preferTitle || null);
  }

  let panel = await anyPanel("Command Deck");
  if (!panel || !panel.title.includes("Command Deck")) {
    await paletteRun(page, "Open Command Deck");
    panel = await anyPanel("Command Deck");
  }
  if (!panel) {
    await paletteRun(page, "Open Settings");
    panel = await anyPanel();
  }
  if (!panel) {
    const hint = await page.evaluate(() => ({
      grabs: [...document.querySelectorAll(".cursor-grab")].map((b) =>
        (b.textContent || "").trim().slice(0, 40)
      ),
    }));
    verdict("panel", "FAIL", `no floating panel; ${JSON.stringify(hint)}`);
    process.exit(1);
  }
  verdict(
    "panel",
    "PASS",
    `${panel.title} geo=${panel.x},${panel.y} ${panel.w}×${panel.h} handle=${panel.handleX},${panel.handleY}`
  );

  const spineW = Math.round(Math.min(168, Math.max(86, vp.vw * 0.045)));
  const workLeft = PAD_X + spineW;
  const workRight = vp.vw - PAD_X;
  const enterLeftX = workLeft + ENTER; // first enter edge at ≤ this
  const midY = Math.round(vp.vh * 0.45);

  // --- 1) Catch radius: sweep toward left edge, find first preview ---
  await page.mouse.move(panel.handleX, panel.handleY);
  await page.mouse.down();
  await page.waitForTimeout(30);
  // Start well inside (no snap), move left in 4px steps
  let engagedAt = null;
  const startX = Math.min(panel.handleX, workLeft + 200);
  await page.mouse.move(startX, midY, { steps: 8 });
  for (let x = startX; x >= workLeft + 4; x -= 4) {
    await page.mouse.move(x, midY);
    await page.waitForTimeout(20);
    const prev = await page.evaluate(previewProbe);
    if (prev && engagedAt == null) {
      engagedAt = x;
      break;
    }
  }
  // Hold for screenshot with preview
  const previewOn = await page.evaluate(previewProbe);
  await page.screenshot({
    path: path.join(EVIDENCE, "01-preview-left-half.png"),
    type: "png",
  });
  await page.mouse.up();
  await page.waitForTimeout(500);

  if (engagedAt == null) {
    verdict("catch-radius", "FAIL", "preview never engaged on left sweep");
  } else {
    const delta = engagedAt - workLeft;
    // Expect engage near ENTER (48); allow ±12px sampling slack
    const ok = delta >= ENTER - 16 && delta <= ENTER + 20;
    verdict(
      "catch-radius",
      ok ? "PASS" : "PARTIAL",
      `engaged at pointer.x=${engagedAt} (dist from work.x=${delta}px; expect ~${ENTER}). preview=${JSON.stringify(previewOn)}`
    );
  }

  // Re-acquire handle after possible settle
  panel = (await anyPanel(panel.title)) || (await anyPanel());

  // --- 2) Hysteresis stickiness: enter left, wobble inward past ENTER but under EXIT ---
  await page.mouse.move(panel.handleX, panel.handleY);
  await page.mouse.down();
  await page.waitForTimeout(30);
  // Engage left half
  await page.mouse.move(workLeft + 20, midY, { steps: 20 });
  await page.waitForTimeout(40);
  const stickyIn = await page.evaluate(previewProbe);
  // Wobble to workLeft + ENTER + 12 (outside enter, inside exit) — should STILL stick
  const wobbleX = workLeft + ENTER + 12; // 76; exit is 72... wait EXIT=72, ENTER+12=76 > 72
  // Use ENTER + 8 = 56 which is still < EXIT 72
  const holdX = workLeft + ENTER + 8; // 72 exactly at boundary — use +6 → 70
  const stickyHoldX = workLeft + ENTER + 6; // 70 < 72 exit
  await page.mouse.move(stickyHoldX, midY + 4, { steps: 6 });
  await page.waitForTimeout(40);
  const stickyHold = await page.evaluate(previewProbe);
  // Clear past exit
  const clearX = workLeft + EXIT + 30; // 118
  await page.mouse.move(clearX, midY, { steps: 10 });
  await page.waitForTimeout(40);
  const stickyOut = await page.evaluate(previewProbe);
  await page.mouse.up();
  await page.waitForTimeout(200);

  if (!stickyIn) {
    verdict("hysteresis", "FAIL", "could not establish sticky preview");
  } else if (!stickyHold) {
    verdict(
      "hysteresis",
      "FAIL",
      `lost preview at x=${stickyHoldX} (should hold until exit ${EXIT})`
    );
  } else if (stickyOut) {
    verdict(
      "hysteresis",
      "PARTIAL",
      `held at ${stickyHoldX} ok, but still preview at clear x=${clearX}`
    );
  } else {
    verdict(
      "hysteresis",
      "PASS",
      `held at x=${stickyHoldX} (enter+6), cleared by x=${clearX}`
    );
  }

  // --- 3) Top strip thirds ---
  panel = (await anyPanel(panel?.title)) || (await anyPanel()) || panel;
  await page.mouse.move(panel.handleX, panel.handleY);
  await page.mouse.down();
  await page.waitForTimeout(30);
  const topY = PAD_TOP + 20;
  const thirdW = (vp.vw - PAD_X * 2) / 3;
  const leftThirdX = workLeft + Math.round(thirdW * 0.5);
  const centerThirdX = workLeft + Math.round(thirdW * 1.5);
  const rightThirdX = workLeft + Math.round(thirdW * 2.5);

  await page.mouse.move(leftThirdX, topY, { steps: 16 });
  await page.waitForTimeout(50);
  const tL = await page.evaluate(previewProbe);
  await page.mouse.move(centerThirdX, topY, { steps: 12 });
  await page.waitForTimeout(50);
  const tC = await page.evaluate(previewProbe);
  await page.mouse.move(rightThirdX, topY, { steps: 12 });
  await page.waitForTimeout(50);
  const tR = await page.evaluate(previewProbe);
  await page.screenshot({
    path: path.join(EVIDENCE, "03-preview-right-third.png"),
    type: "png",
  });
  // Drop into right third for settle shot
  await page.mouse.up();
  await page.waitForTimeout(120);
  // Mid-settle screenshot
  await page.screenshot({
    path: path.join(EVIDENCE, "04-settle-third-mid.png"),
    type: "png",
  });
  await page.waitForTimeout(400);
  await page.screenshot({
    path: path.join(EVIDENCE, "05-settle-third-done.png"),
    type: "png",
  });

  const afterThird =
    (await anyPanel(panel?.title)) || (await anyPanel());

  const expectThirdW = Math.floor((vp.vw - workLeft - PAD_X) / 3);
  // right-third width = work.width - third*2
  const expectRightThirdW = vp.vw - workLeft - PAD_X - expectThirdW * 2;
  const thirdsOk =
    tL &&
    tC &&
    tR &&
    tL.x < tC.x &&
    tC.x < tR.x &&
    afterThird &&
    Math.abs(afterThird.w - expectRightThirdW) < 24 &&
    afterThird.x > vp.vw * 0.55;

  verdict(
    "top-strip-thirds",
    thirdsOk ? "PASS" : tL && tC && tR ? "PARTIAL" : "FAIL",
    `previews L/C/R=${!!tL}/${!!tC}/${!!tR} widths=${tL?.w}/${tC?.w}/${tR?.w}; afterDrop=${afterThird?.x},${afterThird?.y} ${afterThird?.w}×${afterThird?.h}`
  );

  // --- 4) Spring settle — left half drop, sample mid-geometry ---
  panel = (await anyPanel("Command Deck")) || afterThird || panel;
  await page.mouse.click(panel.handleX, panel.handleY);
  await page.waitForTimeout(80);
  panel = (await anyPanel("Command Deck")) || panel;
  await page.mouse.move(panel.handleX, panel.handleY);
  await page.mouse.down();
  await page.waitForTimeout(30);
  await page.mouse.move(workLeft + 24, midY, { steps: 20 });
  await page.waitForTimeout(40);
  await page.mouse.up();
  // Sample ~80ms into spring
  await page.waitForTimeout(80);
  const midSettle = await anyPanel("Command Deck");
  await page.screenshot({
    path: path.join(EVIDENCE, "02-settle-half-mid.png"),
    type: "png",
  });
  await page.waitForTimeout(450);
  const endSettle = await anyPanel("Command Deck");
  const expectHalfW = Math.floor((vp.vw - workLeft - PAD_X) / 2);
  const movedDuringSpring =
    midSettle &&
    endSettle &&
    (Math.abs(midSettle.w - endSettle.w) > 2 ||
      Math.abs(midSettle.x - endSettle.x) > 2);
  const landedHalf =
    endSettle &&
    Math.abs(endSettle.w - expectHalfW) < 40 &&
    endSettle.x <= workLeft + 12;
  if (landedHalf) {
    verdict(
      "spring-settle",
      movedDuringSpring ? "PASS" : "PARTIAL",
      `mid=${JSON.stringify({ x: midSettle?.x, w: midSettle?.w })} end=${JSON.stringify({ x: endSettle?.x, w: endSettle?.w })} expectHalfW≈${expectHalfW}; ${movedDuringSpring ? "geometry changed during settle window" : "landed correctly but mid≈end (spring may be too fast to sample at 80ms)"}`
    );
  } else {
    verdict(
      "spring-settle",
      "FAIL",
      `mid=${JSON.stringify(midSettle)} end=${JSON.stringify(endSettle)}`
    );
  }

  // Reduced motion — emulate and spot-check near-instant
  await page.emulateMedia({ reducedMotion: "reduce" });
  panel = (await anyPanel("Command Deck")) || panel;
  await page.mouse.move(panel.handleX, panel.handleY);
  await page.mouse.down();
  await page.mouse.move(Math.round(vp.vw / 2), Math.round(vp.vh / 2), {
    steps: 12,
  });
  await page.mouse.up();
  await page.waitForTimeout(100);
  panel = (await anyPanel("Command Deck")) || panel;
  const t0 = Date.now();
  await page.mouse.move(panel.handleX, panel.handleY);
  await page.mouse.down();
  await page.mouse.move(workRight - 20, midY, { steps: 16 });
  await page.mouse.up();
  await page.waitForTimeout(50);
  const rmEnd = await anyPanel("Command Deck");
  const rmElapsed = Date.now() - t0;
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const expectRightHalfX = workLeft + expectHalfW;
  const rmOk =
    rmEnd &&
    Math.abs(rmEnd.w - expectHalfW) < 50 &&
    rmEnd.x >= expectRightHalfX - 30;
  verdict(
    "reduced-motion-settle",
    rmOk ? "PASS" : "PARTIAL",
    `elapsed≈${rmElapsed}ms end=${JSON.stringify({ x: rmEnd?.x, w: rmEnd?.w })} (emulateMedia; FloatingPanel reads reduced once per mount — near-instant not fully proven via CDP)`
  );

  // --- 5) Non-snap mid-canvas ---
  panel = (await anyPanel(panel?.title)) || (await anyPanel()) || panel;
  const freeX = Math.round(vp.vw * 0.42);
  const freeY = Math.round(vp.vh * 0.4);
  await page.mouse.move(panel.handleX, panel.handleY);
  await page.mouse.down();
  await page.mouse.move(freeX, freeY, { steps: 18 });
  const midPrev = await page.evaluate(previewProbe);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const freePanel = (await anyPanel(panel?.title)) || (await anyPanel());
  const noFalseSnap =
    !midPrev &&
    freePanel &&
    Math.abs(freePanel.w - expectHalfW) > 40; // not still half width from prior... actually it might still be half from last snap
  // Better: check position near free drop — panel follows pointer offset from handle
  // After free release, x should not jump to PAD_X or right-half origin
  const notSnappedLeft = freePanel && freePanel.x > workLeft + 80;
  const notSnappedRight = freePanel && freePanel.x < expectRightHalfX - 40;
  verdict(
    "non-snap-drag",
    !midPrev && notSnappedLeft && notSnappedRight ? "PASS" : "PARTIAL",
    `previewDuringMid=${!!midPrev} after=${freePanel?.x},${freePanel?.y} ${freePanel?.w}×${freePanel?.h}`
  );

  // --- 6) Resize path instant (no settle spring) ---
  panel = (await anyPanel("Command Deck")) || freePanel || (await anyPanel());
  // Snap to left-half so SE handle sits on-canvas (half height fills work area at y=PAD_TOP)
  await page.mouse.click(panel.handleX, panel.handleY);
  await page.waitForTimeout(40);
  panel = (await anyPanel("Command Deck")) || panel;
  await page.mouse.move(panel.handleX, panel.handleY);
  await page.mouse.down();
  await page.mouse.move(workLeft + 20, midY, { steps: 14 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  panel = (await anyPanel("Command Deck")) || panel;
  const resizeStart = await page.evaluate(() => {
    const bars = [...document.querySelectorAll(".cursor-grab")];
    const bar = bars.find((b) => (b.textContent || "").includes("Command Deck"));
    const shell = bar?.closest(".absolute.flex.flex-col");
    const handle = shell?.querySelector(".cursor-se-resize");
    if (!handle) return null;
    const r = handle.getBoundingClientRect();
    if (r.width < 1) return null;
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(Math.min(r.top + r.height / 2, window.innerHeight - 6)),
      bottom: Math.round(r.bottom),
      vh: window.innerHeight,
    };
  });
  if (!resizeStart || resizeStart.bottom > resizeStart.vh + 2) {
    verdict(
      "resize-path",
      "PARTIAL",
      `SE handle off-canvas or missing; panel=${panel?.x},${panel?.y} ${panel?.w}×${panel?.h} handle=${JSON.stringify(resizeStart)}`
    );
  } else {
    const before = await anyPanel("Command Deck");
    await page.mouse.move(resizeStart.x, resizeStart.y);
    await page.mouse.down();
    // Grow width only (height already maxed by half-snap)
    await page.mouse.move(resizeStart.x + 160, resizeStart.y, { steps: 14 });
    await page.waitForTimeout(40);
    const during = await anyPanel("Command Deck");
    await page.mouse.up();
    await page.waitForTimeout(40);
    const after = await anyPanel("Command Deck");
    await page.waitForTimeout(250);
    const afterSettleWindow = await anyPanel("Command Deck");
    const grew = during && before && during.w > before.w + 40;
    const noPostJump =
      after &&
      afterSettleWindow &&
      Math.abs(after.w - afterSettleWindow.w) <= 2 &&
      Math.abs(after.h - afterSettleWindow.h) <= 2;
    verdict(
      "resize-path",
      grew && noPostJump ? "PASS" : "PARTIAL",
      `before=${before?.w}×${before?.h} during=${during?.w}×${during?.h} after=${after?.w}×${after?.h} post250=${afterSettleWindow?.w}×${afterSettleWindow?.h}`
    );
  }

  // Summary file
  const summary = {
    when: new Date().toISOString(),
    viewport: vp,
    thresholds: { enter: ENTER, exit: EXIT },
    results,
    evidenceDir: EVIDENCE,
    screenshots: fs
      .readdirSync(EVIDENCE)
      .filter((f) => f.endsWith(".png")),
  };
  fs.writeFileSync(
    path.join(EVIDENCE, "RESULTS.json"),
    JSON.stringify(summary, null, 2)
  );

  console.log("\n=== CHECKLIST ===");
  for (const r of results) {
    if (
      [
        "catch-radius",
        "hysteresis",
        "top-strip-thirds",
        "spring-settle",
        "reduced-motion-settle",
        "non-snap-drag",
        "resize-path",
      ].includes(r.name)
    ) {
      console.log(`${r.status}\t${r.name}\t${r.detail}`);
    }
  }

  // Keep CDP session; do not close browser (Flow owns it)
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

