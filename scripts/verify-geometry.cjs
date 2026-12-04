const { chromium } = require("playwright");

(async () => {
  const b = await chromium.connectOverCDP("http://127.0.0.1:9223");
  const ctx = b.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes("localhost:1420"));
  const session = await ctx.newCDPSession(page);
  const { windowId } = await session.send("Browser.getWindowForTarget");

  await session.send("Browser.setWindowBounds", {
    windowId,
    bounds: { width: 1720, height: 900, windowState: "normal" },
  });
  await page.reload();
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    const s = window.__HANATRA_FLOW_STORE__.getState();
    s.closeAllPanels();
    s.openPanel("launcher");
  });
  await page.waitForTimeout(1200);

  const clickTab = async (label) => {
    const pos = await page.evaluate((label) => {
      const el = [...document.querySelectorAll("[data-panel-type=launcher]")].find((p) => p.style.display !== "none");
      const b = [...el.querySelectorAll("button")].find((x) => (x.textContent || "").trim() === label);
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }, label);
    if (pos) { await page.mouse.click(pos.x, pos.y); await page.waitForTimeout(500); }
  };

  const clickTool = async (name) => {
    const pos = await page.evaluate((name) => {
      const el = [...document.querySelectorAll("[data-panel-type=launcher]")].find((p) => p.style.display !== "none");
      const cards = [...el.querySelectorAll(".group.relative")];
      const card = cards.find((c) => (c.querySelector("button span")?.textContent || "").trim() === name);
      if (!card) return null;
      const btn = card.querySelector("button");
      const r = btn.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }, name);
    if (!pos) return { name, clicked: false, reason: "card not found" };
    await page.mouse.click(pos.x, pos.y);
    await page.waitForTimeout(1200);
    const out = await page.evaluate(() => {
      const s = window.__HANATRA_FLOW_STORE__.getState();
      const last = s.panels[s.panels.length - 1];
      const el = last ? document.querySelector(`[data-panel-id="${last.id}"]`) : null;
      const overlay = el ? [...el.querySelectorAll("div")].find((d) => d.textContent.includes("Starting")) : null;
      return {
        type: last?.type,
        title: last?.title,
        overlay: overlay ? overlay.textContent.trim() : null,
      };
    });
    return { name, clicked: true, ...out };
  };

  const results = [];
  const CLI = ["Claude Code", "opencode", "Codex", "Kimi Code", "Pi Coding Agent", "Cursor Agent", "Hermes Agent", "Oh My Pi", "Plain Shell"];
  for (const name of CLI) {
    results.push(await clickTool(name));
    await page.evaluate(() => {
      const s = window.__HANATRA_FLOW_STORE__.getState();
      for (const t of s.panels.filter((p) => p.type === "terminal")) s.closePanel(t.id);
    });
    await page.waitForTimeout(600);
  }

  await clickTab("Chat");
  for (const name of ["chat.z.ai", "Qwen Chat", "DeepSeek"]) {
    results.push(await clickTool(name));
    await page.evaluate(() => {
      const s = window.__HANATRA_FLOW_STORE__.getState();
      for (const w of s.panels.filter((p) => p.type === "webview")) s.closePanel(w.id);
    });
    await page.waitForTimeout(600);
  }

  await clickTab("Research");
  for (const name of ["YouTube", "Google"]) {
    results.push(await clickTool(name));
    await page.evaluate(() => {
      const s = window.__HANATRA_FLOW_STORE__.getState();
      for (const w of s.panels.filter((p) => p.type === "webview")) s.closePanel(w.id);
    });
    await page.waitForTimeout(600);
  }

  console.log("RESULTS", JSON.stringify(results, null, 1));
  await b.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});