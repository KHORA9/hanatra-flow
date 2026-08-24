const { chromium } = require("playwright");

(async () => {
  const b = await chromium.connectOverCDP("http://127.0.0.1:9223");
  const ctx = b.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes("localhost:1420"));
  const probe = await page.evaluate(() => {
    const panels = [...document.querySelectorAll("[data-panel-type=terminal]")];
    const el = panels.find((p) => p.style.display !== "none");
    if (!el) return null;
    const content = el.querySelector(".flex-1");
    if (content) content.style.background = "#ff0000";
    const xterm = el.querySelector(".xterm");
    const screen = el.querySelector(".xterm-screen");
    const canvas = el.querySelector("canvas");
    return {
      hasXterm: !!xterm,
      hasScreen: !!screen,
      canvasCount: el.querySelectorAll("canvas").length,
      canvasBg: canvas ? getComputedStyle(canvas).backgroundColor : null,
      screenBg: screen ? getComputedStyle(screen).backgroundColor : null,
      xtermBg: xterm ? getComputedStyle(xterm).backgroundColor : null,
    };
  });
  console.log("PROBE", JSON.stringify(probe));
  await page.waitForTimeout(400);
  const term = await page.evaluate(() => {
    const panels = [...document.querySelectorAll("[data-panel-type=terminal]")];
    const el = panels.find((p) => p.style.display !== "none");
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: Math.min(r.width, 900), height: Math.min(r.height, 700) };
  });
  await page.screenshot({
    path: "../hanatra-flow-concepts/verify-term-red.png",
    clip: { x: term.x, y: term.y, width: term.width, height: term.height },
  });
  await b.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
