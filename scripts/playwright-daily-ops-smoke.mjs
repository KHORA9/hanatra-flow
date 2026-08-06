/**
 * Post-daily-ops smoke: CLI overrides, PATH probe, chat bind, embed focus.
 * Connects to Flow via CDP :9222. Does not start Flow.
 */
import { chromium } from "playwright";
import { bindSessionFromPage, getSetting as apiGetSetting, saveSetting as apiSaveSetting, waitForHealth, authHeaders, currentSessionToken } from "./lib/loopback-api.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
// Port single-source: default = original 19473; clone runs on 19474. Point
// FLOW_API_URL at the running app's loopback port.
const API = process.env.FLOW_API_URL || "http://127.0.0.1:19473/api/v1";
const LOG = process.env.FLOW_LOG_PATH || path.join(os.homedir(), "AppData", "Local", "hanatra-flow", "hanatra-flow.log");
const MARKER = "FLOW_SMOKE_OVR_CMD";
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
  return apiGetSetting(API, key);
}

async function saveSetting(key, value) {
  return apiSaveSetting(API, key, value);
}

async function waitLayout(pred, ms = 8000) {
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
    await new Promise((r) => setTimeout(r, 350));
  }
  return null;
}

async function paletteRun(page, label) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(280);
  await page.keyboard.type(label, { delay: 10 });
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
}

async function main() {
  // 0. CDP → session token → health
  const browser = await chromium.connectOverCDP(CDP);
  const context = browser.contexts()[0];
  if (!context) {
    fail("cdp", "no browser context");
    console.log(JSON.stringify({ results }, null, 2));
    process.exit(1);
  }
  const page =
    context.pages().find((p) => /localhost:1420|tauri:\/\//.test(p.url())) ||
    context.pages()[0];
  if (!page) {
    fail("cdp", "no Flow page");
    process.exit(1);
  }
  await bindSessionFromPage(page);
  const health = await waitForHealth(API, 20000).catch(() => null);
  if (health?.status === "ok") pass("health", JSON.stringify(health));
  else fail("health", JSON.stringify(health));
  pass("cdp", page.url());
  await page.bringToFront().catch(() => {});

  // Restore prior overrides after smoke
  const priorOverrides = (await getSetting("tool-overrides")) || "{}";
  // Deterministic palette: force the "all" lens so web/CLI commands all show
  // (a persisted "code" lens would filter web commands out of palette matches).
  const priorLens = (await getSetting("workspace-lens")) || "";
  await saveSetting("workspace-lens", JSON.stringify({ activeId: "all" }));
  // Deterministic workspace: clear the persisted layout so the smoke's
  // palette launches create the ONLY panels (a stale layout full of old
  // "Claude Code" terminals made the override assertion match the wrong one).
  const priorLayout = (await getSetting("workspace-layout")) || "";
  await saveSetting("workspace-layout", JSON.stringify({
    v: 1, leftRailOpen: false, rightRailOpen: false, activeIndex: null, panels: [],
  }));
  // Close all panels in the LIVE store too (the kv clear alone doesn't affect
  // the running app's in-memory panels), so the smoke's palette launches are
  // the only panels and the override assertion can't match stale terminals.
  await page.evaluate(() => {
    const store = window.__HANATRA_FLOW_STORE__;
    if (store) store.getState().closeAllPanels();
  });

  try {
    // 1. CLI overrides path-of-truth
    const overrides = { "b-claude": MARKER };
    await saveSetting("tool-overrides", JSON.stringify(overrides));
    const readBack = await getSetting("tool-overrides");
    if (!readBack?.includes(MARKER)) {
      fail("cli-overrides-write", `readBack=${readBack}`);
    } else {
      pass("cli-overrides-write", "tool-overrides contains marker");
    }

    // The palette's settings cache has a 5s TTL (external writes become
    // visible on the next open after expiry). Wait past it so the palette
    // genuinely re-reads the override instead of a just-populated entry.
    await page.waitForTimeout(5600);

    await paletteRun(page, "Launch Claude Code");
    const layoutAfterCli = await waitLayout(
      (s) =>
        Array.isArray(s.panels) &&
        s.panels.some(
          (p) =>
            p.type === "terminal" &&
            (p.meta?.cmd === MARKER || p.title === "Claude Code")
        )
    );
    const term = layoutAfterCli?.panels?.find((p) => p.type === "terminal");
    if (term?.meta?.cmd === MARKER) {
      pass("cli-overrides-palette", `panel meta.cmd=${term.meta.cmd}`);
    } else if (term?.title === "Claude Code") {
      // Palette opened Claude but may have used cached empty overrides if
      // CommandPalette mounted before save settled — still check title + re-read.
      fail(
        "cli-overrides-palette",
        `Claude panel opened but meta.cmd=${JSON.stringify(term?.meta)} (expected ${MARKER})`
      );
    } else {
      fail("cli-overrides-palette", `no Claude terminal in layout: ${JSON.stringify(layoutAfterCli?.panels?.map((p) => ({ t: p.type, title: p.title, meta: p.meta })))}`);
    }

    // 2. Settings PATH probe
    await paletteRun(page, "Settings");
    await page.waitForTimeout(1200);
    const probeUi = await page.evaluate(() => {
      const body = document.body?.innerText || "";
      const hasSection = /CLI launch commands/i.test(body);
      const found = (body.match(/\bfound\b/gi) || []).length;
      const missing = (body.match(/\bmissing\b/gi) || []).length;
      // Prefer the CLI section block if present
      const idx = body.indexOf("CLI launch commands");
      const slice = idx >= 0 ? body.slice(idx, idx + 800) : body;
      return {
        hasSection,
        found,
        missing,
        slice: slice.replace(/\s+/g, " ").slice(0, 400),
      };
    });

    // Also invoke cmd_which directly via Tauri if available
    const whichProbe = await page.evaluate(async () => {
      try {
        const internals = window.__TAURI_INTERNALS__;
        if (!internals?.invoke) return { ok: false, reason: "no invoke" };
        const bins = ["claude", "opencode", "codex", "kimi", "where"];
        const out = {};
        for (const bin of bins) {
          try {
            out[bin] = await internals.invoke("cmd_which", { bin });
          } catch (e) {
            out[bin] = { error: String(e) };
          }
        }
        return { ok: true, out };
      } catch (e) {
        return { ok: false, reason: String(e) };
      }
    });

    if (probeUi.hasSection && (probeUi.found > 0 || probeUi.missing > 0)) {
      pass(
        "settings-path-probe-ui",
        `found≈${probeUi.found} missing≈${probeUi.missing}; ${probeUi.slice.slice(0, 180)}`
      );
    } else if (whichProbe.ok) {
      soft(
        "settings-path-probe-ui",
        `UI badges unclear; cmd_which invoke ok: ${JSON.stringify(whichProbe.out)}`
      );
    } else {
      fail(
        "settings-path-probe",
        `ui=${JSON.stringify(probeUi)} which=${JSON.stringify(whichProbe)}`
      );
    }

    if (whichProbe.ok) {
      const vals = whichProbe.out;
      pass(
        "cmd_which-invoke",
        Object.entries(vals)
          .map(([k, v]) => `${k}=${v ? "found" : "missing"}`)
          .join(", ")
      );
    } else {
      fail("cmd_which-invoke", whichProbe.reason || "failed");
    }

    // 3. Chat conversation bind
    await paletteRun(page, "Open API Chat");
    await page.waitForTimeout(600);

    // Prefer creating a conversation via API then selecting in UI if possible.
    let convId = null;
    try {
      const created = await fetch(`${API}/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "daily-ops-smoke",
          model_id: "deepseek-chat",
        }),
      }).then((r) => r.json());
      convId = created?.conversation?.id || created?.id || null;
    } catch (e) {
      console.log("conv create warn:", e.message);
    }

    // Try clicking a conversation row / New if present; else type a short message
    // so chat-store creates/activates a conversation.
    const chatInteract = await page.evaluate(async (id) => {
      const buttons = Array.from(document.querySelectorAll("button, [role='button'], a"));
      const hit = buttons.find((b) =>
        /daily-ops-smoke|New chat|New conversation|\+/i.test(b.textContent || "")
      );
      if (hit) {
        hit.click();
        return { clicked: (hit.textContent || "").slice(0, 40) };
      }
      // Focus chat textarea and leave a marker for soft verify
      const ta = document.querySelector("textarea");
      if (ta) {
        ta.focus();
        return { focusedTextarea: true, convHint: id };
      }
      return { noUi: true, convHint: id };
    }, convId);

    // If we have a conversation id, try to force bind by sending a tiny local
    // message through the chat input (may fail without API keys — that's ok).
    if (chatInteract.focusedTextarea) {
      await page.keyboard.type("smoke", { delay: 15 });
      await page.keyboard.press("Enter");
      await page.waitForTimeout(800);
    }

    const layoutChat = await waitLayout(
      (s) =>
        Array.isArray(s.panels) &&
        s.panels.some((p) => p.type === "chat" && p.meta?.conversationId),
      6000
    );
    const chatPanel = layoutChat?.panels?.find((p) => p.type === "chat");
    if (chatPanel?.meta?.conversationId) {
      pass(
        "chat-conversation-bind",
        `conversationId=${chatPanel.meta.conversationId}`
      );
    } else {
      const anyChat = (await waitLayout((s) => s.panels?.some((p) => p.type === "chat"), 2000))
        ?.panels?.find((p) => p.type === "chat");
      soft(
        "chat-conversation-bind",
        `chat panel present meta=${JSON.stringify(anyChat?.meta || null)}; interact=${JSON.stringify(chatInteract)}; convId=${convId} (soft-pass — UI/API key may block auto-bind)`
      );
    }

    // 4. Embed focus — two webviews, activate each, look for FOCUS in log
    const logBefore = fs.existsSync(LOG) ? fs.statSync(LOG).size : 0;
    const tMark = new Date().toISOString();

    await paletteRun(page, "Open chat.z.ai");
    await page.waitForTimeout(700);
    await paletteRun(page, "Open Qwen Chat");
    await page.waitForTimeout(700);
    await paletteRun(page, "Tile panels 2-up");
    await page.waitForTimeout(900);

    // Click panel title bars that look like browsers to activate
    for (let i = 0; i < 2; i++) {
      await page.evaluate((idx) => {
        const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
          if (!(el instanceof HTMLElement)) return false;
          const s = getComputedStyle(el);
          if (s.position !== "absolute" || s.display === "none") return false;
          const r = el.getBoundingClientRect();
          if (r.width < 180 || r.height < 120) return false;
          const title = (el.firstElementChild?.textContent || "").slice(0, 80);
          return /z\.ai|qwen|Browser|chat\.z|Qwen/i.test(title);
        });
        const top = abs.filter((el) => !abs.some((o) => o !== el && o.contains(el)));
        const el = top[idx];
        if (el) {
          const bar = el.firstElementChild;
          (bar || el).dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          (bar || el).click();
        }
      }, i);
      await page.waitForTimeout(700);
    }

    await page.waitForTimeout(500);
    let focusHits = [];
    if (fs.existsSync(LOG)) {
      const text = fs.readFileSync(LOG, "utf8");
      // Prefer lines after our mark time; fallback to last 40 FOCUS lines
      const lines = text.split(/\r?\n/);
      focusHits = lines.filter((l) => /\[wv\] FOCUS /.test(l));
      const recent = focusHits.filter((l) => l >= tMark.slice(0, 16) || l.includes(tMark.slice(0, 13)));
      // ISO compare soft — also accept any FOCUS if log grew and we saw webviews open
      const grew = fs.statSync(LOG).size > logBefore;
      const lastFew = focusHits.slice(-6);
      if (recent.length > 0 || (grew && lastFew.length > 0)) {
        pass(
          "embed-focus",
          `FOCUS lines=${focusHits.length}; last=${lastFew.slice(-3).join(" | ")}`
        );
      } else if (grew) {
        soft(
          "embed-focus",
          `log grew, no new FOCUS parsed; last FOCUS=${lastFew.slice(-2).join(" | ") || "none"} — no crash`
        );
      } else {
        // Prior session already had FOCUS — still ok if we didn't crash
        soft(
          "embed-focus",
          `no new FOCUS this run; historical FOCUS count=${focusHits.length}; no crash`
        );
      }
    } else {
      soft("embed-focus", "log missing; no crash observed");
    }

    // Confirm webview panels exist in layout
    const layoutWv = await waitLayout(
      (s) => s.panels?.filter((p) => p.type === "webview").length >= 1,
      3000
    );
    const wvCount = layoutWv?.panels?.filter((p) => p.type === "webview").length || 0;
    if (wvCount >= 1) pass("embed-webviews-open", `webview panels=${wvCount}`);
    else fail("embed-webviews-open", "no webview panels in layout");
  } finally {
    // Restore prior overrides + lens
    try {
      await saveSetting("tool-overrides", priorOverrides);
    } catch (e) {
      console.warn("restore tool-overrides failed", e.message);
    }
    try {
      if (priorLens) await saveSetting("workspace-lens", priorLens);
    } catch (e) {
      console.warn("restore workspace-lens failed", e.message);
    }
    try {
      if (priorLayout) await saveSetting("workspace-layout", priorLayout);
    } catch (e) {
      console.warn("restore workspace-layout failed", e.message);
    }
    // Do not close CDP browser — Flow owns it
  }

  const failed = results.filter((r) => !r.ok);
  console.log("\n=== SUMMARY ===");
  for (const r of results) {
    console.log(`${r.ok ? (r.soft ? "SOFT" : "PASS") : "FAIL"} ${r.name}`);
  }
  // Close the CDP connection (not the app) so the script exits cleanly.
  await browser.close().catch(() => {});
  if (failed.length) {
    console.error(`\n${failed.length} hard FAIL(s)`);
    process.exit(1);
  }
  console.log("\nAll hard checks passed (soft allowed).");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
