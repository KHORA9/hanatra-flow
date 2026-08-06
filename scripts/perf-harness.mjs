/**
 * Frame-timing harness.
 *
 * Drives Flow through a fixed scenario matrix over CDP and records real frame
 * timings from the in-app probe (`src/lib/perf-probe.ts`). This exists so perf
 * changes are judged by p95 frame time and jank percentage instead of by feel.
 *
 * Connects to a running Flow — never starts or kills it. Works against either the
 * dev server or the release binary, as long as it was launched with CDP enabled:
 *
 *   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"
 *   npx tauri dev                                        # dev
 *   & '.\src-tauri\target\release\hanatra-flow.exe'      # release (preferred for numbers)
 *
 *   node scripts/perf-harness.mjs
 *   node scripts/perf-harness.mjs --label before-phase1 --baseline
 *   node scripts/perf-harness.mjs --only drag-panel,quartet-cycle
 *
 * Writes JSON + Markdown to perf/. With --baseline, also updates perf/baseline.json,
 * which later runs compare against so regressions surface as numbers.
 */
import { chromium } from "playwright";
import { bindSessionFromPage, getSetting as apiGetSetting, saveSetting as apiSaveSetting, waitForHealth, authHeaders, currentSessionToken } from "./lib/loopback-api.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CDP = process.env.FLOW_CDP_URL || "http://127.0.0.1:9222";
const API = process.env.FLOW_API_URL || "http://127.0.0.1:19473/api/v1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PERF_DIR = path.join(__dirname, "..", "perf");
const BASELINE_PATH = path.join(PERF_DIR, "baseline.json");

/**
 * Atmosphere video. Defaults to whatever the operator actually has configured, so
 * the harness measures the real decode cost rather than a convenient stand-in.
 * Scenarios needing it are skipped when nothing is configured.
 */
let MP4_PATH = process.env.FLOW_PERF_MP4 || "";

/**
 * URLs for native child webview scenarios. Light pages by default; `--heavy` uses
 * the real app-style sites, which is where embed cost actually shows up.
 */
const LIGHT_URLS = ["https://example.com", "https://example.org"];
const HEAVY_URLS = ["https://chat.z.ai", "https://chat.deepseek.com"];

/** Nominal viewport used for deterministic layout maths, independent of window size. */
const VP = { vw: 1720, vh: 900 };

/** A scenario fails if p95 frame time exceeds budget x this. */
const P95_BUDGET_MULTIPLIER = 1.6;
/** ...or if this share of frames janks. */
const MAX_JANK_PCT = 5;

const args = process.argv.slice(2);
function flag(name, fallback = null) {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = args[i + 1];
  return next && !next.startsWith("--") ? next : true;
}

const RUN_LABEL = flag("label", new Date().toISOString().replace(/[:.]/g, "-"));
const IS_BASELINE = flag("baseline", false) === true;
const HEAVY = flag("heavy", false) === true;
const WEBVIEW_URLS = HEAVY ? HEAVY_URLS : LIGHT_URLS;
const ONLY = typeof flag("only") === "string" ? String(flag("only")).split(",").map((s) => s.trim()) : null;
const SAMPLE_MS = Number(flag("sample", 6000));

// ---------------------------------------------------------------------------
// Plumbing
// ---------------------------------------------------------------------------

async function getSetting(key) {
  return apiGetSetting(API, key);
}

async function saveSetting(key, value) {
  return apiSaveSetting(API, key, value);
}

async function waitFor(url, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} not reachable at ${url}`);
}

async function connectPage() {
  const browser = await chromium.connectOverCDP(CDP);
  const pages = browser.contexts().flatMap((c) => c.pages());
  const page =
    pages.find((p) => {
      const u = p.url();
      return (
        u.includes("tauri.localhost") ||
        u.includes("localhost:1420") ||
        u.includes("127.0.0.1:1420")
      );
    }) || pages[0];
  if (!page) throw new Error("no Flow page found over CDP");
  return { browser, page };
}

/**
 * Run a body string against the live Zustand store React is using.
 *
 * Setup fragments are composed by concatenation, so each one must be a
 * self-contained block (`{ ... }`) with no top-level `return` — otherwise the
 * first fragment returns and everything appended after it silently never runs.
 */
function withStore(page, body) {
  return page.evaluate(
    ({ src, vp }) => {
      const store = window.__HANATRA_FLOW_STORE__;
      if (!store) throw new Error("__HANATRA_FLOW_STORE__ missing");
      // eslint-disable-next-line no-new-func
      return new Function("store", "VP", `return (async () => { ${src} })()`)(store, vp);
    },
    { src: body, vp: VP }
  );
}

/** Compose setup fragments and report what the store ended up with. */
function setupScript(...fragments) {
  return `
  ${fragments.filter(Boolean).join("\n")}
  const _st = store.getState();
  return {
    panels: _st.panels.length,
    atmosphere: _st.atmosphere.enabled,
    stage: _st.stageMode,
    theater: _st.theaterMode,
  };
  `;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run one scenario: set the stage, sample frames while `drive` runs, return the report.
 */
async function measure(page, name, { setup, drive, settleMs = 1200 }) {
  if (setup) await withStore(page, setup);
  // Let layout, HWND syncs and entrance animations finish before sampling, so we
  // measure the steady state rather than the transition into it.
  await sleep(settleMs);

  await page.evaluate((label) => window.__HANATRA_PERF__.start(label), name);
  if (drive) await drive();
  else await sleep(SAMPLE_MS);
  const report = await page.evaluate(() => window.__HANATRA_PERF__.stop());

  const p95Limit = report.budgetMs * P95_BUDGET_MULTIPLIER;
  report.scenario = name;
  report.verdict =
    report.frames < 30
      ? "NO-DATA"
      : report.frameMs.p95 <= p95Limit && report.jank.pct <= MAX_JANK_PCT
        ? "PASS"
        : "FAIL";
  report.limits = { p95Ms: Math.round(p95Limit * 100) / 100, jankPct: MAX_JANK_PCT };
  return report;
}

/**
 * Time-to-visible scenarios: start the probe, fire an interaction N times, stop.
 * Frame cadence is secondary — TTV p95 is the Phase 1 gate.
 */
async function measureTtv(page, name, { setup, act, samples = 8, settleMs = 400 }) {
  if (setup) await withStore(page, setup);
  await sleep(settleMs);

  await page.evaluate((label) => window.__HANATRA_PERF__.start(label), name);
  for (let i = 0; i < samples; i++) {
    await act(i);
  }
  const report = await page.evaluate(() => window.__HANATRA_PERF__.stop());
  report.scenario = name;
  const hasTtv = report.ttv && Object.keys(report.ttv).length > 0;
  report.verdict = hasTtv ? "PASS" : "NO-DATA";
  report.limits = { p95Ms: null, jankPct: MAX_JANK_PCT };
  return report;
}

/**
 * Synthetic drag of a panel title bar via raw CDP input, in small steps so the
 * app sees a realistic mousemove stream rather than one big jump.
 */
async function dragPanel(page, session, { steps = 90, stepPx = 6 } = {}) {
  const handle = await page.evaluate(() => {
    const el = document.querySelector("[data-panel-id] [data-drag-handle]");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  if (!handle) throw new Error("no drag handle found — is a panel open and visible?");

  await session.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: handle.x,
    y: handle.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  for (let i = 1; i <= steps; i++) {
    // Serpentine path: crosses edge-snap zones on the way out and back.
    const dx = Math.round(Math.sin((i / steps) * Math.PI * 2) * stepPx * 8);
    const dy = Math.round((i % 2 === 0 ? 1 : -1) * stepPx);
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: handle.x + dx,
      y: handle.y + dy,
      button: "left",
      buttons: 1,
    });
    await sleep(12);
  }
  await session.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: handle.x,
    y: handle.y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await sleep(900);
}

/**
 * Synthetic resize via the corner handle. Resize animates width/height, which is
 * the layout-thrash suspect that dragging alone does not fully exercise.
 */
async function resizePanel(page, session, { steps = 70, stepPx = 4 } = {}) {
  const handle = await page.evaluate(() => {
    const shell = document.querySelector("[data-panel-id]");
    const el = shell?.querySelector(".cursor-se-resize");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  if (!handle) throw new Error("no resize handle found");

  await session.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: handle.x,
    y: handle.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  for (let i = 1; i <= steps; i++) {
    const grow = Math.round(Math.sin((i / steps) * Math.PI) * stepPx * 12);
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: handle.x + grow,
      y: handle.y + Math.round(grow / 2),
      button: "left",
      buttons: 1,
    });
    await sleep(14);
  }
  await session.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: handle.x,
    y: handle.y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await sleep(900);
}

/** Repeatedly fire a store action to measure transition cost, not steady state. */
async function churn(page, body, intervalMs) {
  const until = Date.now() + SAMPLE_MS;
  while (Date.now() < until) {
    await withStore(page, body);
    await sleep(intervalMs);
  }
}

// ---------------------------------------------------------------------------
// Scenario matrix
// ---------------------------------------------------------------------------

const RESET = `
{
  const s = store.getState();
  s.setCommandPalette(false);
  if (s.glanceMode) s.toggleGlance();
  if (s.stageMode) s.exitStageMode();
  if (s.theaterMode) s.setTheaterMode(false);
  s.setAtmosphere({ enabled: false, path: null, opacity: 0.55, volume: 0, muted: true, veilEmbeds: true });
  s.hydrateLayout({ v: 1, leftRailOpen: false, rightRailOpen: false, activeIndex: 0, panels: [] }, VP);
}
`;

function terminalPanels(count, cmd = null) {
  return `
{
  const panels = [];
  for (let i = 0; i < ${count}; i++) {
    panels.push({
      type: "terminal",
      title: "Terminal " + (i + 1),
      x: 40 + i * 36, y: 60 + i * 36, width: 620, height: 380,
      minimized: false, zIndex: 10 + i,
      meta: ${cmd ? JSON.stringify({ cmd }) : "{}"},
    });
  }
  store.getState().hydrateLayout(
    { v: 1, leftRailOpen: false, rightRailOpen: false, activeIndex: ${count}, panels },
    VP
  );
}
`;
}

/**
 * Native child webviews (WebView2 HWNDs). These are the most expensive surface in
 * the app and were entirely missing from the first baseline.
 */
function webviewPanels(urls) {
  const panels = urls.map((url, i) => ({
    type: "webview",
    title: new URL(url).host,
    x: 40 + i * 700,
    y: 60,
    width: 660,
    height: 520,
    minimized: false,
    zIndex: 10 + i,
    meta: { url },
  }));
  return `
{
  store.getState().hydrateLayout(
    { v: 1, leftRailOpen: false, rightRailOpen: false, activeIndex: ${urls.length}, panels: ${JSON.stringify(panels)} },
    VP
  );
}
`;
}

function atmosphereOn(muted = true) {
  if (!MP4_PATH) return null;
  return `
{
  store.getState().setAtmosphere({
    enabled: true, path: ${JSON.stringify(MP4_PATH)},
    opacity: 0.55, volume: 0, muted: ${muted}, veilEmbeds: true,
  });
}
`;
}

const QUARTET = `
{
  store.getState().ensureSiphonQuartet(VP);
}
`;

const STAGE = `
{
  store.getState().enterStageMode();
}
`;

function buildScenarios(page, session) {
  const FLOOD_CMD = "cmd /c for /l %i in (1,1,60000) do @echo perf harness output line %i";

  const list = [
    {
      name: "idle-empty",
      why: "Floor. Anything above budget here is pure chrome cost.",
      setup: setupScript(RESET),
    },
    {
      name: "idle-one-terminal",
      why: "One live PTY + xterm, nothing moving.",
      setup: setupScript(RESET, terminalPanels(1)),
    },
    {
      name: "drag-panel",
      why: "The hot path: liveGeo per mousemove, snapPreview store commits, layout-animated left/top.",
      setup: setupScript(RESET, terminalPanels(1)),
      drive: () => dragPanel(page, session),
    },
    {
      name: "quartet-idle",
      why: "Four live PTYs with three ghosted terminals still consuming output.",
      setup: setupScript(RESET, QUARTET),
    },
    {
      name: "quartet-cycle",
      why: "Ctrl+Tab churn: ghost/live swaps, xterm refit, focus moves.",
      setup: setupScript(RESET, QUARTET),
      drive: async () => {
        const until = Date.now() + SAMPLE_MS;
        while (Date.now() < until) {
          await withStore(page, `{ store.getState().cycleSiphon(1); } return true;`);
          await sleep(320);
        }
      },
    },
    {
      name: "terminal-flood",
      why: "PTY -> WebSocket -> term.write pump under sustained output.",
      setup: setupScript(RESET, terminalPanels(1, FLOOD_CMD)),
      settleMs: 2500,
    },
    {
      name: "drag-during-flood",
      why: "Layout animation competing with terminal output.",
      setup: setupScript(RESET, terminalPanels(2, FLOOD_CMD)),
      settleMs: 2500,
      drive: () => dragPanel(page, session),
    },
    {
      name: "resize-panel",
      why: "Resize animates width/height and refits xterm every frame.",
      setup: setupScript(RESET, terminalPanels(1)),
      drive: () => resizePanel(page, session),
    },
    {
      name: "cascade-churn",
      why: "Four simultaneous geometry springs — the multi-panel layout transition.",
      setup: setupScript(RESET, terminalPanels(4)),
      drive: () => churn(page, `{ store.getState().cascadePanels(VP); }`, 900),
    },
    {
      name: "palette-churn",
      why: "Command palette open/close: overlay mount plus full-canvas restack.",
      setup: setupScript(RESET, terminalPanels(4)),
      drive: () =>
        churn(
          page,
          `{ const s = store.getState(); s.setCommandPalette(!s.commandPaletteOpen); }`,
          260
        ),
    },
    {
      name: "glance-churn",
      why: "Glance overview mounts a card per panel with layout animation.",
      setup: setupScript(RESET, terminalPanels(4)),
      drive: () => churn(page, `{ store.getState().toggleGlance(); }`, 700),
    },
    // --- Native webview surface: the heaviest thing Flow hosts ---------------
    {
      name: "webviews-idle",
      why: "Two native WebView2 child HWNDs sitting still.",
      setup: setupScript(RESET, webviewPanels(WEBVIEW_URLS)),
      settleMs: 5000,
    },
    {
      name: "drag-with-webviews",
      why: "Dragging while native HWND bounds are pushed over IPC each frame.",
      setup: setupScript(RESET, webviewPanels(WEBVIEW_URLS)),
      settleMs: 5000,
      drive: () => dragPanel(page, session),
    },
    {
      name: "resize-with-webviews",
      why: "Resize plus HWND bounds sync — the worst IPC amplification path.",
      setup: setupScript(RESET, webviewPanels(WEBVIEW_URLS)),
      settleMs: 5000,
      drive: () => resizePanel(page, session),
    },
    // --- Time-to-visible (Phase 1 responsiveness gate) -----------------------
    {
      name: "ttv-palette-open",
      kind: "ttv",
      why: "Command palette store flip → overlay DOM visible.",
      setup: setupScript(RESET, terminalPanels(2)),
      samples: 10,
      act: async () => {
        await page.evaluate(async () => {
          const store = window.__HANATRA_FLOW_STORE__;
          store.getState().setCommandPalette(false);
          await new Promise((r) => requestAnimationFrame(r));
          const t0 = performance.now();
          store.getState().setCommandPalette(true);
          const deadline = performance.now() + 3000;
          while (performance.now() < deadline) {
            if (document.querySelector('[data-flow-overlay="command-palette"]')) break;
            await new Promise((r) => requestAnimationFrame(r));
          }
          window.__HANATRA_PERF__.ttv("palette.open", performance.now() - t0);
          store.getState().setCommandPalette(false);
          await new Promise((r) => setTimeout(r, 60));
        });
      },
    },
    {
      name: "ttv-glance-open",
      kind: "ttv",
      why: "Glance toggle → overlay DOM visible.",
      setup: setupScript(RESET, terminalPanels(4)),
      samples: 8,
      act: async () => {
        await page.evaluate(async () => {
          const store = window.__HANATRA_FLOW_STORE__;
          if (store.getState().glanceMode) store.getState().toggleGlance();
          await new Promise((r) => requestAnimationFrame(r));
          const t0 = performance.now();
          store.getState().toggleGlance();
          const deadline = performance.now() + 4000;
          while (performance.now() < deadline) {
            if (document.querySelector('[data-flow-overlay="glance"]')) break;
            await new Promise((r) => requestAnimationFrame(r));
          }
          window.__HANATRA_PERF__.ttv("glance.open", performance.now() - t0);
          if (store.getState().glanceMode) store.getState().toggleGlance();
          await new Promise((r) => setTimeout(r, 80));
        });
      },
    },
    {
      name: "ttv-embed-create",
      kind: "ttv",
      why: "Hydrate a webview panel → native open IPC (was ~470ms deferred).",
      setup: setupScript(RESET),
      samples: 6,
      settleMs: 600,
      act: async () => {
        const url = WEBVIEW_URLS[0];
        await page.evaluate(async ({ url: u, vp }) => {
          const store = window.__HANATRA_FLOW_STORE__;
          store.getState().hydrateLayout(
            { v: 1, leftRailOpen: false, rightRailOpen: false, activeIndex: 0, panels: [] },
            vp
          );
          await new Promise((r) => setTimeout(r, 120));
          const before = (window.__HANATRA_PERF__.ttvSamples?.()["embed.create"] || []).length;
          store.getState().hydrateLayout(
            {
              v: 1,
              leftRailOpen: false,
              rightRailOpen: false,
              activeIndex: 1,
              panels: [
                {
                  type: "webview",
                  title: "ttv",
                  x: 40,
                  y: 60,
                  width: 660,
                  height: 520,
                  minimized: false,
                  zIndex: 10,
                  meta: { url: u },
                },
              ],
            },
            vp
          );
          const deadline = performance.now() + 4000;
          while (performance.now() < deadline) {
            const n = (window.__HANATRA_PERF__.ttvSamples?.()["embed.create"] || []).length;
            if (n > before) return;
            await new Promise((r) => requestAnimationFrame(r));
          }
          throw new Error("embed.create ttv sample never arrived");
        }, { url, vp: VP });
      },
    },
  ];

  const atmosphere = atmosphereOn();
  if (atmosphere) {
    list.push(
      {
        name: "idle-atmosphere",
        why: "Video decode under a transparent window, nothing else running.",
        setup: setupScript(RESET, atmosphere),
        settleMs: 3500,
      },
      {
        name: "drag-over-atmosphere",
        why: "Layout-animated geometry composited over decoding video.",
        setup: setupScript(RESET, atmosphere, terminalPanels(1)),
        settleMs: 3500,
        drive: () => dragPanel(page, session),
      },
      {
        name: "quartet-atmosphere-stage",
        why: "Video, four PTYs, Stage scaling and letterbox together.",
        setup: setupScript(RESET, atmosphere, QUARTET, STAGE),
        settleMs: 3500,
      },
      {
        name: "webviews-over-atmosphere",
        why: "Native embeds veiled over video — the configuration the operator actually runs.",
        setup: setupScript(RESET, atmosphere, webviewPanels(WEBVIEW_URLS)),
        settleMs: 5000,
      },
      {
        name: "drag-webviews-over-atmosphere",
        why: "Full worst case: drag + HWND sync + veil + video decode.",
        setup: setupScript(RESET, atmosphere, webviewPanels(WEBVIEW_URLS)),
        settleMs: 5000,
        drive: () => dragPanel(page, session),
      }
    );
  }

  return ONLY ? list.filter((s) => ONLY.includes(s.name)) : list;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

function fmt(reports, meta) {
  const rows = reports.map((r) => {
    const base = meta.baseline?.[r.scenario];
    const delta =
      base && base.frameMs
        ? `${r.frameMs.p95 - base.frameMs.p95 > 0 ? "+" : ""}${
            Math.round((r.frameMs.p95 - base.frameMs.p95) * 10) / 10
          }`
        : "—";
    return `| ${r.scenario} | ${r.verdict} | ${r.fps} | ${r.frameMs.p50} | **${r.frameMs.p95}** | ${r.frameMs.p99} | ${r.frameMs.max} | ${r.jank.pct}% | ${r.longTasks.count} / ${r.longTasks.totalMs}ms | ${delta} |`;
  });

  // Frame cadence alone hides presentation and input cost, so these get their own table.
  const responsivenessRows = reports.map((r) => {
    const loaf = r.longAnimationFrames ?? { count: 0, maxMs: 0, maxBlockingMs: 0, totalStyleLayoutMs: 0 };
    const input = r.input ?? { count: 0, p95Ms: 0, maxMs: 0, slowestType: "" };
    return `| ${r.scenario} | ${loaf.count} | ${loaf.maxMs} | ${loaf.maxBlockingMs} | ${loaf.totalStyleLayoutMs} | ${input.count} | ${input.p95Ms} | ${input.maxMs} | ${input.slowestType || "—"} |`;
  });

  const counterRows = reports.map((r) => {
    const interesting = Object.entries(r.rates || {})
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${v}/s`)
      .join(", ");
    return `| ${r.scenario} | ${interesting || "—"} |`;
  });

  const ttvRows = [];
  for (const r of reports) {
    const entries = Object.entries(r.ttv || {});
    if (entries.length === 0) continue;
    for (const [name, s] of entries) {
      ttvRows.push(
        `| ${r.scenario} | ${name} | ${s.count} | **${s.p50}** | **${s.p95}** | ${s.max} |`
      );
    }
  }

  return [
    `# Flow perf run — ${meta.label}`,
    "",
    `- **Mode:** ${meta.mode}`,
    `- **Surface:** ${meta.surface.w}x${meta.surface.h} @DPR ${meta.surface.dpr}${meta.surface.hidden ? " (HIDDEN)" : ""}`,
    `- **Display:** ~${reports[0]?.estimatedHz ?? "?"}Hz (budget ${reports[0]?.budgetMs ?? "?"}ms/frame)`,
    `- **Sample:** ${SAMPLE_MS}ms per scenario`,
    `- **Pass rule:** p95 <= budget x ${P95_BUDGET_MULTIPLIER} and jank <= ${MAX_JANK_PCT}%`,
    meta.baseline ? `- **Compared against:** ${meta.baselineLabel}` : "- **Baseline:** none recorded yet",
    "",
    "| scenario | verdict | fps | p50 | p95 | p99 | max | jank | long tasks | p95 Δ |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
    "## Responsiveness (long animation frames + input latency)",
    "",
    "| scenario | LoAF | max ms | max blocking | style+layout ms | slow events | p95 ms | max ms | slowest |",
    "|---|---|---|---|---|---|---|---|---|",
    ...responsivenessRows,
    "",
    "## Time-to-visible (Phase 1)",
    "",
    "| scenario | interaction | n | p50 ms | p95 ms | max ms |",
    "|---|---|---|---|---|---|",
    ...(ttvRows.length ? ttvRows : ["| — | — | 0 | — | — | — |"]),
    "",
    "## Event rates",
    "",
    "| scenario | rates |",
    "|---|---|",
    ...counterRows,
    "",
    "## What each scenario is for",
    "",
    ...reports.map((r) => `- **${r.scenario}** — ${meta.why[r.scenario] ?? ""}`),
  ].join("\n");
}

// ---------------------------------------------------------------------------

async function main() {
  fs.mkdirSync(PERF_DIR, { recursive: true });

  await waitFor(`${CDP}/json/version`, 20000, "CDP");
  const { browser, page } = await connectPage();
  await bindSessionFromPage(page);
  const health = await waitForHealth(API, 20000, "Flow API");

  // Measure the operator's real atmosphere file unless one was passed explicitly.
  if (!MP4_PATH) {
    try {
      const raw = await getSetting("workspace-atmosphere");
      const prefs = raw ? JSON.parse(raw) : null;
      if (prefs?.path && fs.existsSync(prefs.path)) {
        MP4_PATH = prefs.path;
        console.log(`Atmosphere: ${path.basename(MP4_PATH)}`);
      }
    } catch {
      /* atmosphere scenarios will be skipped */
    }
  }
  if (!MP4_PATH) console.log("Atmosphere: none configured — video scenarios skipped");

  const mode = page.url().includes("1420") ? "dev" : "release";
  console.log(`Flow ${health.version} (${mode}) — sampling ${SAMPLE_MS}ms per scenario\n`);

  const priorLayout = await getSetting("workspace-layout").catch(() => null);
  const priorAtmosphere = await getSetting("workspace-atmosphere").catch(() => null);

  const session = await page.context().newCDPSession(page);
  const probeReady = await page.evaluate(() => typeof window.__HANATRA_PERF__?.start === "function");
  if (!probeReady) {
    throw new Error("perf probe missing — rebuild the frontend (installPerfProbe in main.tsx)");
  }

  // An occluded or minimized window lets the compositor skip work, which produces
  // flattering nonsense. Force it visible and record what we actually measured.
  try {
    const { windowId } = await session.send("Browser.getWindowForTarget");
    await session.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    await session.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "maximized" } });
    await sleep(700);
  } catch (e) {
    console.log(`  (could not maximize window: ${e.message})`);
  }
  const surface = await page.evaluate(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
    dpr: window.devicePixelRatio,
    hidden: document.hidden,
  }));
  console.log(
    `  surface ${surface.w}x${surface.h} @DPR ${surface.dpr}${surface.hidden ? " (HIDDEN — numbers not trustworthy)" : ""}\n`
  );
  if (surface.w < 800 || surface.h < 600) {
    console.log("  WARNING: window is small; scenario layout assumes ~1720x900\n");
  }

  const scenarios = buildScenarios(page, session);
  const reports = [];
  const why = {};

  try {
    for (const sc of scenarios) {
      process.stdout.write(`  ${sc.name.padEnd(26)}`);
      why[sc.name] = sc.why;
      try {
        const report =
          sc.kind === "ttv"
            ? await measureTtv(page, sc.name, sc)
            : await measure(page, sc.name, sc);
        reports.push(report);
        const ttvSummary = Object.entries(report.ttv || {})
          .map(([k, v]) => `${k} p95=${v.p95}ms`)
          .join(" ");
        console.log(
          `${report.verdict.padEnd(8)} p95 ${String(report.frameMs?.p95 ?? "—").padStart(6)}ms  ` +
            `jank ${String(report.jank?.pct ?? 0).padStart(5)}%  fps ${String(report.fps ?? 0).padStart(5)}  ` +
            `loaf ${String(report.longAnimationFrames?.count ?? 0).padStart(4)}/${String(
              report.longAnimationFrames?.maxMs ?? 0
            ).padStart(6)}ms  input p95 ${String(report.input?.p95Ms ?? 0).padStart(6)}ms` +
            (ttvSummary ? `  ttv ${ttvSummary}` : "")
        );
      } catch (e) {
        console.log(`ERROR    ${e.message}`);
        reports.push({
          scenario: sc.name,
          verdict: "ERROR",
          error: String(e.message || e),
          fps: 0,
          frameMs: { p50: 0, p95: 0, p99: 0, max: 0 },
          jank: { pct: 0, count: 0, worstMs: 0 },
          longTasks: { count: 0, totalMs: 0, maxMs: 0 },
          rates: {},
        });
      }
    }
  } finally {
    await withStore(page, RESET).catch(() => {});
    try {
      if (priorLayout != null) await saveSetting("workspace-layout", priorLayout);
      if (priorAtmosphere != null) await saveSetting("workspace-atmosphere", priorAtmosphere);
    } catch {
      /* best effort */
    }
    await browser.close().catch(() => {});
  }

  let baseline = null;
  let baselineLabel = "";
  if (fs.existsSync(BASELINE_PATH)) {
    const raw = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
    baselineLabel = raw.label;
    baseline = Object.fromEntries(raw.reports.map((r) => [r.scenario, r]));
  }

  const meta = { label: RUN_LABEL, mode, baseline, baselineLabel, why, surface };
  const payload = {
    label: RUN_LABEL,
    mode,
    surface,
    recordedAt: new Date().toISOString(),
    version: health.version,
    reports,
  };

  const jsonPath = path.join(PERF_DIR, `run-${RUN_LABEL}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2));
  fs.writeFileSync(path.join(PERF_DIR, `run-${RUN_LABEL}.md`), fmt(reports, meta));
  if (IS_BASELINE) {
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(payload, null, 2));
    console.log(`\nBaseline recorded → ${BASELINE_PATH}`);
  }

  console.log(`\nReport → ${jsonPath.replace(/\.json$/, ".md")}`);
  const failed = reports.filter((r) => r.verdict === "FAIL" || r.verdict === "ERROR");
  console.log(
    failed.length
      ? `\n${failed.length}/${reports.length} scenarios over budget: ${failed.map((r) => r.scenario).join(", ")}`
      : `\nAll ${reports.length} scenarios within budget.`
  );
  process.exitCode = 0; // reporting tool: never fail the shell on perf numbers
}

main().catch((e) => {
  console.error(`\nharness error: ${e.message}`);
  process.exitCode = 1;
});
