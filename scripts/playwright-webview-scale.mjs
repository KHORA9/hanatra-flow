/**
 * Playwright verification: native child-webview bounds fill HANATRA Flow.
 *
 * Connects to Tauri WebView2 via CDP (:9222), opens chat.z.ai, then checks:
 *  1) Floating panel occupies most of the CSS viewport
 *  2) Latest hanatra-flow.log SET_BOUNDS physical size ≈ content rect × DPR
 *  3) Child page target exists in CDP
 */
import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "..", "smoke-09-scale-after.png");
const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const LOG = path.join(os.homedir(), "AppData", "Local", "hanatra-flow", "hanatra-flow.log");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function latestPhysBounds(logText) {
  const re =
    /\[wv\] (?:SET_BOUNDS|OPEN\(create\)) \S+ phys=\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)/g;
  let m;
  let last = null;
  while ((m = re.exec(logText))) {
    last = {
      x: Number(m[1]),
      y: Number(m[2]),
      w: Number(m[3]),
      h: Number(m[4]),
    };
  }
  return last;
}

async function main() {
  const browser = await chromium.connectOverCDP(CDP);
  const context = browser.contexts()[0];
  assert(context, "no browser context from CDP");

  const page =
    context.pages().find((p) => /localhost:1420|tauri:\/\//.test(p.url())) ||
    context.pages()[0];
  assert(page, "No Flow page attached via CDP");

  await page.bringToFront().catch(() => {});
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);

  // Persisted cascade/tile layouts keep chat.z.ai small. openPanel only focuses
  // that panel (even if minimized), so restore → close → reopen for defaultSizeFor.
  async function paletteRun(label) {
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(250);
    await page.keyboard.type(label, { delay: 12 });
    await page.waitForTimeout(180);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
  }

  await paletteRun("Restore all panels");

  for (let i = 0; i < 4; i++) {
    const closed = await page.evaluate(() => {
      const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" || s.display === "none") return false;
        const r = el.getBoundingClientRect();
        if (r.width < 200 || r.height < 150) return false;
        const title = (el.firstElementChild?.textContent || "").slice(0, 60);
        return /z\.ai|chat\.z|Browser/i.test(title);
      });
      const top = abs.filter((el) => !abs.some((o) => o !== el && o.contains(el)));
      let n = 0;
      for (const el of top) {
        const btns = el.firstElementChild?.querySelectorAll("button");
        const closeBtn = btns && btns[btns.length - 1];
        if (closeBtn instanceof HTMLElement) {
          closeBtn.click();
          n += 1;
        }
      }
      return n;
    });
    if (!closed) break;
    await page.waitForTimeout(350);
  }

  const before = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").length : 0;

  await paletteRun("Open chat.z.ai");
  await page.waitForTimeout(1600);

  const metrics = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const dpr = window.devicePixelRatio || 1;

    // Prefer a panel whose title bar mentions chat.z.ai / z.ai
    const titled = Array.from(document.querySelectorAll("div")).filter((el) => {
      const s = getComputedStyle(el);
      if (s.position !== "absolute" || s.display === "none") return false;
      const t = (el.textContent || "").slice(0, 80);
      const r = el.getBoundingClientRect();
      return r.width > 400 && r.height > 250 && /z\.ai|chat\.z|Browser/i.test(t);
    });
    titled.sort(
      (a, b) =>
        b.getBoundingClientRect().width * b.getBoundingClientRect().height -
        a.getBoundingClientRect().width * a.getBoundingClientRect().height
    );

    const panelEl = titled[0];
    if (!panelEl) {
      return { ok: false, reason: "webview panel not found", vw, vh, dpr };
    }
    const pr = panelEl.getBoundingClientRect();

    // Largest content-ish child below the title bar
    let content = null;
    let best = 0;
    for (const child of panelEl.querySelectorAll("div")) {
      const r = child.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > best && r.width > 300 && r.height > 180 && r.top >= pr.top + 28) {
        best = area;
        content = { x: r.left, y: r.top, w: r.width, h: r.height };
      }
    }

    return {
      ok: true,
      vw,
      vh,
      dpr,
      panel: { x: pr.left, y: pr.top, w: pr.width, h: pr.height },
      content,
      expectedPhys: content
        ? {
            x: Math.round(content.x * dpr),
            y: Math.round(content.y * dpr),
            w: Math.round(content.w * dpr),
            h: Math.round(content.h * dpr),
          }
        : null,
    };
  });

  console.log(JSON.stringify(metrics, null, 2));
  assert(metrics.ok, metrics.reason || "panel open failed");

  const widthRatio = metrics.panel.w / metrics.vw;
  const heightRatio = metrics.panel.h / metrics.vh;
  console.log(`panel ratios w=${widthRatio.toFixed(3)} h=${heightRatio.toFixed(3)}`);
  assert(widthRatio >= 0.55, `panel too narrow: ${widthRatio}`);
  assert(heightRatio >= 0.55, `panel too short: ${heightRatio}`);
  assert(metrics.panel.x >= -2 && metrics.panel.y >= -2, "panel origin outside Flow");
  assert(metrics.panel.x + metrics.panel.w <= metrics.vw + 4, "panel overflows right");
  assert(metrics.panel.y + metrics.panel.h <= metrics.vh + 4, "panel overflows bottom");

  // Child webview page should appear in CDP target list
  const targets = await (await fetch(`${CDP}/json/list`)).json();
  const child = targets.find((t) => /chat\.z\.ai|z\.ai/i.test(t.url || t.title || ""));
  console.log(
    "cdp child:",
    child && { title: child.title, url: child.url, type: child.type }
  );
  assert(child, "no chat.z.ai child webview target in CDP");

  // Log must show physical bounds ≈ content × dpr (within a few px)
  const logText = fs.readFileSync(LOG, "utf8").slice(Math.max(0, before - 200));
  const phys = latestPhysBounds(fs.readFileSync(LOG, "utf8"));
  console.log("log phys bounds", phys);
  assert(phys, "no phys= bounds in log after open");
  assert(phys.w >= 900, `child phys width ${phys.w} < 900 (still too small)`);
  assert(phys.h >= 400, `child phys height ${phys.h} < 400`);

  if (metrics.expectedPhys) {
    const dw = Math.abs(phys.w - metrics.expectedPhys.w);
    const dh = Math.abs(phys.h - metrics.expectedPhys.h);
    console.log(`delta vs content×dpr dw=${dw} dh=${dh}`);
    // Width must match tightly — height can differ by title/url/quicklink chrome
    // depending which descendant the DOM walk picks as "content".
    assert(dw <= 8, `width mismatch log vs content×dpr: ${dw}`);
    assert(dh <= 160, `height mismatch log vs content×dpr: ${dh}`);
  }

  // Must fill most of the Flow client (physical).
  const clientW = metrics.vw * metrics.dpr;
  const clientH = metrics.vh * metrics.dpr;
  const fillW = phys.w / clientW;
  const fillH = phys.h / clientH;
  console.log(`child fill of client w=${fillW.toFixed(3)} h=${fillH.toFixed(3)}`);
  assert(fillW >= 0.7, `child width fill ${fillW} < 0.7`);
  assert(fillH >= 0.45, `child height fill ${fillH} < 0.45`);

  // Regression guard: old bug wrote ~half-size CSS as physical (≈620 on this box)
  assert(phys.w > 900, `regression: phys width ${phys.w} looks like pre-DPR half-size`);

  await page.screenshot({ path: OUT });
  console.log("PASS saved", OUT);
  await browser.close();
}

main().catch((err) => {
  console.error("FAIL", err);
  process.exit(1);
});
