const { chromium } = require("playwright");

(async () => {
  const b = await chromium.connectOverCDP("http://127.0.0.1:9223");
  const ctx = b.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes("localhost:1420"));
  const session = await ctx.newCDPSession(page);
  const { windowId } = await session.send("Browser.getWindowForTarget");
  await session.send("Browser.setWindowBounds", {
    windowId,
    bounds: { width: 3440, height: 1440, windowState: "normal" },
  });
  await page.reload();
  await page.waitForTimeout(3500);

  const spine = await page.evaluate(() => {
    const el = document.querySelector(".spine-shell");
    const r = el.getBoundingClientRect();
    return {
      w: r.width,
      varSet: getComputedStyle(document.documentElement).getPropertyValue("--spine-w"),
      wordFs: getComputedStyle(document.querySelector(".spine-word")).fontSize,
    };
  });
  console.log("SPINE", JSON.stringify(spine));
  await page.screenshot({
    path: "../hanatra-flow-concepts/verify-spine-crop.png",
    clip: { x: 0, y: 0, width: 240, height: 1440 },
  });

  const term = await page.evaluate(() => {
    const panels = [...document.querySelectorAll("[data-panel-type=terminal]")];
    const el = panels.find((p) => p.style.display !== "none");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.x,
      y: r.y,
      width: Math.min(r.width, 900),
      height: Math.min(r.height, 700),
      shellBg: getComputedStyle(el).backgroundColor,
    };
  });
  console.log("TERM", JSON.stringify(term));
  if (term) {
    await page.screenshot({
      path: "../hanatra-flow-concepts/verify-term-crop.png",
      clip: { x: term.x, y: term.y, width: term.width, height: term.height },
    });
  }
  await b.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
