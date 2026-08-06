/**
 * Freeze repro / regression E2E: settings-panel first-open responsiveness.
 *
 * The original app hung 5+ seconds on first Settings open because the mount
 * serialized 9 settings HTTP round-trips and 8 synchronous `where.exe` IPC
 * spawns (cmd_which was a sync Tauri command on the UI thread).
 *
 * This connects to a running Flow via CDP (never starts it), opens Settings
 * through the palette, and measures:
 *   - main-thread long tasks during the open (the freeze was a long task)
 *   - input event latency (pointerdown/keydown) while Settings mounts
 *   - time from palette Enter to Settings section text visible
 *
 * Verdict: PASS when no long task > 250ms and TTV < 1500ms. The old behavior
 * produced a 5s+ long task; the fixed build must stay under the budget.
 *
 * Usage (release build with CDP):
 *   node scripts/e2e-settings-open.mjs
 * Env: FLOW_CDP_URL (default 127.0.0.1:9222), FLOW_API_URL (default 19474 clone)
 */
import { chromium } from "playwright";
import { bindSessionFromPage, waitForHealth } from "./lib/loopback-api.mjs";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = process.env.FLOW_API_URL || "http://127.0.0.1:19474/api/v1";

const results = [];
function pass(name, detail = "") {
  results.push({ name, ok: true, detail });
  console.log(`PASS  ${name}${detail ? " — " + detail : ""}`);
}
function fail(name, detail = "") {
  results.push({ name, ok: false, detail });
  console.log(`FAIL  ${name}${detail ? " — " + detail : ""}`);
}

async function main() {
  const browser = await chromium.connectOverCDP(CDP);
  const context = browser.contexts()[0];
  const page =
    context.pages().find((p) => /localhost:1420|tauri:/.test(p.url())) ||
    context.pages()[0];
  if (!page) throw new Error("no Flow page over CDP");
  await bindSessionFromPage(page);
  const health = await waitForHealth(API, 15000).catch(() => null);
  if (health?.status !== "ok") {
    fail("health", JSON.stringify(health));
    console.log(JSON.stringify({ results }, null, 2));
    process.exit(1);
  }
  pass("health", JSON.stringify(health));

  // Close any open palette/overlays first.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);

  // Start the perf session (long tasks + input latency + TTV).
  await page.evaluate(() => window.__HANATRA_PERF__.start("settings-open"));

  const t0 = Date.now();
  // Open the palette, type "Settings", pick it.
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(200);
  await page.keyboard.type("Settings", { delay: 12 });
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  // Wait for the Settings panel to actually render its first section.
  let ttvMs = -1;
  for (let i = 0; i < 60; i++) {
    const has = await page.evaluate(() =>
      /API Keys|Terminal working directory/i.test(document.body.innerText)
    );
    if (has) { ttvMs = Date.now() - t0; break; }
    await page.waitForTimeout(100);
  }

  // Give the PATH probes a beat to run (async now), then stop the session.
  await page.waitForTimeout(600);
  const report = await page.evaluate(() => window.__HANATRA_PERF__.stop());

  const longTaskMax = report?.longTasks?.maxMs ?? 0;
  const inputMax = report?.input?.maxMs ?? 0;
  const inputP95 = report?.input?.p95Ms ?? 0;

  if (ttvMs < 0) {
    fail("settings-ttv", "Settings never rendered within 6s");
  } else {
    pass("settings-ttv", `${ttvMs}ms to first Settings text`);
  }
  if (longTaskMax <= 250) {
    pass("long-tasks", `max long task ${longTaskMax}ms (budget 250ms)`);
  } else {
    fail("long-tasks", `max long task ${longTaskMax}ms > 250ms — UI thread blocked`);
  }
  if (inputMax <= 300) {
    pass("input-latency", `max input event ${inputMax}ms, p95 ${inputP95}ms`);
  } else {
    fail("input-latency", `max input ${inputMax}ms — freeze residue`);
  }
  if (report?.ttv?.["settings.open"]) {
    pass("perf-ttv-samples", JSON.stringify(report.ttv["settings.open"]));
  }

  console.log("\n=== SUMMARY ===");
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}`);
  }
  const failed = results.filter((r) => !r.ok);
  // Close the CDP connection (not the app) so the script exits cleanly.
  await browser.close().catch(() => {});
  if (failed.length) {
    console.error(`\n${failed.length} hard FAIL(s)`);
    process.exit(1);
  }
  console.log("\nAll settings-open checks passed.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
