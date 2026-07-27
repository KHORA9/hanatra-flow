/** Quick embed-focus recheck — run from hanatra-flow so playwright resolves. */
import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LOG = path.join(os.homedir(), "AppData", "Local", "hanatra-flow", "hanatra-flow.log");
const beforeText = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8") : "";
const beforeFocus = (beforeText.match(/\[wv\] FOCUS /g) || []).length;

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page =
  ctx.pages().find((p) => /localhost:1420|tauri/.test(p.url())) || ctx.pages()[0];

async function pal(label) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(250);
  await page.keyboard.type(label, { delay: 8 });
  await page.waitForTimeout(180);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(450);
}

await page.bringToFront().catch(() => {});
await pal("Open chat.z.ai");
await page.waitForTimeout(900);
await pal("Minimize others");
await page.waitForTimeout(500);
await pal("Open Qwen Chat");
await page.waitForTimeout(900);
await pal("Tile panels 2-up");
await page.waitForTimeout(1100);

for (const idx of [0, 1]) {
  await page.evaluate((i) => {
    const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
      if (!(el instanceof HTMLElement)) return false;
      const s = getComputedStyle(el);
      if (s.position !== "absolute" || s.display === "none") return false;
      const r = el.getBoundingClientRect();
      if (r.width < 150 || r.height < 100) return false;
      const title = (el.firstElementChild?.textContent || "").slice(0, 80);
      return /z\.ai|qwen|Browser|chat\.z|Qwen/i.test(title);
    });
    const top = abs.filter((el) => !abs.some((o) => o !== el && o.contains(el)));
    const el = top[i];
    if (el) {
      const bar = el.firstElementChild || el;
      bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      bar.click();
    }
  }, idx);
  await page.waitForTimeout(1000);
}

const afterText = fs.readFileSync(LOG, "utf8");
const afterFocus = (afterText.match(/\[wv\] FOCUS /g) || []).length;
const last = afterText
  .split(/\r?\n/)
  .filter((l) => /\[wv\] FOCUS /.test(l))
  .slice(-5);
const boundsTail = afterText
  .split(/\r?\n/)
  .filter((l) => /SET_BOUNDS wv-panel/.test(l) && !/phys=\(0,0,0,0\)/.test(l))
  .slice(-6);

console.log(
  JSON.stringify(
    {
      beforeFocus,
      afterFocus,
      delta: afterFocus - beforeFocus,
      lastFocus: last,
      recentNonZeroBounds: boundsTail,
    },
    null,
    2
  )
);
process.exit(0);
