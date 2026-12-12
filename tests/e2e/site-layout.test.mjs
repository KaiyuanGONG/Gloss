import assert from "node:assert/strict";
import { listenSafe } from "../fixtures/loopback.mjs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname } from "node:path";
import test from "node:test";
import { chromium } from "playwright";

const site = new URL("../../site/", import.meta.url);
const mime = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
const headersByPath = new Map();
let activeHeaders;
for (const line of (await readFile(new URL("_headers", site), "utf8")).split(/\r?\n/)) {
  if (!line.trim()) continue;
  if (!/^\s/.test(line)) {
    activeHeaders = {};
    headersByPath.set(line.trim(), activeHeaders);
  } else {
    const colon = line.indexOf(":");
    activeHeaders[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
}
const siteHeaders = headersByPath.get("/*");
assert.match(siteHeaders["content-security-policy"], /style-src 'self'; script-src 'self'(?:;|$)/);

let server;
let origin;
let browser;
test.before(async () => {
  server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    const file = pathname === "/" ? "/index.html" : pathname === "/privacy" ? "/privacy.html" : pathname;
    const type = mime[extname(file)];
    try {
      if (!type || !/^\/[\w.-]+$/.test(file)) throw new Error("Not a site file");
      const body = await readFile(new URL(file.slice(1), site));
      res.writeHead(200, {
        ...siteHeaders, ...headersByPath.get(pathname),
        "content-type": type,
      }).end(body);
    } catch {
      res.writeHead(404, siteHeaders).end();
    }
  });
  await listenSafe(server);
  origin = `http://127.0.0.1:${server.address().port}`;
  try {
    browser = await chromium.launch();
  } catch (bundledError) {
    try {
      browser = await chromium.launch({ channel: "chrome" });
    } catch (chromeError) {
      throw new AggregateError([bundledError, chromeError], "Chromium or Chrome is required for the website layout tests");
    }
  }
});
test.after(async () => {
  try {
    await browser?.close();
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
  }
});

const colors = { dark: ["#050507", "rgb(5, 5, 7)"], light: ["#f5f5f7", "rgb(245, 245, 247)"] };
const copy = {
  zh: {
    trial: "免配置直接试 7 天", web: "打开在线网页版", scenes: "查看五种场景示例", github: "GitHub 开源",
    promo: "限时推广福利 · 小白零配置免费用", invite: "打开体验入口", privacy: "隐私说明",
  },
  en: {
    trial: "Try 7 days free", web: "Open Web App", scenes: "See 5 scene demos", github: "Star on GitHub",
    promo: "Launch Offer · Free & Zero-Setup for Beginners", invite: "Open the invite page", privacy: "Privacy notice",
  },
};

async function openPage(t, route, { viewport, lang, theme, reducedMotion = "reduce", deviceScaleFactor = 1 }) {
  const context = await browser.newContext({
    viewport, locale: lang === "zh" ? "zh-CN" : "en-US", colorScheme: theme, reducedMotion, deviceScaleFactor,
    isMobile: viewport.width <= 430, hasTouch: viewport.width <= 430,
  });
  t.after(() => context.close());
  const errors = [];
  await context.addInitScript(() => {
    window.layoutViolations = [];
    window.layoutInlineStyles = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.layoutViolations.push(`${event.effectiveDirective} blocked ${event.blockedURI}`);
    });
    const record = (el) => window.layoutInlineStyles.push(el.tagName);
    new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.type === "attributes") record(change.target);
        for (const node of change.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.matches("[style]")) record(node);
          for (const child of node.querySelectorAll("[style]")) record(child);
        }
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4_000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const response = await page.goto(`${origin}/${route}?lang=${lang}`);
  assert.equal(response.status(), 200);
  for (const [name, value] of Object.entries(siteHeaders)) assert.equal(response.headers()[name], value);
  assert.equal(await page.locator("html").getAttribute("lang"), lang === "zh" ? "zh-CN" : "en");
  return { page, errors };
}

async function assertHealthy({ page, errors }) {
  assert.deepEqual(await page.evaluate(() => window.layoutViolations), [], "CSP violations");
  assert.deepEqual(errors, [], "browser console and page errors");
  assert.deepEqual(await page.evaluate(() => window.layoutInlineStyles), [], "no transient inline styles");
  assert.equal(await page.locator('[style], script:not([src], [type="application/ld+json"])').count(), 0,
    "no inline styles or executable scripts");
  const { rootWidth, rootScrollWidth, bodyWidth, bodyScrollWidth } = await page.evaluate(() => ({
    rootWidth: document.documentElement.clientWidth, rootScrollWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.clientWidth, bodyScrollWidth: document.body.scrollWidth,
  }));
  assert.ok(rootScrollWidth <= rootWidth, `horizontal page overflow: ${rootScrollWidth} > ${rootWidth}`);
  assert.ok(bodyScrollWidth <= bodyWidth, `horizontal body overflow: ${bodyScrollWidth} > ${bodyWidth}`);
}

async function assertTheme(page, theme) {
  const [hex, rgb] = colors[theme];
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute("content"), hex);
  assert.equal(await page.locator("[data-theme-toggle]").getAttribute("aria-pressed"), String(theme === "dark"));
  const canvas = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).backgroundColor,
    body: getComputedStyle(document.body).backgroundColor,
    scrollbar: getComputedStyle(document.documentElement).scrollbarColor,
  }));
  assert.equal(canvas.html, rgb, "root canvas matches the current theme");
  assert.equal(canvas.body, rgb, "body canvas matches the current theme");
  if (theme === "dark") assert.notEqual(canvas.scrollbar, "auto", "dark scrollbar colors are explicit");
}

// Inspect the painted line fragments. Element dimensions alone do not reveal
// wrapped labels or text that extends outside an ancestor's clipping box.
async function assertUnclipped(scope, selector) {
  const result = await scope.evaluate((root, selector) => {
    const issues = new Set();
    let fragments = 0;
    const tolerance = 1.5;
    for (const el of root.querySelectorAll(selector)) {
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (!rect.width || !rect.height) continue;
          fragments++;
          const label = node.textContent.trim().slice(0, 60);
          if (rect.left < -tolerance || rect.right > document.documentElement.clientWidth + tolerance) {
            issues.add(`"${label}" extends past the page`);
          }
          for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            const bounds = parent.getBoundingClientRect();
            const clipsX = /^(hidden|clip)$/.test(style.overflowX);
            const clipsY = /^(hidden|clip)$/.test(style.overflowY);
            if ((clipsX && (rect.left < bounds.left - tolerance || rect.right > bounds.right + tolerance)) ||
                (clipsY && (rect.top < bounds.top - tolerance || rect.bottom > bounds.bottom + tolerance))) {
              issues.add(`"${label}" clipped by ${parent.tagName.toLowerCase()}.${parent.classList[0] ?? ""}`);
            }
          }
        }
      }
    }
    return { fragments, issues: [...issues] };
  }, selector);
  assert.ok(result.fragments > 0, `expected painted text matching ${selector}`);
  assert.deepEqual(result.issues, [], selector);
}

function assertApart(boxes, message) {
  for (const [i, a] of boxes.entries()) {
    assert.ok(a && a.width && a.height, `${message}: box ${i + 1} is visible`);
    for (const b of boxes.slice(0, i)) {
      const x = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const y = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      assert.ok(x <= 1 || y <= 1, `${message}: overlap of ${x.toFixed(1)}×${y.toFixed(1)} px`);
    }
  }
}

async function boxes(scope, selector) {
  return Promise.all((await scope.locator(selector).all()).map((node) => node.boundingBox()));
}

async function assertGlossNotes(scope, selector, paragraph) {
  const issues = await scope.evaluate((root, { selector, paragraph }) => {
    const problems = [];
    for (const note of root.querySelectorAll(selector)) {
      if (!note.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const container = note.closest(paragraph);
      const bounds = container.getBoundingClientRect();
      const bubble = note.getBoundingClientRect();
      if (bubble.left < bounds.left - 1 || bubble.right > bounds.right + 1) {
        problems.push(`"${note.textContent.trim()}" extends outside its text container`);
      }
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (note.contains(node) || !node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          const x = Math.min(bubble.right, rect.right) - Math.max(bubble.left, rect.left);
          const y = Math.min(bubble.bottom, rect.bottom) - Math.max(bubble.top, rect.top);
          if (x > 1.5 && y > 1.5) problems.push(`"${note.textContent.trim()}" covers "${node.textContent.trim()}"`);
        }
      }
    }
    return problems;
  }, { selector, paragraph });
  assert.deepEqual(issues, [], selector);
}

async function assertCtas(page, lang) {
  const ctas = page.locator(".hero .cta");
  const links = ["trial", "web", "scenes", "github"].map((key) =>
    ctas.getByRole("link", { name: copy[lang][key], exact: true }));
  const [trial, web, scenes, github] = links;
  assert.equal(await ctas.locator("a:visible").count(), 4);
  assert.equal(await ctas.locator("[data-download][hidden]").boundingBox(), null, "hidden download takes no space");
  assert.equal(await trial.getAttribute("href"), "#trial");
  assert.equal(await page.locator("section#trial").count(), 1);
  assert.equal(await web.getAttribute("href"), "https://app.meetgloss.com");
  assert.equal(await scenes.getAttribute("href"), "#scenes");
  assert.equal(await github.getAttribute("href"), "https://github.com/KaiyuanGONG/Gloss");
  assert.equal(await trial.evaluate((el) => el.matches(".button.primary")), true);
  assert.equal(await web.evaluate((el) => el.matches(".button[data-web-app]:not(.primary)")), true);
  assert.equal(await scenes.evaluate((el) => el.matches(".button:not(.primary)")), true);
  assert.equal(await github.evaluate((el) => el.matches(".button.github[data-github]:not(.primary)")), true);
  assert.equal(await github.locator('svg[aria-hidden="true"]:visible').count(), 1);

  const viewport = page.viewportSize();
  const geometry = await Promise.all(links.map((link) => link.boundingBox()));
  assertApart(geometry, "hero buttons");
  const [topLeft, topRight, bottomLeft, bottomRight] = geometry;
  const aligned = (a, b, message) => assert.ok(Math.abs(a - b) <= 1.5, `${message}: ${a}px vs ${b}px`);
  aligned(topLeft.y, topRight.y, "top row");
  aligned(bottomLeft.y, bottomRight.y, "bottom row");
  assert.ok(topLeft.y + topLeft.height < bottomLeft.y, "the second row sits below the first");
  assert.ok(topLeft.x + topLeft.width < topRight.x, "the second column sits to the right of the first");
  aligned(topLeft.x, bottomLeft.x, "left column");
  aligned(topRight.x, bottomRight.x, "right column");
  for (const [i, link] of links.entries()) {
    const box = geometry[i];
    const name = await link.innerText();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width && box.y >= 0 && box.y + box.height <= viewport.height,
      `hero link fits in the first viewport: ${name}`);
    aligned(box.width, topLeft.width, `${name} button width`);
    aligned(box.height, topLeft.height, `${name} button height`);
    const label = await link.locator("span[lang]:visible").evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].filter((rect) => rect.width && rect.height).map((rect) => rect.toJSON());
    });
    assert.equal(label.length, 1, `${name} sits on one line`);
    assert.ok(label[0].left >= box.x && label[0].right <= box.x + box.width, `${name} fits within its button`);
    const icon = await link.locator("svg:visible").all();
    const iconBox = icon.length ? await icon[0].boundingBox() : null;
    const contentLeft = Math.min(label[0].left, iconBox?.x ?? label[0].left);
    const contentRight = Math.max(label[0].right, iconBox ? iconBox.x + iconBox.width : label[0].right);
    aligned((contentLeft + contentRight) / 2, box.x + box.width / 2, `${name} content center`);
    await link.click({ trial: true });
  }

  const promo = page.locator(".hero-promo");
  assert.ok(await promo.getByText(copy[lang].promo, { exact: true }).isVisible(), "launch offer badge is visible");
  assert.equal(await promo.getByRole("link", { name: copy[lang].invite, exact: true }).getAttribute("href"),
    "https://try.meetgloss.com");
  const edition = page.locator(".edition").filter({ has: page.locator("[data-web-app]") });
  for (const selector of ['[href="#trial"]', "[data-trial-link]", "[data-web-app]"]) {
    const links = edition.locator(`${selector}:visible`);
    assert.equal(await links.count(), 1, `the PWA edition keeps the ${selector} link`);
  }
}

async function assertDemo(page) {
  const demo = page.locator("[data-demo]");
  assertApart(await boxes(demo, ".demo-tabs, .demo-playback"), "demo tabs and playback");
  assertApart(await boxes(demo, ".demo-toolbar button"), "demo buttons");
  const main = demo.locator(".demo-body");
  await main.locator(".demo-answer.show").waitFor();
  assert.ok(await main.locator(".line.show .said").count() >= 2, "the demo shows multiple caption lines");
  const narrow = await demo.evaluate((el) => el.clientWidth < 480);
  if (narrow) {
    assert.equal(await main.locator(".g-word.show .g-note:visible").count(), 1, "the narrow transcript keeps its vocabulary note");
    assertApart(await boxes(main, ".line.show"), "transcript lines");
    await assertGlossNotes(main, ".g-note", ".line");
  }
  // The compact desktop transcript may scroll inside its own pane.
  const lines = main.locator(".demo-lines");
  const captions = await lines.locator(".line.show").all();
  for (const caption of captions) {
    await caption.evaluate((el) => {
      const list = el.parentElement;
      if (list.scrollHeight > list.clientHeight) list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top;
    });
    await assertUnclipped(caption, ".speaker-pill, .said, .tr");
  }
  await assertUnclipped(main, ".demo-page-title, .demo-page-summary, .demo-tts-text, .demo-alert, .demo-points, .demo-say");
  const pause = demo.locator("[data-demo-toggle]");
  await pause.click();
  assert.equal(await pause.getAttribute("aria-pressed"), "true");
  await demo.locator('[data-demo-view="float"]').click();
  assert.equal(await demo.locator('[data-demo-view="float"]').getAttribute("aria-selected"), "true");
  assert.equal(await main.isVisible(), false);
  const floating = demo.locator(".demo-float");
  await floating.locator(".float-caption.show").waitFor();
  assert.equal(await floating.locator(".float-q.show").count(), 2);
  if (narrow) assertApart(await boxes(floating, ".share-screen, .hud"), "shared slide and floating window");
  assertApart(await boxes(floating, ".float-q, .float-caption"), "floating cards and captions");
  await assertUnclipped(floating, ".share-flag, .share-slide-title, .share-seen, .float-bar, .float-q, .float-caption");
  await demo.locator('[data-demo-view="main"]').click();
  assert.equal(await demo.locator('[data-demo-view="main"]').getAttribute("aria-selected"), "true");
  assert.equal(await floating.isVisible(), false);
  await main.locator(".demo-answer.show").waitFor();
  await demo.locator("[data-demo-replay]").click();
  assert.equal(await pause.getAttribute("aria-pressed"), "false");
}

async function assertScenes(page, width) {
  const tabs = page.locator(".scene-tabs");
  const buttons = await tabs.locator("[data-scene]").all();
  assert.equal(buttons.length, 5);
  if (width <= 430) {
    const rows = new Set((await boxes(tabs, "[data-scene]")).map((box) => Math.round(box.y)));
    assert.equal(rows.size, 1, "scene tabs form a single horizontal row");
    assert.equal(await tabs.evaluate((el) => getComputedStyle(el).scrollbarWidth), "none");
  }
  const heights = [];
  // Exercise all five panels, including switching back to the initial one.
  for (const tab of [...buttons.slice(1), buttons[0]]) {
    const scene = await tab.getAttribute("data-scene");
    if (width <= 430) {
      // Activate before Playwright has a chance to scroll the button itself.
      // This verifies the page brings the selected tab into its own viewport.
      await tab.evaluate((el) => el.click());
      await page.waitForFunction((id) => {
        const button = document.querySelector(`[data-scene="${id}"]`);
        const strip = button.parentElement.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        return box.left >= strip.left - 1 && box.right <= strip.right + 1;
      }, scene, { timeout: 1_500 });
    } else {
      await tab.click();
    }
    assert.equal(await tab.getAttribute("aria-selected"), "true");
    assert.equal(await tabs.locator('[aria-selected="true"]').count(), 1);
    const panel = page.locator(`[data-scene-panel="${scene}"]`);
    const deck = page.locator(".scene-deck");
    assert.equal(await deck.locator(".scene:visible").count(), 1);
    assertApart(await boxes(panel, ".scene-copy, .sv"), `${scene} copy and preview`);
    assertApart(await boxes(panel, ".sv-chrome, .sv-band"), `${scene} preview bands`);
    await assertUnclipped(panel, ".scene-copy, .sv-chrome, .sv-band");
    if (scene === "lecture") await assertGlossNotes(panel, ".sv-g-note", ".sv-line");
    if (scene === "interview") {
      assertApart(await boxes(panel, ".sv-peer, .sv-overlay"), "interview peer and overlay");
      assertApart(await boxes(panel, ".sv-peer, .sv-star"), "interview peer and answer steps");
    }
    if (width < 992) {
      const inactiveSizes = await deck.locator(".scene:not(.is-active)").evaluateAll((els) => els.map((el) => el.offsetHeight));
      assert.deepEqual(inactiveSizes, [0, 0, 0, 0], "inactive scenes take no space in the single-column deck");
    }
    heights.push((await deck.boundingBox()).height);
  }
  if (width >= 992) assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, "desktop scene deck keeps its height");
  await assertUnclipped(page.locator(".vis-gloss-sentence"), ".vis-gloss-tag, .vis-word, .vis-phrase");
  await assertGlossNotes(page.locator(".vis-gloss"), ".vis-gloss-tag", ".vis-gloss-sentence");
}

async function assertStickyMatrix(page) {
  const result = await page.locator(".matrix-wrap").evaluate((wrap) => {
    wrap.scrollLeft = wrap.scrollWidth;
    const left = wrap.getBoundingClientRect().left;
    return {
      offset: wrap.scrollLeft,
      cells: [...wrap.querySelectorAll("thead th:first-child, tbody th")].map((cell) => {
        const style = getComputedStyle(cell);
        return { delta: cell.getBoundingClientRect().left - left, position: style.position, background: style.backgroundColor };
      }),
    };
  });
  assert.ok(result.offset > 0 && result.cells.length > 1, "the matrix scrolls horizontally on mobile");
  for (const cell of result.cells) {
    assert.ok(Math.abs(cell.delta) <= 2, "the first matrix column stays against the left edge");
    assert.equal(cell.position, "sticky");
    assert.match(cell.background, /^rgb\(/, "the sticky labels have an opaque background");
  }
}

const viewports = [
  [320, 720], [360, 780], [390, 844], [430, 900], [768, 1024],
  [1280, 720, 1.25], [1440, 800, 1.5], [1440, 900],
];
test("Windows download links, social profiles, and explicit language work across pages", async (t) => {
  const { page } = await openPage(t, "index.html", { viewport: { width: 360, height: 780 }, lang: "zh", theme: "light" });
  await page.goto(`${origin}/?lang=en`);
  const windowsCard = page.locator("#editions .edition.featured");
  assert.equal(await windowsCard.locator("a[data-download]").isVisible(), true);
  assert.match(await windowsCard.locator("a[data-download]").getAttribute("href"), /\/releases\/download\/v1\.2\.5\/Gloss\.Setup\.1\.2\.5\.exe$/);
  assert.match((await windowsCard.locator(".edition-platforms").innerText()) ?? "", /v1\.2\.5/);
  assert.equal(await windowsCard.locator("[data-download-portable]:visible").count(), 1);
  assert.equal(await windowsCard.locator('a[href="#trial"]:visible').count(), 1);
  assert.equal(await page.locator("footer [data-douyin]").isVisible(), true);
  assert.equal(await page.locator("footer [data-xiaohongshu]").isVisible(), true);
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/privacy" && url.searchParams.get("lang") === "en"),
    page.locator(".consent").getByRole("link", { name: "privacy notice" }).click(),
  ]);
  await page.waitForFunction(() => document.documentElement.lang === "en");
  assert.equal(new URL(page.url()).searchParams.get("lang"), "en");
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  await page.locator("[data-lang-toggle]").click();
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("lang") === "zh"),
    page.locator("footer").getByRole("link", { name: "首页" }).click(),
  ]);
  await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
  assert.equal(new URL(page.url()).searchParams.get("lang"), "zh");
  assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
});
for (const [width, height, deviceScaleFactor] of viewports) {
  for (const lang of ["zh", "en"]) {
    for (const theme of ["light", "dark"]) {
      const run = { viewport: { width, height }, lang, theme, deviceScaleFactor };
      for (const route of ["index.html", "privacy.html"]) {
        test(`${route} at ${width}×${height}, ${lang}, ${theme}`, { timeout: 30_000 }, async (t) => {
          const session = await openPage(t, route, run);
          const { page } = session;
          await assertTheme(page, theme);
          await assertHealthy(session);
          const toggle = page.locator("[data-theme-toggle]");
          await toggle.click();
          await assertTheme(page, theme === "dark" ? "light" : "dark");
          await toggle.click();
          await assertTheme(page, theme);
          if (route === "index.html") {
            await assertCtas(page, lang);
            if (width >= 1280) {
              assert.equal(await page.locator(".lang-list li:visible").count(), 11);
              const heroPadTop = await page.locator(".hero").evaluate((el) => parseFloat(getComputedStyle(el).paddingTop));
              assert.ok(heroPadTop >= 24 && heroPadTop <= 60, `desktop hero uses fluid non-cramped top spacing (got ${heroPadTop}px)`);
              if (height >= 900 || (lang === "zh" && width >= 1440 && height >= 800)) {
                const strip = await page.locator(".lang-strip").boundingBox();
                assert.ok(strip && strip.y + strip.height <= height + 2,
                  `11-language strip stays cleanly inside desktop viewport (ends at ${strip?.y + strip?.height}px vs ${height}px)`);
              }
            }
            await assertDemo(page);
            await assertScenes(page, width);
            if (width <= 430) await assertStickyMatrix(page);
          } else {
            assert.equal(await page.locator("h1").innerText(), copy[lang].privacy);
          }
          await assertHealthy(session);
        });
      }
    }
  }
}

test("dark aura has no bright line at the edges of an odd, fractionally scaled viewport", { timeout: 15_000 }, async (t) => {
  const session = await openPage(t, "index.html", {
    viewport: { width: 1521, height: 851 }, lang: "en", theme: "dark",
    reducedMotion: "no-preference", deviceScaleFactor: 1.25,
  });
  const { page } = session;
  await assertTheme(page, "dark");
  assert.equal(await page.evaluate(() => window.devicePixelRatio), 1.25);
  assert.ok(await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches));
  // Keep the moving additive glow near both edges so incomplete clears accumulate.
  await page.mouse.move(1510, 840);
  const edges = await page.locator("canvas[data-aura]").evaluate(async (canvas) => {
    for (let frame = 0; frame < 60; frame++) await new Promise(requestAnimationFrame);
    const { width, height, clientWidth, clientHeight } = canvas;
    const pixels = canvas.getContext("2d").getImageData(0, 0, width, height).data;
    // Raw RGB can be bright at very low alpha, so measure what is actually visible.
    const brightness = (offset) => Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]) * pixels[offset + 3] / 255;
    function scan(start, count, step, inset) {
      let peak = 0;
      let spike = 0;
      for (let i = 0; i < count; i++) {
        const offset = (start + i * step) * 4;
        const edge = brightness(offset);
        peak = Math.max(peak, edge);
        spike = Math.max(spike, edge - brightness(offset - inset * 4));
      }
      return { peak, spike };
    }
    return {
      cssSize: [clientWidth, clientHeight],
      right: scan(width - 1, height, width, 1),
      bottom: scan((height - 1) * width, width, 1, width),
    };
  });
  assert.deepEqual(edges.cssSize.map((size) => size % 2), [1, 1], "the canvas has two odd CSS dimensions");
  for (const edge of ["right", "bottom"]) {
    const { peak, spike } = edges[edge];
    assert.ok(peak >= 40, `the animated glow reaches the ${edge} edge`);
    assert.ok(peak < 225, `no saturated pixels on the ${edge} edge (peak ${peak.toFixed(1)})`);
    assert.ok(spike < 32, `no abrupt bright pixels on the ${edge} edge (spike ${spike.toFixed(1)})`);
  }
  await assertHealthy(session);
});

test("the animated demo has populated panes on arrival, replay and loop", { timeout: 25_000 }, async (t) => {
  const session = await openPage(t, "index.html", {
    viewport: { width: 1280, height: 720 }, lang: "en", theme: "dark", reducedMotion: "no-preference",
  });
  const { page } = session;
  async function frameIsReady() {
    await page.waitForFunction(() => {
      const seeded = [...document.querySelectorAll("[data-demo-page-summary], [data-demo-tts-text]")];
      return seeded.length === 2 && seeded.every((el) =>
        el.textContent.trim() && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    }, undefined, { timeout: 900 });
  }
  await frameIsReady();
  await page.locator("[data-demo-replay]").click();
  await frameIsReady();
  const answer = page.locator(".demo-answer.show");
  await answer.waitFor({ timeout: 8_000 });
  await answer.waitFor({ state: "detached", timeout: 8_000 });
  await frameIsReady();
  await assertHealthy(session);
});

test("theme metadata follows the OS until a saved override is used on both pages", { timeout: 20_000 }, async (t) => {
  const session = await openPage(t, "index.html", { viewport: { width: 768, height: 1024 }, lang: "en", theme: "light" });
  const { page } = session;
  await assertTheme(page, "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.querySelector("[data-theme-toggle]").getAttribute("aria-pressed") === "true");
  await assertTheme(page, "dark");
  await page.locator("[data-theme-toggle]").click();
  await assertTheme(page, "light");
  await assertHealthy(session);
  await page.goto(`${origin}/privacy.html?lang=en`);
  assert.equal(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), true);
  await assertTheme(page, "light");
  await assertHealthy(session);
});

test("wide desktop hero centers cleanly without crowding the comparison section into the first screen", { timeout: 20_000 }, async (t) => {
  for (const lang of ["zh", "en"]) {
    const session = await openPage(t, "index.html", { viewport: { width: 1920, height: 1000 }, lang, theme: "dark" });
    const { page } = session;
    const metrics = await page.evaluate(() => {
      const hero = document.querySelector(".hero").getBoundingClientRect();
      const wrap = document.querySelector(".hero > .wrap").getBoundingClientRect();
      const strip = document.querySelector(".lang-strip").getBoundingClientRect();
      const compare = document.querySelector("#compare").getBoundingClientRect();
      return { heroHeight: hero.height, wrapWidth: wrap.width, stripBottom: strip.bottom, compareTop: compare.top };
    });
    assert.ok(metrics.wrapWidth >= 1340, `ultrawide hero container expands cleanly (${lang}: ${metrics.wrapWidth}px)`);
    assert.ok(metrics.heroHeight >= 800, `tall desktop hero anchors the first viewport (${lang}: ${metrics.heroHeight}px)`);
    assert.ok(metrics.stripBottom <= 1000, `11-language strip stays inside 1920x1000 viewport (${lang}: ${metrics.stripBottom}px)`);
    assert.ok(metrics.compareTop >= 860, `comparison section starts near or below the fold (${lang}: ${metrics.compareTop}px)`);
    await assertHealthy(session);
  }
});
