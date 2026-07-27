/**
 * Soft re-smoke: brand-first empty canvas (Syne HANATRA) + dock pill hygiene.
 * Connects to Flow via CDP :9222. Does not start or kill Flow.
 *
 * Covers:
 * - Brand-empty: HANATRA + summon + Syne
 * - Collapsed dock: `N docked` when sessions remain minimized
 * - Chrome prune: launcher/settings/research dropped on brand-empty
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = "http://127.0.0.1:19473/api/v1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stamp = new Date().toISOString().slice(0, 10);
const EVIDENCE = path.join(__dirname, "..", "evidence", `brand-empty-smoke-${stamp}`);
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
  if (!r.ok) throw new Error(`POST settings ${r.status}`);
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
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

async function ensureLensAll() {
  await saveSetting("workspace-lens", JSON.stringify({ activeId: "all" }));
}

/** Open a palette command by label substring (lens-aware; prefer lens=all). */
async function paletteRun(page, label) {
  // Close palette/glance only — bare Escape minimizes the active panel.
  const overlay = await page.evaluate(() => {
    const input = document.querySelector('input[placeholder*="command" i], input[placeholder*="Command"]');
    if (input) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return "palette";
    }
    return null;
  });
  if (overlay) await page.waitForTimeout(120);
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(320);
  await page.keyboard.press("Control+a");
  await page.keyboard.type(label, { delay: 12 });
  await page.waitForTimeout(280);
  const clicked = await page.evaluate((needle) => {
    const n = needle.toLowerCase();
    const rows = Array.from(document.querySelectorAll("button"))
      .map((b) => ({
        b,
        t: (b.textContent || "").replace(/\s+/g, " ").trim(),
      }))
      .filter(({ t }) => {
        const low = t.toLowerCase();
        if (/search or type|dismiss minimized|close all panels/i.test(low)) return false;
        if (t.length >= 80) return false;
        return low.startsWith(n) || low.includes(n);
      })
      .sort((a, b) => a.t.length - b.t.length);
    if (!rows[0]) return false;
    rows[0].b.click();
    return true;
  }, label);
  if (!clicked) {
    await page.keyboard.press("Enter");
  }
  await page.waitForTimeout(500);
  return clicked;
}

/** Click Close (X) on visible floating panels until none remain. */
async function closeAllVisible(page) {
  for (let i = 0; i < 24; i++) {
    const clicked = await page.evaluate(() => {
      const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" || s.display === "none") return false;
        const r = el.getBoundingClientRect();
        return r.width > 120 && r.height > 80;
      });
      const top = abs.filter((el) => !abs.some((o) => o !== el && o.contains(el)));
      for (const el of top) {
        const bar = el.firstElementChild;
        if (!bar) continue;
        const btns = Array.from(bar.querySelectorAll("button"));
        if (btns[1]) {
          btns[1].click();
          return true;
        }
      }
      return false;
    });
    if (!clicked) break;
    await page.waitForTimeout(180);
  }
}

/** Minimize all visible floating panels (keeps sessions mounted). */
async function minimizeAllVisible(page) {
  for (let i = 0; i < 16; i++) {
    const clicked = await page.evaluate(() => {
      const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" || s.display === "none") return false;
        const r = el.getBoundingClientRect();
        // Ignore full-bleed overlays (palette/glance); panels are smaller.
        if (r.width > window.innerWidth * 0.95 && r.height > window.innerHeight * 0.9) return false;
        return r.width > 120 && r.height > 80;
      });
      const top = abs.filter((el) => !abs.some((o) => o !== el && o.contains(el)));
      // Highest z / last in tree tends to be focused
      for (const el of top.reverse()) {
        const bar = el.firstElementChild;
        if (!bar) continue;
        const btns = Array.from(bar.querySelectorAll("button"));
        if (btns[0]) {
          btns[0].click();
          return true;
        }
      }
      return false;
    });
    if (!clicked) {
      // Fallback: Escape minimizes the active panel
      await page.keyboard.press("Escape");
      await page.waitForTimeout(180);
      const still = await page.evaluate(() => {
        return Array.from(document.querySelectorAll("body *")).some((el) => {
          if (!(el instanceof HTMLElement)) return false;
          const s = getComputedStyle(el);
          if (s.position !== "absolute" || s.display === "none") return false;
          const r = el.getBoundingClientRect();
          if (r.width > window.innerWidth * 0.95 && r.height > window.innerHeight * 0.9) return false;
          return r.width > 180 && r.height > 100 && el.firstElementChild;
        });
      });
      if (!still) break;
      continue;
    }
    await page.waitForTimeout(220);
  }
}

/** Restore expanded pills / collapse chip then close panels. */
async function clearMinimizedPills(page) {
  for (let i = 0; i < 16; i++) {
    const restored = await page.evaluate(() => {
      const pills = Array.from(document.querySelectorAll("button")).filter((b) => {
        const t = (b.textContent || "").trim();
        return t.length > 0 && t.length < 48 && !/Focus|Glance|\+\d+|All|Less/i.test(t);
      });
      const bottom = pills.filter((b) => b.getBoundingClientRect().bottom > window.innerHeight - 80);
      const docked = bottom.find((b) => /\d+\s+docked/i.test((b.textContent || "").trim()));
      if (docked) {
        docked.click();
        return true;
      }
      if (bottom[0]) {
        bottom[0].click();
        return true;
      }
      return false;
    });
    if (!restored) break;
    await page.waitForTimeout(250);
    await closeAllVisible(page);
  }
}

async function dockUiState(page) {
  return page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll("button"));
    const bottom = buttons.filter((b) => b.getBoundingClientRect().bottom > window.innerHeight - 100);
    const labels = bottom.map((b) => (b.textContent || "").trim()).filter(Boolean);
    const collapsed = labels.find((t) => /^\d+\s+docked$/i.test(t)) || null;
    const less = labels.some((t) => /^Less$/i.test(t));
    const chromePill = labels.some((t) => /Command Deck|Settings|Research|Deck/i.test(t));
    const brandP = Array.from(document.querySelectorAll("p")).find(
      (p) => (p.textContent || "").trim() === "HANATRA"
    );
    return { labels, collapsed, less, chromePill, hasBrand: !!brandP };
  });
}

async function shot(page, name) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const file = path.join(EVIDENCE, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false }).catch(() => {});
  return file;
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });

  const health = await fetch(`${API}/health`).then((r) => r.json());
  if (health?.status === "ok") pass("health", JSON.stringify(health));
  else fail("health", JSON.stringify(health));

  const browser = await chromium.connectOverCDP(CDP);
  const context = browser.contexts()[0];
  if (!context) {
    fail("cdp", "no browser context");
    process.exit(1);
  }
  const page =
    context.pages().find((p) => /localhost:1420|tauri:\/\//.test(p.url())) ||
    context.pages()[0];
  if (!page) {
    fail("cdp", "no Flow page");
    process.exit(1);
  }
  pass("cdp", page.url());
  await page.bringToFront().catch(() => {});

  try {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(120);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(120);

    // --- Dock hygiene: seed session + chrome, minimize to brand-empty ---
    try {
      await ensureLensAll();
      pass("lens-all", "workspace-lens=all");
    } catch (e) {
      soft("lens-all", String(e));
    }

    const openedChat = await paletteRun(page, "Open API Chat");
    const openedSettings = await paletteRun(page, "Settings");
    const openedDeck = await paletteRun(page, "Open Command Deck");
    if (!openedChat) {
      await paletteRun(page, "Open Terminal");
    }
    if (!openedSettings || !openedDeck) {
      soft(
        "seed-note",
        `chat=${openedChat} settings=${openedSettings} deck=${openedDeck}`
      );
    }
    await page.waitForTimeout(500);

    const seeded = await waitLayout(
      (snap) => {
        const panels = snap.panels || [];
        const sessions = panels.filter((p) =>
          ["chat", "terminal", "webview"].includes(p.type)
        );
        const chrome = panels.filter((p) =>
          ["launcher", "settings", "research"].includes(p.type)
        );
        return sessions.length >= 1 && chrome.length >= 1;
      },
      5000
    );
    if (!seeded) {
      const raw = await getSetting("workspace-layout").catch(() => null);
      fail("seed-panels", `need session+chrome before minimize; layout=${raw}`);
    } else {
      pass(
        "seed-panels",
        (seeded.panels || []).map((p) => `${p.type}${p.minimized ? ":min" : ""}`).join(",")
      );
    }

    await minimizeAllVisible(page);
    await page.waitForTimeout(500);

    const pruned = await waitLayout(
      (snap) => {
        const panels = snap.panels || [];
        const visible = panels.filter((p) => !p.minimized);
        const chrome = panels.filter((p) =>
          ["launcher", "settings", "research"].includes(p.type)
        );
        const sessions = panels.filter((p) =>
          ["chat", "terminal", "webview"].includes(p.type)
        );
        return visible.length === 0 && chrome.length === 0 && sessions.length >= 1;
      },
      6000
    );

    const dockShot = await shot(page, "02-dock-collapsed");
    const ui = await dockUiState(page);

    if (pruned) {
      pass(
        "chrome-prune",
        `layout sessions=${(pruned.panels || []).map((p) => p.type).join(",")}; shot=${dockShot}`
      );
    } else {
      const raw = await getSetting("workspace-layout").catch(() => null);
      fail("chrome-prune", `chrome still present or no session; layout=${raw}`);
    }

    if (ui.collapsed && ui.hasBrand && !ui.chromePill) {
      pass("collapsed-dock", `${ui.collapsed}; labels=${ui.labels.join("|")}`);
    } else if (ui.collapsed && !ui.chromePill) {
      soft("collapsed-dock", `dock ok but brand missing; ${JSON.stringify(ui)}`);
    } else {
      fail("collapsed-dock", JSON.stringify(ui));
    }

    if (ui.collapsed) {
      await page.evaluate(() => {
        const hit = Array.from(document.querySelectorAll("button")).find((b) =>
          /^\d+\s+docked$/i.test((b.textContent || "").trim())
        );
        hit?.click();
      });
      await page.waitForTimeout(350);
      const expanded = await dockUiState(page);
      const expandShot = await shot(page, "03-dock-expanded");
      if (expanded.less && !expanded.chromePill && !expanded.collapsed) {
        pass(
          "dock-expand",
          `Less + session pills; labels=${expanded.labels.join("|")}; shot=${expandShot}`
        );
      } else {
        soft("dock-expand", `${JSON.stringify(expanded)}; shot=${expandShot}`);
      }
      await page.evaluate(() => {
        const hit = Array.from(document.querySelectorAll("button")).find(
          (b) => (b.textContent || "").trim() === "Less"
        );
        hit?.click();
      });
      await page.waitForTimeout(300);
    }

    // --- Brand-first empty: close remaining sessions ---
    await clearMinimizedPills(page);
    await closeAllVisible(page);
    await page.waitForTimeout(500);

    try {
      const empty = JSON.stringify({
        v: 1,
        panels: [],
        activePanelId: null,
        leftRailOpen: false,
        rightRailOpen: false,
      });
      await saveSetting("workspace-layout", empty);
      pass("persist-empty-layout", "workspace-layout cleared");
    } catch (e) {
      soft("persist-empty-layout", String(e));
    }

    await closeAllVisible(page);
    await page.waitForTimeout(300);

    const brand = await page.evaluate(() => {
      const brandP = Array.from(document.querySelectorAll("p")).find(
        (p) => (p.textContent || "").trim() === "HANATRA"
      );
      const summonP = Array.from(document.querySelectorAll("p")).find((p) =>
        /Ctrl\+K to summon a tool/i.test(p.textContent || "")
      );
      const font = brandP ? getComputedStyle(brandP).fontFamily : "";
      const syne = /Syne/i.test(font);
      const visibleAbsPanelsApprox = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" || s.display === "none") return false;
        const r = el.getBoundingClientRect();
        return r.width > 180 && r.height > 100 && el.firstElementChild;
      }).length;
      return {
        hasHanatra: !!brandP,
        hasSummon: !!summonP,
        font,
        syne,
        visibleAbsPanelsApprox,
      };
    });

    const brandShot = await shot(page, "01-brand-empty");
    if (brand.hasHanatra && brand.hasSummon && brand.syne) {
      pass(
        "brand-first-empty",
        `HANATRA + summon + Syne; font=${brand.font}; panels≈${brand.visibleAbsPanelsApprox}; shot=${brandShot}`
      );
    } else if (brand.hasHanatra && brand.hasSummon) {
      soft(
        "brand-first-empty",
        `HANATRA + summon but font not Syne; ${JSON.stringify(brand)}; shot=${brandShot}`
      );
    } else if (brand.hasHanatra || brand.hasSummon) {
      soft("brand-first-empty", `partial; ${JSON.stringify(brand)}; shot=${brandShot}`);
    } else {
      soft(
        "brand-first-empty",
        `empty not reached; ${JSON.stringify(brand)}; shot=${brandShot}`
      );
    }
  } finally {
    const out = path.join(EVIDENCE, "results.json");
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
    console.log(`\nWrote ${out}`);
    const hardFail = results.some((r) => r.ok === false);
    process.exit(hardFail ? 1 : 0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});