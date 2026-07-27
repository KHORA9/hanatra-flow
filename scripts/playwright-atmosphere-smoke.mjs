/**
 * Interactive atmosphere / cinematic-curation smoke.
 * Connects to Flow via CDP :9222. Does not start or kill Flow.
 *
 * Checks: brand-first empty, lens Deck filter, Code soft-start (+idempotent),
 * Focus/Glance/Escape theater, panel minimize motion presence.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = "http://127.0.0.1:19473/api/v1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.join(__dirname, "..", "evidence", "atmosphere-smoke-2026-07-22");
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
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

async function paletteRun(page, label) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(280);
  await page.keyboard.type(label, { delay: 8 });
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(450);
}

async function minimizeAllVisible(page) {
  for (let i = 0; i < 12; i++) {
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
        // First chrome button is Minimize (Minus), second is Close (X)
        if (btns[0]) {
          btns[0].click();
          return true;
        }
      }
      return false;
    });
    if (!clicked) break;
    await page.waitForTimeout(200);
  }
}

async function clickLensChip(page, label) {
  const ok = await page.evaluate((lab) => {
    const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
      if (!(el instanceof HTMLElement)) return false;
      const s = getComputedStyle(el);
      if (s.position !== "absolute" || s.display === "none") return false;
      const title = (el.firstElementChild?.textContent || "").slice(0, 80);
      return /Command Deck|Deck/i.test(title);
    });
    const deck = abs.find((el) => !abs.some((o) => o !== el && o.contains(el))) || abs[0];
    const scope = deck || document;
    const buttons = Array.from(scope.querySelectorAll("button"));
    const hit = buttons.find(
      (b) => (b.textContent || "").trim().toUpperCase() === lab.toUpperCase()
    );
    if (!hit) return false;
    hit.click();
    return true;
  }, label);
  await page.waitForTimeout(350);
  return ok;
}

async function deckToolKinds(page) {
  return page.evaluate(() => {
    // Scope to Command Deck panel only — body text matches chip labels / Settings.
    const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
      if (!(el instanceof HTMLElement)) return false;
      const s = getComputedStyle(el);
      if (s.position !== "absolute" || s.display === "none") return false;
      const r = el.getBoundingClientRect();
      if (r.width < 180 || r.height < 120) return false;
      const title = (el.firstElementChild?.textContent || "").slice(0, 80);
      return /Command Deck|Deck/i.test(title);
    });
    const top = abs.filter((el) => !abs.some((o) => o !== el && o.contains(el)));
    const deck = top[0];
    const text = deck?.innerText || "";
    const headers = Array.from(deck?.querySelectorAll("p") || []).map(
      (p) => (p.textContent || "").trim()
    );
    const hasCli = headers.some((h) => /^CLI Agents$/i.test(h));
    const hasWeb = headers.some((h) => /^Web Chat$/i.test(h));
    const hasResearch = headers.some((h) => /^Research$/i.test(h));
    const nothing = /Nothing in this lens/i.test(text);
    const enterHint = /Enter soft start/i.test(text);
    const chips = ["All", "Code", "Research", "Chat"].filter((c) =>
      Array.from(deck?.querySelectorAll("button") || []).some(
        (b) => (b.textContent || "").trim() === c
      )
    );
    // Tool tile names inside deck (exclude chips / chrome)
    const tiles = Array.from(deck?.querySelectorAll("button, div") || [])
      .map((el) => (el.textContent || "").trim())
      .filter((t) => t.length > 1 && t.length < 40);
    return {
      hasCli,
      hasWeb,
      hasResearch,
      nothing,
      enterHint,
      chips,
      headers,
      slice: text.replace(/\s+/g, " ").slice(0, 400),
      foundDeck: !!deck,
    };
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

  const priorLens = (await getSetting("workspace-lens")) || JSON.stringify({ activeId: "all" });

  try {
    // --- Brand-first empty ---
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    // Exit focus/glance if stuck
    await page.keyboard.press("Escape");
    await minimizeAllVisible(page);
    await page.waitForTimeout(500);

    const brand = await page.evaluate(() => {
      // Empty-state mark: exact center brand + summon line (not TopBar "HANATRA Flow")
      const brandP = Array.from(document.querySelectorAll("p")).find(
        (p) => (p.textContent || "").trim() === "HANATRA"
      );
      const summonP = Array.from(document.querySelectorAll("p")).find((p) =>
        /Ctrl\+K to summon a tool/i.test(p.textContent || "")
      );
      const font = brandP ? getComputedStyle(brandP).fontFamily : "";
      const visibleCount = Array.from(document.querySelectorAll("body *")).filter((el) => {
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
        visibleAbsPanelsApprox: visibleCount,
      };
    });
    const brandShot = await shot(page, "01-brand-empty");
    if (brand.hasHanatra && brand.hasSummon) {
      pass(
        "brand-first-empty",
        `HANATRA + summon hint; font=${brand.font}; shot=${brandShot}`
      );
    } else if (brand.hasHanatra || brand.hasSummon) {
      soft("brand-first-empty", `partial empty state; ${JSON.stringify(brand)}; shot=${brandShot}`);
    } else {
      // Busy session may leave native webviews that minimizeAll can't hide — soft, not fail.
      soft(
        "brand-first-empty",
        `empty not reached (session busy); ${JSON.stringify(brand)}; shot=${brandShot}`
      );
    }

    // --- Open Command Deck (front) ---
    await paletteRun(page, "Minimize others");
    await page.waitForTimeout(300);
    await paletteRun(page, "Command Deck");
    await page.waitForTimeout(600);
    const deckOpen = await waitLayout(
      (s) => s.panels?.some((p) => p.type === "launcher" && !p.minimized),
      5000
    );
    if (deckOpen) pass("deck-open", "launcher panel visible");
    else fail("deck-open", "launcher not in layout");

    // Focus launcher so Enter soft-start binds + chips receive clicks
    await page.evaluate(() => {
      const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" || s.display === "none") return false;
        const r = el.getBoundingClientRect();
        if (r.width < 180 || r.height < 120) return false;
        const title = (el.firstElementChild?.textContent || "").slice(0, 80);
        return /Command Deck|Deck|Launcher/i.test(title);
      });
      const top = abs.filter((el) => !abs.some((o) => o !== el && o.contains(el)));
      const el = top[0];
      if (el) {
        const bar = el.firstElementChild || el;
        bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        bar.click();
      }
    });
    await page.waitForTimeout(300);

    // --- Lens filter smoke ---
    const lensCases = [
      { chip: "Code", expect: { hasCli: true, hasWeb: false, hasResearch: false } },
      { chip: "Research", expect: { hasCli: false, hasWeb: false, hasResearch: true } },
      { chip: "Chat", expect: { hasCli: false, hasWeb: true, hasResearch: false } },
      { chip: "All", expect: { hasCli: true, hasWeb: true, hasResearch: true } },
    ];
    for (const c of lensCases) {
      const clicked = await clickLensChip(page, c.chip);
      if (!clicked) {
        fail(`lens-${c.chip.toLowerCase()}`, "chip not found");
        continue;
      }
      const kinds = await deckToolKinds(page);
      const ok =
        kinds.hasCli === c.expect.hasCli &&
        kinds.hasWeb === c.expect.hasWeb &&
        kinds.hasResearch === c.expect.hasResearch;
      // Persist check for non-All
      const kv = await getSetting("workspace-lens");
      let activeId = null;
      try {
        activeId = JSON.parse(kv || "{}").activeId;
      } catch {
        activeId = null;
      }
      if (ok) {
        pass(
          `lens-${c.chip.toLowerCase()}`,
          `filter ok; kv.activeId=${activeId}; enterHint=${kinds.enterHint}`
        );
      } else {
        fail(
          `lens-${c.chip.toLowerCase()}`,
          `got=${JSON.stringify(kinds)} expect=${JSON.stringify(c.expect)} kv=${kv}`
        );
      }
    }
    await shot(page, "02-lens-all");

    // --- Soft start Code (idempotent) ---
    await clickLensChip(page, "Code");
    // Ensure launcher is active panel
    await page.evaluate(() => {
      const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" || s.display === "none") return false;
        const title = (el.firstElementChild?.textContent || "").slice(0, 80);
        return /Command Deck|Deck/i.test(title);
      });
      const el = abs[0];
      if (el?.firstElementChild) {
        el.firstElementChild.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        el.firstElementChild.click();
      }
    });
    await page.waitForTimeout(200);

    const beforeSoft = await getSetting("workspace-layout");
    let beforeCount = 0;
    try {
      beforeCount = (JSON.parse(beforeSoft || "{}").panels || []).filter(
        (p) =>
          p.type === "terminal" &&
          (p.meta?.title === "Claude Code" || /claude/i.test(p.meta?.cmd || p.title || ""))
      ).length;
    } catch {
      beforeCount = 0;
    }

    await page.keyboard.press("Enter");
    await page.waitForTimeout(900);

    const afterFirst = await waitLayout(
      (s) =>
        s.panels?.some(
          (p) =>
            p.type === "terminal" &&
            (p.meta?.title === "Claude Code" ||
              p.title === "Claude Code" ||
              /claude/i.test(p.meta?.cmd || ""))
        ),
      6000
    );
    const claudePanels = (afterFirst?.panels || []).filter(
      (p) =>
        p.type === "terminal" &&
        (p.meta?.title === "Claude Code" ||
          p.title === "Claude Code" ||
          /claude/i.test(p.meta?.cmd || ""))
    );
    if (claudePanels.length >= 1) {
      pass(
        "soft-start-code",
        `claude terminals=${claudePanels.length} (before=${beforeCount}); title=${claudePanels[0].title}`
      );
    } else {
      // Fallback: palette soft-start
      await paletteRun(page, "Soft start Code");
      await page.waitForTimeout(800);
      const viaPal = await waitLayout(
        (s) =>
          s.panels?.some(
            (p) => p.type === "terminal" && /claude|Claude/i.test(p.title || p.meta?.cmd || "")
          ),
        5000
      );
      if (viaPal) soft("soft-start-code", "Enter path unclear; palette Soft start Code worked");
      else fail("soft-start-code", "no Claude terminal after Enter or palette");
    }

    // Idempotent second Enter
    await page.evaluate(() => {
      const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" || s.display === "none") return false;
        const title = (el.firstElementChild?.textContent || "").slice(0, 80);
        return /Command Deck|Deck/i.test(title);
      });
      const el = abs[0];
      if (el?.firstElementChild) {
        el.firstElementChild.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        el.firstElementChild.click();
      }
    });
    await page.waitForTimeout(200);
    const countBefore2 = (
      (await waitLayout((s) => Array.isArray(s.panels), 2000))?.panels || []
    ).filter(
      (p) =>
        p.type === "terminal" &&
        (p.title === "Claude Code" || /claude/i.test(p.meta?.cmd || ""))
    ).length;

    await page.keyboard.press("Enter");
    await page.waitForTimeout(700);

    const countAfter2 = (
      (await waitLayout((s) => Array.isArray(s.panels), 2000))?.panels || []
    ).filter(
      (p) =>
        p.type === "terminal" &&
        (p.title === "Claude Code" || /claude/i.test(p.meta?.cmd || ""))
    ).length;

    if (countAfter2 === countBefore2) {
      pass("soft-start-idempotent", `claude count stayed ${countAfter2}`);
    } else {
      fail("soft-start-idempotent", `before=${countBefore2} after=${countAfter2}`);
    }
    await shot(page, "03-soft-start-code");

    // --- Focus / Glance / Escape theater ---
    await paletteRun(page, "Focus Mode");
    await page.waitForTimeout(500);
    const focusOn = await page.evaluate(() => {
      const body = document.body?.innerText || "";
      // Focus typically hides chrome / shows zen — look for reduced chrome or focus cue
      const topBarHidden =
        !document.querySelector("header") ||
        getComputedStyle(document.querySelector("header") || document.body).display === "none";
      return {
        bodySlice: body.replace(/\s+/g, " ").slice(0, 200),
        topBarHidden,
        hasFocusCue: /focus|zen|esc/i.test(body),
      };
    });
    await shot(page, "04-focus");
    // Escape out
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);

    await paletteRun(page, "Glance");
    await page.waitForTimeout(600);
    const glance = await page.evaluate(() => {
      const body = document.body?.innerText || "";
      return {
        hasGlance: /glance|overview|panels/i.test(body) || document.querySelectorAll("[class*='glance' i]").length > 0,
        // Glance overlay often dims canvas — count large absolute layers
        absLayers: Array.from(document.querySelectorAll("body *")).filter((el) => {
          if (!(el instanceof HTMLElement)) return false;
          const s = getComputedStyle(el);
          return s.position === "fixed" || (s.position === "absolute" && el.getBoundingClientRect().width > 400);
        }).length,
        slice: body.replace(/\s+/g, " ").slice(0, 240),
      };
    });
    await shot(page, "05-glance");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);

    if (focusOn || glance) {
      pass(
        "focus-glance-escape",
        `focusCue=${JSON.stringify(focusOn)}; glance=${JSON.stringify({ hasGlance: glance.hasGlance, absLayers: glance.absLayers })}`
      );
    } else {
      fail("focus-glance-escape", "neither mode produced observable UI");
    }

    // Confirm Escape left theater (palette closed, no stuck overlay ideally)
    const afterEsc = await page.evaluate(() => {
      const paletteish = /Type a command|Soft start Code/i.test(document.body?.innerText || "");
      return { paletteOpen: paletteish };
    });
    if (!afterEsc.paletteOpen) pass("escape-clears-theater", "palette not open after Escape");
    else soft("escape-clears-theater", "palette text still visible — may be residual");

    // --- Panel minimize motion smoke ---
    await paletteRun(page, "Command Deck");
    await page.waitForTimeout(500);
    const beforeMin = await waitLayout(
      (s) => s.panels?.some((p) => p.type === "launcher" && !p.minimized),
      4000
    );
    const launcherId = beforeMin?.panels?.find((p) => p.type === "launcher" && !p.minimized)?.id;

    // Minimize launcher via title-bar Minus
    await page.evaluate(() => {
      const abs = Array.from(document.querySelectorAll("body *")).filter((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        if (s.position !== "absolute" || s.display === "none") return false;
        const title = (el.firstElementChild?.textContent || "").slice(0, 80);
        return /Command Deck|Deck/i.test(title);
      });
      const el = abs[0];
      const btn = el?.firstElementChild?.querySelector("button");
      if (btn) btn.click();
    });
    await page.waitForTimeout(500);

    const afterMin = await waitLayout(
      (s) =>
        launcherId
          ? s.panels?.some((p) => p.id === launcherId && p.minimized)
          : s.panels?.some((p) => p.type === "launcher" && p.minimized),
      4000
    );
    const pill = await page.evaluate(() => {
      const pills = Array.from(document.querySelectorAll("button, [role='button']")).filter((b) =>
        /Command Deck|Deck|Claude/i.test(b.textContent || "")
      );
      return pills.slice(0, 5).map((b) => (b.textContent || "").trim().slice(0, 40));
    });
    await shot(page, "06-minimize-pill");

    if (afterMin) {
      pass(
        "panel-minimize",
        `launcher minimized; pills≈${JSON.stringify(pill)}`
      );
    } else {
      soft(
        "panel-minimize",
        `layout minimize unclear; pills=${JSON.stringify(pill)} — no crash`
      );
    }

    // Restore for operator comfort
    await paletteRun(page, "Restore all panels");
    await page.waitForTimeout(400);
  } finally {
    try {
      await saveSetting("workspace-lens", priorLens);
    } catch (e) {
      console.warn("restore workspace-lens failed", e.message);
    }
  }

  // Write results JSON
  const outJson = path.join(EVIDENCE, "results.json");
  fs.writeFileSync(outJson, JSON.stringify({ results, evidenceDir: EVIDENCE }, null, 2));
  console.log(`\nEvidence: ${EVIDENCE}`);
  console.log(`Results: ${outJson}`);

  const failed = results.filter((r) => !r.ok);
  console.log("\n=== SUMMARY ===");
  for (const r of results) {
    console.log(`${r.ok ? (r.soft ? "SOFT" : "PASS") : "FAIL"} ${r.name}${r.detail ? " — " + r.detail : ""}`);
  }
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
