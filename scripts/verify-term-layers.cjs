const { chromium } = require("playwright");

(async () => {
  const b = await chromium.connectOverCDP("http://127.0.0.1:9223");
  const ctx = b.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes("localhost:1420"));
  const layers = await page.evaluate(() => {
    const panels = [...document.querySelectorAll("[data-panel-type=terminal]")];
    const el = panels.find((p) => p.style.display !== "none");
    if (!el) return null;
    const out = [];
    const walk = (node, depth) => {
      if (depth > 8 || !node) return;
      const cs = getComputedStyle(node);
      const bg = cs.backgroundColor;
      const opaque = bg && !bg.includes("0, 0, 0, 0") && !bg.includes("rgba(0, 0, 0, 0)");
      if (opaque || node.className?.toString?.().includes("xterm")) {
        out.push({
          tag: node.tagName,
          cls: (node.className?.toString?.() || "").slice(0, 60),
          bg,
          inline: (node.getAttribute("style") || "").slice(0, 120),
          opaque,
        });
      }
      for (const child of node.children) walk(child, depth + 1);
    };
    walk(el, 0);
    return out;
  });
  console.log(JSON.stringify(layers, null, 1));
  await b.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
