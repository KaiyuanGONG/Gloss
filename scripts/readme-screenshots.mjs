// The pictures of the README and the user guide, made from made-up sessions
// (scripts/fixtures/readme-meeting.scenes.*.json: a client meeting, a talk
// and a lecture), so they can be redone whenever the interface changes:
//
//   npm run screenshots                      everything
//   npm run screenshots -- --only=shots      the screenshots (docs/images/*.webp)
//   npm run screenshots -- --only=demo       the README illustrations and buttons (SVG)
//   npm run screenshots -- --only=social     the social preview (docs/brand/social-preview.png)
//   npm run screenshots -- --lang=en         one language only
//
// It captures the actual desktop and Web App interfaces with temporary
// fixture data. The browser is Playwright's Chromium
// (`npx playwright install chromium`) or else the installed Edge or Chrome.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import express from "express";
import { chromium } from "playwright";
import { DEMO_SLIDES } from "../src/lib/demo-slides.ts";
import { PRESETS } from "../src/lib/providers.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const images = path.join(root, "docs", "images");
const brand = path.join(root, "docs", "brand");
const folders = [];

const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const only = option("only");
const LANGS = option("lang") ? [option("lang")] : ["en", "zh"];
const THEMES = ["light", "dark"];
const wants = (part) => !only || only === part;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fixture = (lang) => JSON.parse(readFileSync(path.join(root, "scripts", "fixtures", `readme-meeting.scenes.${lang}.json`), "utf8"));
const done = (file) => console.log(`  ${path.relative(root, file)}`);

async function launch() {
  for (const options of [{}, { channel: "chrome" }, { channel: "msedge" }]) {
    try {
      return await chromium.launch({ timeout: 10000, ...options });
    } catch {
      /* try the next browser */
    }
  }
  throw new Error("No browser found. Run: npx playwright install chromium");
}

// ─────────────────────────── The app, on made-up data ───────────────────────────

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * A data folder for one screenshot: the settings of the language, and with a
 * `scenario` of the fixture its meeting, glossary and settings on top.
 */
function temporaryFolder(name) {
  const dir = mkdtempSync(path.join(tmpdir(), `gloss-screenshots-${name}-`));
  folders.push(dir);
  return dir;
}

function dataFolder(lang, scenario) {
  const dir = temporaryFolder(lang);
  const { settings } = fixture(lang);
  const service = PRESETS.find((p) => p.id === "openrouter");
  writeFileSync(
    path.join(dir, "settings.json"),
    JSON.stringify({
      version: 2,
      providers: [{ id: service.id, name: service.name, kind: service.kind, preset: service.id, baseUrl: service.baseUrl, defaults: service.defaults, caps: service.caps }],
      onboarded: true,
      ...settings,
      ...scenario?.settings,
    }),
  );
  if (scenario?.session)
    writeFileSync(
      path.join(dir, "session.json"),
      JSON.stringify({ meetingId: "readme01", minutes: null, brief: null, screenOn: true, crop: null, checkpoints: [], ...scenario.session }),
    );
  if (scenario?.glossary)
    writeFileSync(
      path.join(dir, "glossary.json"),
      JSON.stringify({ entries: scenario.glossary.map((entry, i) => ({ id: `term_${i + 1}`, at: 0, source: "doc", ...entry })) }),
    );
  // A key that is never valid, so the page does not ask for one.
  writeFileSync(path.join(dir, "secrets.json"), JSON.stringify({ providers: { openrouter: `sk-or-v1-${"0".repeat(64)}` } }));
  return dir;
}

async function startServer(dataDir) {
  const port = await freePort();
  const serveFixtures = `
    import express from "express";
    import { createApp } from "./server/app.mjs";
    const app = createApp();
    app.use(express.static("dist"));
    app.listen(Number(process.env.PORT), "127.0.0.1");
  `;
  // Use the real app routes without the startup model catalog request.
  const child = spawn(process.execPath, ["--input-type=module", "--eval", serveFixtures], {
    cwd: root,
    // Saved meetings stay in the temporary folder, never in the real Documents.
    env: { ...process.env, PORT: String(port), GLOSS_DATA_DIR: dataDir, GLOSS_LIBRARY_DIR: path.join(dataDir, "library") },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let diagnostics = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    diagnostics = (diagnostics + chunk).slice(-2000);
  });
  child.on("error", (error) => { diagnostics += error.message; });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  };
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
    try {
      const health = await (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) })).json();
      if (health.app === "gloss-local") return { url, stop };
    } catch {
      /* not up yet */
    }
  }
  await stop();
  throw new Error(`The Gloss server did not start. Run npm run build and try again.\n${diagnostics}`);
}

async function startWebApp() {
  console.log("Building the Web App for the phone capture...");
  const outDir = temporaryFolder("web");
  const vite = path.join(root, "node_modules", "vite", "bin", "vite.js");
  const build = spawn(process.execPath, [vite, "build", "--outDir", outDir, "--logLevel", "error"], {
    cwd: root,
    env: { ...process.env, VITE_WEB_ONLY: "1" },
    stdio: "inherit",
  });
  const [code] = await once(build, "exit");
  if (code !== 0) throw new Error("The Web App build failed.");

  const app = express();
  app.get("/__readme-seed", (_req, res) => res.type("html").send("<!doctype html><title>Gloss fixture</title>"));
  app.use(express.static(outDir));
  const server = createHttpServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

const SLIDE_FONT = "'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', Inter, Arial, sans-serif";
const SLIDE_W = 1280;
const SLIDE_H = 720;

/** A slide of a fixture's own deck (a cover, or a title with lines and an optional bar chart), as SVG. */
function slideSvg(slide, page, deckTitle) {
  const text = (x, y, s, size, fill, weight = 400) =>
    `<text x="${x}" y="${y}" font-family="${SLIDE_FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(s)}</text>`;
  if (slide.cover)
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE_W}" height="${SLIDE_H}" viewBox="0 0 ${SLIDE_W} ${SLIDE_H}">
<rect width="${SLIDE_W}" height="${SLIDE_H}" fill="#16324f"/>
<rect x="72" y="388" width="120" height="6" fill="#f2a900"/>
${text(72, 330, slide.title, slide.title.length > 34 ? 46 : 58, "#ffffff", 700)}
${text(72, 456, slide.subtitle ?? "", 30, "#d5e3f2")}
</svg>`;
  const lines = slide.lines ?? [];
  const chart = slide.chart ?? [];
  const max = Math.max(1, ...chart.map(([, value]) => value));
  const top = 236;
  const step = chart.length ? 74 : 92;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE_W}" height="${SLIDE_H}" viewBox="0 0 ${SLIDE_W} ${SLIDE_H}">
<rect width="${SLIDE_W}" height="${SLIDE_H}" fill="#ffffff"/>
<rect width="${SLIDE_W}" height="10" fill="#16324f"/>
${text(72, 124, slide.title, 50, "#10233a", 700)}
<rect x="72" y="148" width="96" height="5" fill="#f2a900"/>
${lines.map((line, i) => `<circle cx="84" cy="${top + i * step - 10}" r="6" fill="#16324f"/>${text(108, top + i * step, line, chart.length ? 27 : 32, "#1f2d3d")}`).join("")}
${chart
  .map(([label, value], i) => {
    const x = 800 + i * 140;
    const h = Math.round((value / max) * 300);
    const fill = i === chart.length - 1 ? "#16324f" : "#a9bdd3";
    return `<rect x="${x}" y="${560 - h}" width="92" height="${h}" rx="4" fill="${fill}"/>
<text x="${x + 46}" y="${548 - h}" text-anchor="middle" font-family="${SLIDE_FONT}" font-size="24" font-weight="700" fill="#10233a">${value}%</text>
<text x="${x + 46}" y="594" text-anchor="middle" font-family="${SLIDE_FONT}" font-size="19" fill="#5d6b7a">${esc(label)}</text>`;
  })
  .join("")}
${text(72, 684, deckTitle ?? "", 18, "#7a8796")}
<text x="1208" y="684" text-anchor="end" font-family="${SLIDE_FONT}" font-size="18" fill="#7a8796">${page}</text>
</svg>`;
}

/** The screens of a meeting: the demo deck's first slides, or the deck the fixture describes. */
async function writeSlides(browser, dir, scenario) {
  const screens = path.join(dir, "screens");
  mkdirSync(screens, { recursive: true });
  const count = scenario.session.screens.length;
  const slides =
    scenario.slides === "demo" ? DEMO_SLIDES.slice(0, count) : scenario.slides.slice(0, count).map((slide, i) => slideSvg(slide, i + 1, scenario.deckTitle));
  const page = await browser.newPage();
  for (const [i, svg] of slides.entries()) {
    const id = scenario.session.screens[i].id;
    await page.setViewportSize({ width: SLIDE_W, height: SLIDE_H });
    await page.setContent(`<body style="margin:0">${svg}</body>`);
    writeFileSync(path.join(screens, `${id}.jpg`), await page.screenshot({ type: "jpeg", quality: 85 }));
    await page.setViewportSize({ width: 320, height: 180 });
    await page.setContent(`<body style="margin:0"><div style="transform:scale(.25);transform-origin:0 0">${svg}</div></body>`);
    writeFileSync(path.join(screens, `${id}-thumb.jpg`), await page.screenshot({ type: "jpeg", quality: 80 }));
  }
  await page.close();
}

/** What a screenshot waits for or opens once the page has loaded: the fixture names one of these. */
const ACTIONS = {
  /**
   * Presenting: the screen that was read moves the cues on to its slide, and
   * the card points out the key point left unsaid on the slide before.
   */
  async "slide-notice"(page) {
    await page.locator("[data-slide-notice]").waitFor({ timeout: 8000 });
    await page.locator("[data-cue-covered='true']").first().waitFor();
  },
  /** The notes written after the session. */
  async minutes(page) {
    await page.getByRole("button", { name: /^(Minutes|会后整理)$/ }).first().click();
    await page.locator("[data-minutes-scene='lecture']").waitFor();
  },
  async answers(page) {
    await page.locator("header[data-bar='stacked'] [data-photo='camera']").waitFor();
    await page.locator("[data-tour='transcript'] [data-utterance]").first().waitFor();
    await page.locator("[data-answer-sheet='folded']").getByRole("button", { name: /^(Answers|回答)\s*·/ }).tap();
    const sheet = page.locator("[data-answer-sheet='open']");
    await sheet.evaluate((el) => { el.style.height = "49%"; });
    const reply = sheet.locator("[data-answer]").first()
      .getByText(/^(You could say|可以这样说)/);
    await reply.evaluate(async (label) => {
      await document.fonts.ready;
      const box = label.parentElement.parentElement;
      const list = box.closest("div.overflow-y-auto");
      const top = list.getBoundingClientRect().top;
      list.scrollTop += box.getBoundingClientRect().top - top;
      const bounds = box.getBoundingClientRect();
      const bottom = list.getBoundingClientRect().bottom;
      if (bounds.bottom > bottom + 1) {
        throw new Error(`The phone answer viewport (${list.clientHeight}px) cannot fit the complete suggested reply (${bounds.height}px).`);
      }
      const footer = box.closest("article").querySelector("footer");
      if (footer && footer.getBoundingClientRect().bottom > bottom - 4) footer.style.visibility = "hidden";
    });
  },
  async replay(page) {
    await page.locator("header").getByRole("radio", { name: /^(Library|会议库)$/ }).click();
    await page.locator('[data-library-row="readme_lecture"] [data-action="open-meeting"]').click();
    const replay = page.locator('[data-replay="readme_lecture"]');
    const line = replay.locator("[data-replay-line]").last();
    await line.click();
    await line.and(replay.locator("[aria-current='true']")).waitFor();
    await replay.locator("[data-replay-strip][data-screen='2'][data-picture='true'] img").waitFor();
    await replay.getByRole("tab", { name: /^(Minutes|会后整理)$/ }).click();
    await replay.locator("[data-minutes-scene='lecture']").waitFor();
  },
};

async function seedWebApp(page, url, dir, scenario) {
  const file = (name) => readFileSync(path.join(dir, name));
  const photos = scenario.session.screens.flatMap(({ id }) =>
    [id, `${id}-thumb`].map((name) => [`live/${name}`, file(`screens/${name}.jpg`).toString("base64")]),
  );
  const session = JSON.parse(file("session.json"));
  session.source = "mic";
  session.screens = session.screens.map((card) => ({ ...card, source: "paste" }));
  // Pair the phone excerpt with the fixture's reply to the same SLA question.
  session.answers = session.answers.filter(({ utteranceId }) => utteranceId === "utt_4");
  const entries = [
    ["settings", "config", JSON.parse(file("settings.json"))],
    ["secrets", "provider:openrouter", JSON.parse(file("secrets.json")).providers.openrouter],
    ["session", "active", session],
  ];
  if (scenario.glossary) entries.push(["glossary", "state", { ...JSON.parse(file("glossary.json")), version: 1 }]);
  await page.goto(`${url}/__readme-seed`);
  await page.evaluate(async ({ entries, photos }) => {
    const stores = ["settings", "secrets", "glossary", "session", "documents", "meetings", "screens"];
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("gloss-web-v1", 1);
      request.onupgradeneeded = () => stores.forEach((name) => request.result.createObjectStore(name));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(stores, "readwrite");
        for (const [store, key, value] of entries) tx.objectStore(store).put(value, key);
        for (const [key, b64] of photos) {
          const bytes = Uint8Array.from(atob(b64), (char) => char.charCodeAt(0));
          tx.objectStore("screens").put(new Blob([bytes], { type: "image/jpeg" }), key);
        }
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, { entries, photos });
}

async function frameTranscript(page) {
  await page.locator("[data-tour='transcript'] ol").evaluate(async (timeline) => {
    // Start the excerpt at the complete, annotated SLA question in both fixtures.
    const opening = timeline.querySelector("[data-utterance='utt_4']");
    if (!opening?.querySelector("time") || !opening.querySelector("rt")) {
      throw new Error("The meeting excerpt needs an annotated line with a speaker header.");
    }
    const rows = [...timeline.children];
    const start = rows.indexOf(opening);
    const list = timeline.parentElement;
    const scroller = list.parentElement;
    scroller.style.overflowAnchor = "none";
    list.style.paddingBottom = "8px";
    for (const row of rows.slice(0, start)) row.style.display = "none";
    // Wait for the app's resize observer, which follows the latest row by default.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    scroller.scrollTop = 0;
    const viewport = scroller.getBoundingClientRect();
    const fits = (row) => {
      const bounds = [row, ...row.querySelectorAll("time, rt, .caption-solo, .caption-source, .caption-target")]
        .map((node) => node.getBoundingClientRect());
      return bounds.every((box) => box.top >= viewport.top && box.bottom <= viewport.bottom - 8);
    };
    let end = start - 1;
    for (let i = start; i < rows.length && fits(rows[i]); i++) {
      end = i;
    }
    if (end < start) {
      const bounds = opening.getBoundingClientRect();
      throw new Error(`The caption viewport (${viewport.top}–${viewport.bottom}px) cannot fit the opening line (${bounds.top}–${bounds.bottom}px) and its glosses.`);
    }
    for (const row of rows.slice(end + 1)) row.style.display = "none";
    // The visible excerpt now fits without scrolling, even if auto-follow fires again.
    scroller.scrollTop = 0;
    if (scroller.scrollHeight > scroller.clientHeight || !fits(opening) || !fits(rows[end])) {
      throw new Error("The meeting caption excerpt does not fit the capture.");
    }
  });
}

async function prepareCloseup(region, name) {
  return region.evaluate((content, name) => {
    if (name === "scenes") content.parentElement.style.maxWidth = "900px";
    if (name === "lecture-notes") {
      Object.assign(content.style, { width: "880px", maxWidth: "none" });
      const notes = content.querySelector("[data-minutes-scene='lecture']");
      const sections = notes.querySelectorAll(":scope > section");
      const body = notes.parentElement;
      const bounds = body.getBoundingClientRect();
      if (sections.length < 4 || body.scrollHeight > body.clientHeight + 1 ||
          [...sections].some((section) => section.getBoundingClientRect().bottom > bounds.bottom)) {
        throw new Error("The lecture capture must show all four notes sections.");
      }
    }
    // The stage supplies the one rounded edge. Square the captured card so pixels
    // outside the actual panel cannot bring the dialog scrim into its corners.
    Object.assign(content.style, { borderRadius: "0", boxShadow: "none" });
    for (let node = content; node; node = node.parentElement) {
      const background = getComputedStyle(node).backgroundColor;
      if (background !== "transparent" && background !== "rgba(0, 0, 0, 0)") return background;
    }
    return null;
  }, name);
}

async function shoot(browser, url, { name, theme, lang, width, height, scenario, focus, mobileDir, rightWidth, uiScale }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
    locale: lang === "zh" ? "zh-CN" : "en-US",
    isMobile: !!mobileDir,
    hasTouch: !!mobileDir,
  });
  try {
    await context.route(/^https?:\/\//, (route) =>
      new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
    );
    await context.addInitScript(([theme, uiLang, appUrl, rightWidth, uiScale]) => {
      if (location.origin !== appUrl) return;
      localStorage.setItem("gloss-appearance", JSON.stringify({ theme, uiLang, rightWidth, uiScale }));
      localStorage.setItem("gloss-share-audio-tip-hidden", "1");
    }, [theme, lang, url, rightWidth, uiScale]);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    if (mobileDir) await seedWebApp(page, url, mobileDir, scenario);
    await page.goto(url, { waitUntil: "networkidle" });
    if (name === "meeting") {
      await page.locator("[data-screens-column] img").first().waitFor();
      await page.locator("[data-tour='transcript'] [data-utterance]").first().waitFor();
      await page.locator("[data-tour='answers'] [data-answer]").first().waitFor();
    }
    if (mobileDir) await ACTIONS.answers(page);
    else if (name === "lecture-replay") await ACTIONS.replay(page);
    else for (const action of [scenario?.wait, scenario?.click]) if (action) await ACTIONS[action](page);
    const region = focus?.(page);
    await page.evaluate(async () => {
      document.activeElement?.blur();
      await document.fonts.ready;
      // Wait for images already requested. Lazy images below the visible transcript
      // can remain pending indefinitely.
      await Promise.all([...document.images].filter((image) => image.complete && image.naturalWidth).map((image) => image.decode()));
    });
    if (name === "meeting" || mobileDir) await frameTranscript(page);
    const options = { animations: "disabled" };
    if (!region) return { png: await page.screenshot(options), width, height };
    const surface = await prepareCloseup(region, name);
    await region.scrollIntoViewIfNeeded();
    const box = await region.boundingBox();
    // Clip on whole CSS pixels inside the panel. Centered dialogs can land on
    // fractional pixels, where a surrounding pixel may show the dimmed app.
    // The scene buttons draw thin outlines outside their section's bounds.
    const bleed = name === "scenes" ? 4 : 0;
    const x = Math.ceil(box.x) - bleed;
    const y = Math.ceil(box.y) - bleed;
    const right = Math.floor(box.x + box.width) + bleed;
    const bottom = Math.floor(box.y + box.height) + bleed;
    if (x < 0 || y < 0 || right > width || bottom > height) {
      throw new Error(`The ${name} capture viewport clips its panel.`);
    }
    const clip = {
      x, y,
      width: right - x,
      height: bottom - y,
    };
    return { png: await page.screenshot({ ...options, clip }), width: clip.width, height: clip.height, surface };
  } finally {
    await context.close();
  }
}

const CAPTURE_FRAMES = {
  dark: { backdrop: "#0a0b0f", frame: "#141519", line: "#383c49", shadow: "#000a", text: "#d9e3f5", glow: "#134f968c", glow2: "#5139595c", dot: "#3d475a" },
  light: { backdrop: "#f5f5f7", frame: "#ffffff", line: "#d6dbe5", shadow: "#35496838", text: "#353f52", glow: "#c5dbff", glow2: "#f7e3db", dot: "#bbc8dc" },
};

function frameImage(capture, { width = capture.width, title, phone = false, closeup = false }) {
  const height = Math.round(width * capture.height / capture.width);
  const screen = `<img width="${width}" height="${height}" alt="" src="data:image/png;base64,${capture.png.toString("base64")}">`;
  if (phone) return `<div class="phone"><div class="phone-ring"></div>${screen}</div>`;
  const content = closeup ? `<div class="window-inset" style="background:${capture.surface ?? "inherit"}">${screen}</div>` : screen;
  return `<div class="window" style="width:${width + (closeup ? 52 : 0)}px">
    <div class="window-bar"><span aria-hidden="true"><i></i><i></i><i></i></span>${esc(title)}</div>${content}
  </div>`;
}

async function encodeCapture(page, png, { type, size }) {
  const data = await page.evaluate(async ({ source, type, size }) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = size ?? [image.naturalWidth, image.naturalHeight];
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL(type, 0.96);
  }, { source: `data:image/png;base64,${png.toString("base64")}`, type, size });
  if (!data.startsWith(`data:${type};base64,`)) throw new Error(`Chromium failed to encode ${type}.`);
  return Buffer.from(data.split(",")[1], "base64");
}

/** Render the stage at 2x. Keep the meeting and every close-up at the captured size. */
async function saveStage(browser, capture, file, { theme, lang, phone, title, focus }) {
  const palette = CAPTURE_FRAMES[theme];
  const width = 1200;
  const height = phone ? 770 : capture.height + (focus ? 153 : 101);
  const inner = phone ? `
    <div class="desktop-group">${frameImage(capture, { width: 776, title: "Gloss" })}<div class="caption">${lang === "zh" ? "桌面端 · 三栏视图" : "Desktop · Three-column workspace"}</div></div>
    <div class="phone-group">${frameImage(phone, { width: 288, phone: true })}<div class="caption">${lang === "zh" ? "手机端 · 在线网页版（PWA）" : "Phone · Web App (PWA)"}</div></div>
  ` : frameImage(capture, { title, closeup: !!focus });
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  try {
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      *{box-sizing:border-box}
      body{margin:0;color:${palette.text};font:600 14px/1.3 "Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif}
      .stage{height:${height}px;display:flex;align-items:center;justify-content:center;gap:32px;border-radius:26px;
        background:radial-gradient(ellipse at 82% 18%,${palette.glow} 0%,transparent 55%),
                   radial-gradient(ellipse at 19% 104%,${palette.glow2} 0%,transparent 61%),${palette.backdrop};
        box-shadow:inset 0 0 0 1px ${palette.line}}
      img{display:block}
      .window,.phone{overflow:hidden;background:${palette.frame};outline:1px solid ${palette.line};
        box-shadow:0 12px 30px ${palette.shadow},0 3px 8px ${palette.shadow}}
      .window{border-radius:15px}
      .window-inset{padding:26px}
      .window-bar{height:34px;display:grid;place-items:center;position:relative;border-bottom:1px solid ${palette.line}}
      .window-bar span{position:absolute;left:13px;display:flex;gap:6px}
      .window-bar i{width:7px;height:7px;border-radius:50%;background:${palette.dot}}
      .window-bar i:first-child{background:#ff675f}
      .window-bar i:nth-child(2){background:#ffba47}
      .window-bar i:nth-child(3){background:#37c760}
      .phone{border-radius:25px;padding:8px;position:relative}
      .phone img{border-radius:17px}
      .phone-ring{height:4px;width:28px;border-radius:2px;background:${palette.dot};margin:0 auto 6px}
      .desktop-group,.phone-group{display:grid;justify-items:center;gap:16px}
      .caption{color:${palette.text};font-size:16px}
    </style><main class="stage">${inner}</main>`);
    // The WebP keeps the full 2x screenshot dimensions.
    const png = await page.screenshot({ omitBackground: true });
    writeFileSync(file, await encodeCapture(page, png, { type: "image/webp" }));
    done(file);
  } finally {
    await page.close();
  }
}

const SHOTS = [
  { name: "meeting", scenario: "meeting", width: 1120, height: 704 },
  { name: "scenes", width: 850, height: 850, focus: (page) => page.locator("section").filter({ has: page.getByRole("radiogroup", { name: /What kind of session|这场是什么场景/ }) }).last() },
  { name: "presentation", scenario: "presentation", width: 1820, height: 800, rightWidth: 690, uiScale: 1.25, focus: (page) => page.locator("[data-slide-cues]") },
  { name: "lecture-notes", scenario: "lecture", width: 1100, height: 1240, focus: (page) => page.getByRole("dialog") },
  { name: "lecture-replay", scenario: "lecture", width: 1120, height: 704 },
];

async function saveReplayFixture(url, scenario, lang) {
  const response = await fetch(`${url}/api/meetings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Gloss-Lang": lang },
    body: JSON.stringify({
      id: "readme_lecture",
      session: { ...scenario.session, scene: "lecture", minutesTemplate: "lecture", checkpoints: scenario.session.checkpoints ?? [] },
      saveScreens: true,
    }),
  });
  if (!response.ok) throw new Error(`Could not save the lecture fixture: ${response.status} ${await response.text()}`);
}

async function screenshots(browser) {
  const web = await startWebApp();
  let social;
  try {
    for (const lang of LANGS) {
      const { scenarios } = fixture(lang);
      for (const shot of SHOTS) {
        const scenario = scenarios[shot.scenario];
        for (const theme of THEMES) {
          console.log(`Capturing ${shot.name} (${lang}, ${theme})...`);
          // Viewing a presentation can advance its slides. Give each capture a fresh copy.
          const dir = dataFolder(lang, scenario);
          if (scenario) await writeSlides(browser, dir, scenario);
          const server = await startServer(dir);
          const options = { ...shot, theme, lang, scenario, title: "Gloss" };
          try {
            if (shot.name === "lecture-replay") await saveReplayFixture(server.url, scenario, lang);
            const capture = await shoot(browser, server.url, options);
            await saveStage(browser, capture, path.join(images, `${shot.name}-${theme}-${lang}.webp`), options);
            if (shot.name === "meeting") {
              const phone = await shoot(browser, web.url, { ...options, name: "phone", width: 390, height: 896, mobileDir: dir });
              await saveStage(browser, capture, path.join(images, `devices-${theme}-${lang}.webp`), { ...options, phone });
              if (theme === "dark" && lang === "en") social = capture.png;
            }
          } catch (error) {
            throw new Error(`Capture failed for ${shot.name}-${theme}-${lang}: ${error.message}`, { cause: error });
          } finally {
            await server.stop();
          }
        }
      }
    }
    return social;
  } finally {
    await web.stop();
  }
}

// ─────────────────────────── The social preview ───────────────────────────

async function socialPreview(browser, meetingPng) {
  const mark = readFileSync(path.join(brand, "gloss-mark-dark.svg"), "utf8");
  const size = [1280, 640];
  const [width, height] = size;
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  try {
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;background:radial-gradient(ellipse at 87% 14%,#15365b,transparent 58%),radial-gradient(ellipse at 8% 115%,#332837,transparent 65%),#0a0b0f;
        color:#f4f5f8;font-family:"Segoe UI",system-ui,sans-serif}
      main{height:640px;box-sizing:border-box;display:grid;grid-template-columns:440px auto;align-items:center;gap:38px;padding:62px}
      h1{font-size:92px;line-height:1.05;letter-spacing:-.06em;margin:16px 0}
      p{font-size:30px;line-height:1.3;color:#d9e3f5;margin:0}
      img{display:block;width:676px;border-radius:17px;outline:1px solid #ffffff36;box-shadow:0 24px 70px #000b}
    </style>
    <main>
      <div>${mark.replace('width="200" height="120"', 'width="122" height="73"')}
        <h1>Gloss</h1><p>A local-first bilingual copilot<br>for meetings, lectures, talks<br>and interviews.</p>
      </div>
      <img alt="" src="data:image/png;base64,${meetingPng.toString("base64")}">
    </main>`);
    const file = path.join(brand, "social-preview.png");
    const png = await page.screenshot();
    writeFileSync(file, await encodeCapture(page, png, { type: "image/png", size }));
    done(file);
  } finally {
    await page.close();
  }
}

function writeReadmeVectors(outputDir, brandDir, langs) {
  const fonts = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';
  const metrics = createCanvas(1, 1).getContext("2d");
  function measureLabel(label, size, weight) {
    metrics.font = `${weight} ${size}px ${fonts}`;
    return Math.ceil(metrics.measureText(label).width);
  }

  const palettes = {
    dark: {
      bg: "#0a0b0f", wash: "#1c2030", surface: "#141519", top: "#1c1e25", inner: "#1d2027",
      edge: "#333745", text: "#f4f5f8", muted: "#a9afbf", dim: "#777f93", shadow: "#000000",
      blue: "#0a84ff", blueText: "#80c1ff", blueSoft: "#192d47",
      orange: "#ff9f0a", orangeText: "#ffc26b", orangeSoft: "#392b1b",
      green: "#32d74b", greenText: "#7be58c", greenSoft: "#183326",
      red: "#ff635f", onBlue: "#061a30",
    },
    light: {
      bg: "#f5f5f7", wash: "#e5ecfb", surface: "#ffffff", top: "#f7f8fb", inner: "#f5f7fa",
      edge: "#d9dfea", text: "#1d2533", muted: "#465468", dim: "#56657c", shadow: "#29426d",
      blue: "#0a84ff", blueText: "#005eb8", blueSoft: "#e9f3ff",
      orange: "#ff9f0a", orangeText: "#964200", orangeSoft: "#fff1df",
      green: "#32d74b", greenText: "#17642c", greenSoft: "#e7f6eb",
      red: "#c73635", onBlue: "#ffffff",
    },
  };
  const words = {
    en: {
      demoTitle: "Gloss during a live presentation",
      demoDesc: "Live Gloss annotates bottleneck in a French sentence, corrects cuber netties to Kubernetes, checks the presenter’s talking points and suggests a reply using their materials.",
      recording: "Recording", call: "Gloss · Engineering sync", presentation: "Presentation",
      captions: "Live captions", gloss: "Live Gloss", speaker: "Maya", when: "14:02",
      phraseBefore: "Le vrai ", word: "goulot d’étranglement", phraseAfter: " reste",
      phraseSecond: "le déploiement en production.",
      annotation: "bottleneck", soundFix: "Term correction", mistaken: "cuber netties", corrected: "Kubernetes",
      cue: "Talking points", cueFirst: "Explain the rollout", cueSecond: "Share rollback timing",
      cueThird: "Agree on the next step", profile: "From your materials", suggested: "Suggested reply",
      reply: ["We can roll back in under", "five minutes. I’ve tested it."], listening: "Headphone interpretation",
      shareTitle: "What your audience and you see during a full-screen Windows presentation",
      shareDesc: "The audience sees only the slides. Your Windows Desktop App floating window shows talking points, a suggested reply and live captions and stays out of screen share.",
      audience: "Audience view", presenter: "Your display", slidesOnly: "Others see only your slides",
      shareBadge: "Stays out of your screen share", windowsOnly: "Windows Desktop App only",
      slideTitle: ["Rollout", "plan"], slideCaption: "Staged deployment",
      floating: "Floating window", floatPoint: "Outline the rollout", question: "Can we roll back?",
      shareReply: "Yes, in five minutes.", shareCaption: "Maya · Let’s start with the plan.",
      flowTitle: "Three routes for meeting data",
      flowDesc: "Meeting inputs are prepared on-device and routed to offline models, your own model provider, or the seven-day trial gateway.",
      meeting: "Your meeting", sources: ["Audio", "Shared screen", "Your materials"],
      onDevice: "On-device processing",
      process: ["Segments · Speaker labels", "Sound-alike term fixes", "On-device OCR · Local library"],
      routeNames: ["Offline privacy mode", "Direct with your API Key", "7-day free trial gateway"],
      routeLines: [
        ["Browser Whisper · Ollama / LM Studio", "No data sent to the internet"],
        ["Device → selected model provider", "Bypasses Gloss servers"],
        ["Forwards requests and counts usage", "Retains no audio, text or screenshots"],
      ],
      flowNote: "Fully offline on the Windows Desktop App and Open-Source Local Build.",
      ctas: ["Open Web App", "Get 7 days free", "Website & demo", "简体中文"],
    },
    zh: {
      demoTitle: "Gloss 实时汇报演示",
      demoDesc: "Live Gloss 实时标注法语难词，将红蒙纠正为鸿蒙，在讲到要点时自动打勾，并根据个人资料给出回复建议。",
      recording: "录音中", call: "Gloss · 技术同步会", presentation: "汇报演讲",
      captions: "实时字幕", gloss: "Live Gloss", speaker: "Maya", when: "14:02",
      phraseBefore: "Le vrai ", word: "goulot d’étranglement", phraseAfter: " reste",
      phraseSecond: "le déploiement en production.",
      annotation: "瓶颈", soundFix: "音近术语纠错", mistaken: "红蒙", corrected: "鸿蒙",
      cue: "讲稿要点", cueFirst: "说明分批发布计划", cueSecond: "讲清回滚所需时间",
      cueThird: "确认下一步", profile: "根据个人资料", suggested: "回复建议",
      reply: ["可以，五分钟内能回滚。", "我已经实测过了。"], listening: "耳机同传",
      shareTitle: "全屏放映时观众端和 Windows 桌面端的画面对比",
      shareDesc: "观众的共享画面只显示幻灯片。你的显示器上还有 Windows 桌面版悬浮窗，包含提词要点、回复建议和实时字幕。",
      audience: "观众的共享画面", presenter: "你自己的显示器", slidesOnly: "共享画面只显示幻灯片",
      shareBadge: "不进入共享画面", windowsOnly: "仅 Windows 桌面版",
      slideTitle: ["分批", "发布计划"], slideCaption: "技术同步会",
      floating: "置顶悬浮窗", floatPoint: "说明分批发布计划", question: "如果有问题能回滚吗？",
      shareReply: "可以，五分钟内能回滚。", shareCaption: "Maya · 先看一下发布计划。",
      flowTitle: "会议数据的三条去向",
      flowDesc: "会议数据先在本机预处理，再使用完全离线的本机模型、自有 API Key 直连的模型服务或 7 天免费体验网关。",
      meeting: "你的会议", sources: ["语音", "共享画面", "手头资料"],
      onDevice: "本机预处理",
      process: ["断句 · 说话人区分", "音近词纠错 · 本机 OCR", "本地会议库"],
      routeNames: ["完全离线隐私模式", "自有 API Key 直连", "7 天免费体验网关"],
      routeLines: [
        ["浏览器 Whisper · 零数据出网", "本机 Ollama / LM Studio"],
        ["从你的设备直接发往所选模型服务", "不经 Gloss 服务器"],
        ["仅转发模型请求与计数", "音频、文字、截图零留存"],
      ],
      flowNote: "完全离线适用于 Windows 桌面版和开源本机版。",
      ctas: ["打开在线网页版", "领 7 天免费体验", "产品官网与演示", "English"],
    },
  };

  function escapeXml(value) {
    return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
  }

  function text(x, y, value, { size = 20, weight = 500, fill = "currentColor", anchor = "start" } = {}) {
    return `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeXml(value)}</text>`;
  }

  function rect(x, y, width, height, radius, fill, stroke = "none", attributes = "") {
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${fill}" stroke="${stroke}" ${attributes}/>`;
  }

  function check(x, y, color, size = 1) {
    return `<path d="M1 7l4 4 8-9" transform="translate(${x} ${y}) scale(${size})" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }

  function svg({ width, height, lang, title, description = "", css = "", body }) {
    const scale = width === 960 ? 1.25 : 1;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width * scale} ${height * scale}" xml:lang="${lang === "en" ? "en" : "zh-CN"}" role="img" aria-labelledby="title${description ? " desc" : ""}">
<title id="title">${escapeXml(title)}</title>
${description ? `<desc id="desc">${escapeXml(description)}</desc>` : ""}
<style>
text { font-family: ${fonts}; }
${css.trim()}
</style>
<g transform="scale(${scale})">${body}</g>
</svg>
`;
  }

  function stage(c, height) {
    return `<defs>
<linearGradient id="stage" x2="0.9" y2="1">
  <stop stop-color="${c.wash}"/><stop offset=".48" stop-color="${c.bg}"/><stop offset="1" stop-color="${c.wash}"/>
</linearGradient>
<radialGradient id="bloom">
  <stop stop-color="${c.blue}" stop-opacity=".16"/><stop offset="1" stop-color="${c.blue}" stop-opacity="0"/>
</radialGradient>
<pattern id="grid" width="22" height="22" patternUnits="userSpaceOnUse">
  <circle cx="2" cy="2" r="1" fill="${c.dim}" opacity=".18"/>
</pattern>
<filter id="shadow" x="-.18" y="-.34" width="1.36" height="1.68" color-interpolation-filters="sRGB">
  <feDropShadow dx="0" dy="12" stdDeviation="13" flood-color="${c.shadow}" flood-opacity=".28"/>
</filter>
</defs>
${rect(1, 1, 958, height - 2, 28, "url(#stage)", c.edge)}
${rect(2, 2, 956, height - 4, 27, "url(#grid)")}
<ellipse cx="451" cy="${height * .5}" rx="445" ry="${height * .46}" fill="url(#bloom)"/>`;
  }

  function windowControls(x, y) {
    return ["#ff635f", "#ffba42", "#34c957"]
      .map((color, index) => `<circle cx="${x + 15 * index}" cy="${y}" r="4.3" fill="${color}"/>`)
      .join("");
  }

  function demoSvg(lang, c, w, mark) {
    const css = `
      .recording-ring { transform-box: fill-box; transform-origin: center; animation: pulse 2.4s ease-out infinite; }
      .wave { transform-box: fill-box; transform-origin: center; animation: wave .92s ease-in-out infinite alternate; animation-delay: var(--lag); }
      .caption-in { animation: caption-in 13.8s both infinite; }
      .gloss-in { animation: gloss-in 13.8s both infinite; }
      .term-in { animation: term-in 13.8s both infinite; }
      .fix-in { animation: fix-in 13.8s both infinite; }
      .check-one { animation: check-one 13.8s both infinite; }
      .check-two { animation: check-two 13.8s both infinite; }
      .reply-in { animation: reply-in 13.8s both infinite; }
      @keyframes pulse { from { opacity: .7; transform: scale(.85); } to { opacity: 0; transform: scale(2.2); } }
      @keyframes wave { 0%, 15% { transform: scaleY(.45); } 75%, 100% { transform: scaleY(1); } }
      @keyframes caption-in { 0% { opacity: 0; transform: translateY(5px); } 8%, 100% { opacity: 1; transform: translateY(0); } }
      @keyframes gloss-in { 0%, 11% { opacity: 0; transform: translateY(6px); } 17%, 100% { opacity: 1; transform: translateY(0); } }
      @keyframes term-in { 0%, 30% { opacity: 0; } 34%, 100% { opacity: 1; } }
      @keyframes fix-in { 0%, 42% { opacity: 0; transform: translateY(5px); } 48%, 100% { opacity: 1; transform: translateY(0); } }
      @keyframes check-one { 0%, 57% { opacity: 0; } 61%, 100% { opacity: 1; } }
      @keyframes check-two { 0%, 65% { opacity: 0; } 69%, 100% { opacity: 1; } }
      @keyframes reply-in { 0%, 72% { opacity: 0; transform: translateY(8px); } 79%, 100% { opacity: 1; transform: translateY(0); } }
      @media (prefers-reduced-motion: reduce) { * { animation: none !important; } .recording-ring { opacity: .25; } }
    `;
    const waveHeights = [7, 11, 17, 22, 14, 26, 19, 12, 21, 15, 8, 11, 18, 12, 6];
    const waveStart = 22;
    const waveStep = 7;
    const barWidth = 3.5;
    const listeningLabelX = waveStart + (waveHeights.length - 1) * waveStep + barWidth + 16;
    const listeningWidth = listeningLabelX + measureLabel(w.listening, 15, 600);
    const listeningX = (960 - listeningWidth) / 2;
    const ruleInset = 219;
    const ruleGap = 24;
    const ruleLeftEnd = listeningX - ruleGap;
    const ruleRightStart = listeningX + listeningWidth + ruleGap;
    const wave = waveHeights.map((height, index) =>
      `<rect class="wave" style="--lag:${-(index % 7) * .13}s" x="${waveStart + index * waveStep}" y="${494 - height / 2}" width="${barWidth}" height="${height}" rx="${barWidth / 2}" fill="${c.blue}"/>`,
    ).join("");
    const checkRows = [w.cueFirst, w.cueSecond, w.cueThird].map((label, index) => {
      const y = 216 + index * 33;
      const renderCheck = index < 2
        ? `<g class="${index === 0 ? "check-one" : "check-two"}">${rect(616, y - 15, 18, 18, 5, c.greenSoft)}${check(619, y - 12, c.greenText, .86)}</g>`
        : "";
      return `${rect(616, y - 15, 18, 18, 5, c.surface, c.edge)}${renderCheck}
${text(645, y, label, { size: 18, fill: index === 2 ? c.muted : c.text })}`;
    }).join("\n");
    const wordX = 162;
    const termRight = lang === "en" ? 236 : 155;
    const termWave = Array.from({ length: lang === "en" ? 11 : 4 }, () => "q3 -3 6 0t6 0").join("");
    const body = `${stage(c, 548)}
${rect(36, 36, 888, 476, 20, c.surface, c.edge, 'filter="url(#shadow)"')}
${rect(37, 37, 886, 59, 19, c.top)}
<path d="M37 96h886" stroke="${c.edge}"/>
${windowControls(57, 65)}
<g transform="translate(113 54) scale(.19)">${mark}</g>
${text(161, 72, w.call, { size: 20, weight: 650, fill: c.text })}
<circle cx="799" cy="65" r="6" fill="${c.red}" class="recording-ring"/>
<circle cx="799" cy="65" r="4.5" fill="${c.red}"/>
${text(811, 71, w.recording, { size: 16, weight: 650, fill: c.muted })}
${rect(57, 116, 519, 346, 14, c.inner, c.edge)}
${rect(594, 116, 309, 59, 13, c.inner, c.edge)}
${rect(612, 133, 27, 24, 6, c.blueSoft)}
<path d="M619 140h13v9h-13zM625.5 149v4m-3 0h6" fill="none" stroke="${c.blueText}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
${text(650, 151, w.presentation, { size: 19, weight: 650, fill: c.text })}
${text(81, 153, w.captions, { size: 24, weight: 740, fill: c.text })}
${rect(423, 133, 127, 28, 14, c.blueSoft)}
${text(487, 153, w.gloss, { size: 16, weight: 700, fill: c.blueText, anchor: "middle" })}
<path d="M81 174h470" stroke="${c.edge}"/>
${text(81, 204, w.speaker, { size: 18, weight: 700, fill: c.text })}
${text(137, 204, w.when, { size: 15, fill: c.dim })}
<g class="caption-in">
<text x="81" y="267" font-size="25" fill="${c.text}" xml:space="preserve">${escapeXml(w.phraseBefore)}<tspan font-weight="700">${escapeXml(w.word)}</tspan>${escapeXml(w.phraseAfter)}</text>
${text(81, 303, w.phraseSecond, { size: 25, fill: c.text })}
</g>
<g class="gloss-in">
<path d="M${wordX + 41} 240l7 8 7-8" fill="${c.blueSoft}" stroke="${c.blueText}" stroke-width=".7"/>
${rect(wordX, 212, lang === "en" ? 135 : 96, 29, 8, c.blueSoft, c.blueText, 'stroke-opacity=".44"')}
${text(wordX + 13, 232, w.annotation, { size: 17, weight: 660, fill: c.blueText })}
</g>
<path d="M81 329h470" stroke="${c.edge}"/>
<g class="term-in">
${text(81, 363, w.soundFix, { size: 17, weight: 700, fill: c.dim })}
${text(81, 409, w.mistaken, { size: 23, weight: 650, fill: c.orangeText })}
<path d="M81 416${termWave}" fill="none" stroke="${c.orange}" stroke-width="1.8" stroke-linecap="round"/>
</g>
<g class="fix-in">
<path d="M${termRight} 401h18m-6-5 5 5-5 5" fill="none" stroke="${c.dim}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
${rect(termRight + 29, 382, lang === "en" ? 171 : 90, 39, 13, c.greenSoft)}
${check(termRight + 40, 395, c.greenText)}
${text(termRight + 62, 409, w.corrected, { size: 23, weight: 700, fill: c.greenText })}
</g>
${text(616, 196, w.cue, { size: 20, weight: 720, fill: c.text })}
<g transform="translate(0 11)">${checkRows}</g>
<g class="reply-in">
${rect(594, 317, 309, 145, 14, c.blueSoft, c.blueText, 'stroke-opacity=".48"')}
<circle cx="618" cy="342" r="4" fill="${c.blue}"/>
${text(630, 347, w.profile, { size: 15, weight: 650, fill: c.blueText })}
${text(614, 382, w.suggested, { size: 22, weight: 730, fill: c.text })}
${text(614, 412, w.reply[0], { size: 18, fill: c.text })}
${text(614, 438, w.reply[1], { size: 18, fill: c.text })}
</g>
<path d="M${ruleInset} 493H${ruleLeftEnd}M${ruleRightStart} 493H${960 - ruleInset}" stroke="${c.edge}"/>
<g transform="translate(${listeningX} 0)">
<path d="M0 493v-3a6 6 0 0 1 12 0v3M0 492h2v6H0zm10 0h2v6h-2z" fill="none" stroke="${c.blueText}" stroke-width="1.75" stroke-linejoin="round"/>
${wave}
${text(listeningLabelX, 499, w.listening, { size: 15, weight: 600, fill: c.muted })}
</g>`;
    return svg({ width: 960, height: 548, lang, title: w.demoTitle, description: w.demoDesc, css, body });
  }

  function screenShareSvg(lang, c, w) {
    const css = `
      .overlay { animation: overlay 9.5s cubic-bezier(.22, 1, .36, 1) infinite; }
      .caption-light { animation: light 2.8s ease-in-out infinite alternate; }
      @keyframes overlay {
        0%, 11% { opacity: .82; transform: translateY(3px); }
        21%, 89% { opacity: 1; transform: translateY(0); }
        99%, 100% { opacity: .82; transform: translateY(3px); }
      }
      @keyframes light { from { opacity: .48; } to { opacity: 1; } }
      @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
    `;
    function slide(x) {
      const bars = [26, 40, 65, 92].map((height, index) => {
        const fills = ["#738aab", "#456da7", "#2e8de7", "#329dfa"];
        return rect(x + 230 + index * 36, 294 - height, 24, height, 5, fills[index]);
      }).join("");
      return `${rect(x, 109, 438, 246, 15, c.surface, c.edge, 'filter="url(#shadow)"')}
${rect(x + 9, 118, 420, 228, 9, "url(#slide)")}
<path d="M${x + 42} 303h349M${x + 215} 218h171m-171 39h171m-171 37h171" fill="none" stroke="#7994bf" stroke-opacity=".29"/>
${text(x + 43, 167, w.slideCaption, { size: 15, weight: 620, fill: "#b6c8df" })}
${text(x + 35, 229, w.slideTitle[0], { size: 36, weight: 735, fill: "#ffffff" })}
${text(x + 35, 274, w.slideTitle[1], { size: 36, weight: 735, fill: "#ffffff" })}
${bars}
<path d="M${x + 245} 278l36-14 36-25 36-27" fill="none" stroke="#d3eaff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="${x + 353}" cy="212" r="4" fill="#d3eaff"/>
<path d="M${x + 183} 355h72l8 25h-88z" fill="${c.top}" stroke="${c.edge}"/>
<path d="M${x + 157} 381h124" stroke="${c.edge}" stroke-width="2" stroke-linecap="round"/>`;
    }
    const body = `${stage(c, 481)}
<defs>
<linearGradient id="slide" x2="1" y2="1"><stop stop-color="#121c31"/><stop offset="1" stop-color="#122942"/></linearGradient>
</defs>
${text(248, 72, w.audience, { size: 25, weight: 730, fill: c.text, anchor: "middle" })}
${text(712, 72, w.presenter, { size: 25, weight: 730, fill: c.text, anchor: "middle" })}
${slide(29)}
${slide(493)}
<g class="overlay">
${rect(682, 144, 231, 173, 13, c.surface, c.blueText, 'fill-opacity=".93" stroke-opacity=".75" filter="url(#shadow)"')}
${rect(683, 145, 229, 30, 12, c.blueSoft)}
${text(697, 165, w.floating, { size: 15, weight: 740, fill: c.blueText })}
${rect(698, 186, 18, 18, 5, c.greenSoft)}
${check(701, 189, c.greenText, .86)}
${text(727, 201, w.floatPoint, { size: 15, weight: 650, fill: c.text })}
${rect(696, 217, 203, 54, 7, c.inner, c.edge)}
${text(706, 237, w.question, { size: 14, weight: 700, fill: c.text })}
${text(706, 258, w.shareReply, { size: 14, weight: 550, fill: c.muted })}
<circle cx="701" cy="292" r="4" fill="${c.blue}" class="caption-light"/>
${text(711, 297, w.shareCaption, { size: 13, weight: 600, fill: c.text })}
</g>
${rect(50, 408, 396, 46, 23, c.greenSoft, c.greenText, 'stroke-opacity=".24"')}
${check(69, 424, c.greenText, 1.08)}
${text(254, 438, w.slidesOnly, { size: 20, weight: 700, fill: c.greenText, anchor: "middle" })}
${rect(515, 397, 395, 57, 18, c.blueSoft, c.blueText, 'stroke-opacity=".25"')}
${text(712, 420, w.shareBadge, { size: 20, weight: 720, fill: c.blueText, anchor: "middle" })}
${text(712, 444, w.windowsOnly, { size: 15, weight: 600, fill: c.muted, anchor: "middle" })}`;
    return svg({ width: 960, height: 481, lang, title: w.shareTitle, description: w.shareDesc, css, body });
  }

  function dataFlowSvg(lang, c, w) {
    const css = `
      .flow { stroke-dasharray: 6 94; stroke-dashoffset: 100; animation: flow 3.7s linear infinite; }
      .flow-mid { animation-delay: -1.2s; }
      .flow-late { animation-delay: -2.35s; }
      @keyframes flow { to { stroke-dashoffset: 0; } }
      @media (prefers-reduced-motion: reduce) {
        .flow { animation: none !important; stroke-dashoffset: -44; opacity: .76; }
      }
    `;
    const lines = [
      { d: "M226 196h56", hue: c.blue, timing: "flow-mid" },
      { d: "M553 196h20C596 196 589 72 624 72h13", hue: c.green, timing: "" },
      { d: "M553 196h84", hue: c.blue, timing: "flow-mid" },
      { d: "M553 196h20C596 196 589 320 624 320h13", hue: c.orange, timing: "flow-late" },
    ].map(({ d, hue, timing }) => `<g fill="none" stroke="${hue}" stroke-linecap="round">
<path d="${d}" stroke-width="2" opacity=".53"/>
<path d="${d}" pathLength="100" stroke-width="8" opacity=".32" class="flow ${timing}"/>
<path d="${d}" pathLength="100" stroke-width="3" class="flow ${timing}"/>
</g>`).join("\n");
    const hues = [
      { color: c.green, ink: c.greenText, surface: c.greenSoft },
      { color: c.blue, ink: c.blueText, surface: c.blueSoft },
      { color: c.orange, ink: c.orangeText, surface: c.orangeSoft },
    ];
    const routes = w.routeNames.map((name, index) => {
      const y = 21 + 124 * index;
      const hue = hues[index];
      return `${rect(638, y, 296, 102, 14, hue.surface, hue.ink, 'stroke-opacity=".3"')}
<circle cx="659" cy="${y + 26}" r="8" fill="${hue.color}" opacity=".26"/>
<circle cx="659" cy="${y + 26}" r="4" fill="${hue.ink}"/>
${text(676, y + 34, name, { size: 21, weight: 745, fill: hue.ink })}
${text(655, y + 61, w.routeLines[index][0], { size: 15, weight: 600, fill: c.text })}
${text(655, y + 82, w.routeLines[index][1], { size: 15, weight: 525, fill: c.muted })}`;
    }).join("\n");
    const sourceIcons = [
      "M0 5v4m4-8v13m4-11v8m4-6v4",
      "M0 2h13v9H0zm3 12h7m-3-3v3",
      "M1 1h8l4 4v9H1zm8 0v4h4M4 8h6m-6 3h6",
    ];
    const sources = w.sources.map((name, index) => {
      const y = 197 + index * 28;
      return `<path d="${sourceIcons[index]}" transform="translate(48 ${y - 13})" fill="none" stroke="${c.blueText}" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round"/>
${text(70, y, name, { size: 18, fill: c.muted })}`;
    }).join("\n");
    const processBoxX = 282;
    const processBoxWidth = 271;
    const processCenter = processBoxX + processBoxWidth / 2;
    const processes = w.process.map((name, index) =>
      text(processCenter, 196 + index * 28, name, { size: 18, fill: c.muted, anchor: "middle" }),
    ).join("\n");
    const body = `${stage(c, 437)}
${lines}
${rect(26, 117, 200, 158, 16, c.surface, c.edge, 'filter="url(#shadow)"')}
${text(48, 161, w.meeting, { size: 23, weight: 750, fill: c.text })}
${sources}
${rect(processBoxX, 102, processBoxWidth, 188, 16, c.surface, c.edge, 'filter="url(#shadow)"')}
${text(processCenter, 156, w.onDevice, { size: 23, weight: 750, fill: c.text, anchor: "middle" })}
${processes}
${routes}
${text(480, 410, w.flowNote, { size: 18, weight: 620, fill: c.muted, anchor: "middle" })}`;
    return svg({ width: 960, height: 437, lang, title: w.flowTitle, description: w.flowDesc, css, body });
  }

  function ctaSvg(lang, theme, c, label, index) {
    const icons = [
      "M2 3h14v10H2zm0 3h14m-9 9h4",
      "M2 6h14v4H2zm1 4h12v6H3zm6-4v10M9 6C3 6 4 1 6 2c1 0 2 2 3 4 1-2 2-4 3-4 2-1 3 4-3 4z",
      "M6 4h8v8m0-8-8 8m5 3H3V7",
      "M16 9a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM2 9h14M9 2c1.9 1.9 3 4.3 3 7s-1.1 5.1-3 7c-1.9-1.9-3-4.3-3-7s1.1-5.1 3-7Z",
    ];
    const height = 36;
    const padding = 15;
    const labelX = padding + 18 + 7;
    // Keep room for small differences between the system fonts used by browsers.
    const width = labelX + measureLabel(label, 15, 700) + padding + 4;
    const primary = index === 0;
    const trial = index === 1;
    const ink = primary ? c.onBlue : trial ? c.orangeText : c.text;
    const [first, last] = theme === "dark" ? ["#5cb1ff", "#0a84ff"] : ["#006bd9", "#0055b7"];
    const body = `<defs><linearGradient id="cta" x2="0.8" y2="1"><stop stop-color="${first}"/><stop offset="1" stop-color="${last}"/></linearGradient></defs>
${rect(1, 1, width - 2, height - 2, (height - 2) / 2, primary ? "url(#cta)" : trial ? c.orangeSoft : c.surface, primary ? first : trial ? c.orangeText : c.edge, 'stroke-opacity=".55"')}
<path d="${icons[index]}" transform="translate(${padding} 9)" fill="none" stroke="${ink}" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/>
${text(labelX, 23.5, label, { size: 15, weight: 700, fill: ink })}`;
    return svg({ width, height, lang, title: label, body });
  }

  const paths = [];
  function write(name, data) {
    const file = path.join(outputDir, name);
    writeFileSync(file, data);
    paths.push(file);
  }

  for (const [theme, palette] of Object.entries(palettes)) {
    const mark = readFileSync(path.join(brandDir, `gloss-mark-${theme}.svg`), "utf8");
    const markBody = mark.replace(/^<svg[^>]*>\s*<title>[^<]*<\/title>|<\/svg>\s*$/g, "");
    for (const lang of langs) {
      const copy = words[lang];
      write(`demo-${theme}-${lang}.svg`, demoSvg(lang, palette, copy, markBody));
      write(`screen-share-${theme}-${lang}.svg`, screenShareSvg(lang, palette, copy));
      write(`data-flow-${theme}-${lang}.svg`, dataFlowSvg(lang, palette, copy));
      for (const [index, action] of ["app", "trial", "site", "lang"].entries()) {
        const labelLang = action === "lang" ? (lang === "en" ? "zh" : "en") : lang;
        write(`cta-${action}-${theme}-${lang}.svg`, ctaSvg(labelLang, theme, palette, copy.ctas[index], index));
      }
    }
  }
  return paths;
}

function writeReadmeCards(outputDir, langs) {
  const fonts = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';
  const theme = {
    dark: {
      base: "#0a0b0f", wash: "#1c2030", surface: "#141519", inner: "#1e2330", line: "#333745",
      text: "#f4f5f8", muted: "#a9afbf", blue: "#80c1ff", orange: "#ffc26b", green: "#7be58c",
      highlight: "#192d47", highlightEdge: "#3374ad", shadow: "#000000",
    },
    light: {
      base: "#f5f5f7", wash: "#e5ecfb", surface: "#ffffff", inner: "#f1f5fb", line: "#d9dfea",
      text: "#1d2533", muted: "#465468", blue: "#005eb8", orange: "#964200", green: "#17642c",
      highlight: "#e9f3ff", highlightEdge: "#7fb4e8", shadow: "#29426d",
    },
  };
  const accent = { blue: "#0a84ff", orange: "#ff9f0a", green: "#32d74b" };
  const icons = {
    recorder: '<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 8V5m-8 7H2m20 0h-2m-11 0v2m6-2v2"/><circle cx="12" cy="3.5" r="1.5"/>',
    captions: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 10h4m2 0h4M7 14h10"/>',
    cloud: '<path d="M7 18a4.5 4.5 0 0 1-.7-8.94A5.5 5.5 0 0 1 17 8.5a4.8 4.8 0 1 1 .3 9.5H7Z"/><rect x="10" y="12" width="4" height="3.5" rx=".8"/><path d="M11 12v-1a1 1 0 0 1 2 0v1"/>',
    gloss: '<path d="M3 5l.8 3.4A5.5 5.5 0 0 1 12 10a5.5 5.5 0 0 1 8.2-1.6L21 5M8.8 10.1a4 4 0 1 0 2.2 3.6H8.5"/><circle cx="17" cy="13.7" r="4"/><circle cx="17" cy="13.7" r=".65" fill="currentColor" stroke="none"/>',
    headphones: '<path d="M4 13v-2a8 8 0 0 1 16 0v2"/><rect x="3.5" y="12" width="4.5" height="7.5" rx="2"/><rect x="16" y="12" width="4.5" height="7.5" rx="2"/><path d="M12 10v7m-2-5v3m4-3v3"/>',
    correction: '<path d="M3 11c2-3 3 3 5 0s3 3 5 0M3 17h8m3-1 2.5 2.5L22 13"/><path d="M3 6h12"/>',
    scan: '<path d="M4 8V4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4M7 10h10m-9 4h8"/>',
    chat: '<path d="M4 5h11a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H8l-4 3v-3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/><path d="M18 10h1a2 2 0 0 1 2 2v8l-4-3h-5m-6-8h7"/>',
    privateShare: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-4 0h8M6 13l4-4 3 3 3-3m0 0v3m0-3h-3"/>',
    routes: '<circle cx="5" cy="12" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="19" cy="12" r="2"/><circle cx="19" cy="19" r="2"/><path d="M7 12h10M10 12c3 0 3-7 7-7m-7 7c3 0 3 7 7 7"/>',
    interview: '<circle cx="8" cy="8" r="3"/><path d="M2.5 19a5.5 5.5 0 0 1 11 0m3-12H22m-5.5 4H22m-4 4h4"/>',
    business: '<rect x="3" y="7" width="18" height="12" rx="2"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3 12.5h18m-9-1.5v3"/>',
    presentation: '<rect x="3" y="4" width="18" height="11" rx="1.5"/><path d="M12 15v4m-4 1h8M7 10l2 2 4-4m2 4h2"/>',
    lecture: '<path d="m3 9 9-4 9 4-9 4-9-4Zm4 2v4c1.5 1.4 3.2 2 5 2s3.5-.6 5-2v-4m4-2v5M5 20h14"/>',
  };
  const copy = {
    en: {
      compareTitle: "How Gloss compares",
      compareDescription: "A quick comparison of recording bots, captions extensions, cloud cue tools and Gloss. The six features below cover headphone interpretation, sound-alike correction, on-device OCR, replies from your material, Windows screen share exclusion and data routes.",
      featureTitle: "What Gloss does during the meeting",
      compare: [
        ["recorder", "Recording bots", "A bot joins the call", "Recordings and post-call recaps"],
        ["captions", "Caption extensions", "Captions and page translation", "Primarily the current page or tab"],
        ["cloud", "Cloud-only cue tools", "Live prompts generated in the cloud", "Processing details vary by tool"],
        ["gloss", "Gloss", "No bot joins the call", "Live help grounded in your files"],
      ],
      wideCompare: [
        ["Recording bots", ["A bot joins the call.", "Recordings and", "post-call recaps."]],
        ["Caption extensions", ["Captions and", "page translation.", "Usually one tab."]],
        ["Cloud-only cues", ["Live prompts from", "the cloud.", "Processing varies."]],
        ["Gloss", ["No bot joins.", "Live help grounded", "in your files."]],
      ],
      features: [
        ["headphones", "blue", "11 languages in one meeting", "Only gloss hard words · earphones"],
        ["correction", "orange", "Sound-alike correction", "Recover names and technical terms"],
        ["scan", "green", "On-device OCR", "Read slides, photos and scans"],
        ["chat", "blue", "Replies from your files", "Use your notes and the conversation"],
        ["privateShare", "green", "Excluded from screen share", "Windows Desktop App only"],
        ["routes", "orange", "Choose where data goes", "On device, your API Key, or the trial"],
      ],
      modesTitle: "Five session modes",
      modesDescription: "General filters questions. Interview prepares replies from your CV. Business keeps boundaries at hand. Presentation checks off talking points. Lecture creates review notes and slide-linked replay.",
      modes: [
        ["chat", "blue", "General", "See a suggested reply when addressed."],
        ["interview", "blue", "Interview", "Prepare examples from your CV."],
        ["business", "orange", "Business", "Keep deal terms and limits in view."],
        ["presentation", "green", "Presentation", "Check off talking points as you speak."],
        ["lecture", "blue", "Lecture", "Review lecture notes alongside slides."],
      ],
    },
    zh: {
      compareTitle: "Gloss 与常见会议工具",
      compareDescription: "对比录音机器人、字幕插件、云端提词工具和 Gloss，并展示耳机同传、音近词纠错、本机 OCR、基于资料的回复、Windows 共享屏幕防入画和数据去向。",
      featureTitle: "会议进行时，Gloss 能做什么",
      compare: [
        ["recorder", "录音机器人", "机器人加入会议", "提供录音和会后整理"],
        ["captions", "字幕插件", "提供字幕和页面翻译", "主要处理当前页面或标签页"],
        ["cloud", "纯云端提词器", "在云端生成实时提示", "处理细节依具体工具而异"],
        ["gloss", "Gloss", "不派机器人入会", "结合手头资料提供实时帮助"],
      ],
      wideCompare: [
        ["录音机器人", ["机器人加入会议。", "录音并生成", "会后整理。"]],
        ["字幕插件", ["提供字幕和", "页面翻译。", "主要在当前标签页。"]],
        ["纯云端提词器", ["在云端生成", "实时提示。", "处理方式各异。"]],
        ["Gloss", ["不派机器人入会。", "参考手头资料", "提供实时帮助。"]],
      ],
      features: [
        ["headphones", "blue", "11 种语言同场自由混讲", "只标难词 · 耳机同传"],
        ["correction", "orange", "音近词和拼音纠错", "找回姓名和专业术语"],
        ["scan", "green", "本机 OCR", "读课件、照片与扫描件"],
        ["chat", "blue", "结合资料建议回复", "参考手头资料和对话内容"],
        ["privateShare", "green", "共享屏幕防入画", "仅 Windows 桌面版"],
        ["routes", "orange", "自行选择数据去向", "本机、自有 API Key 或免费体验"],
      ],
      modesTitle: "5 种场景模式",
      modesDescription: "通用会议在你被问到时给建议，求职面试从简历找经历，商务洽谈参考条款和底线，汇报演讲自动勾讲稿要点，上课讲座生成课堂复习笔记并支持课件联动回放。",
      modes: [
        ["chat", "blue", "通用会议", "被问到时，给出回复建议。"],
        ["interview", "blue", "求职面试", "从简历中找合适的经历。"],
        ["business", "orange", "商务洽谈", "提醒关键商务条款与底线。"],
        ["presentation", "green", "汇报演讲", "讲到哪里，要点自动勾到哪里。"],
        ["lecture", "blue", "上课讲座", "课堂复习笔记与课件联动回放。"],
      ],
    },
  };
  const escapeXml = (text) => text.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  })[char]);

  function label(x, y, value, kind, color = "") {
    return `<text class="${kind}" x="${x}" y="${y}"${color ? ` fill="${color}"` : ""}>${escapeXml(value)}</text>`;
  }

  function icon(x, y, name, color) {
    return `<g transform="translate(${x} ${y}) scale(1.34)" fill="none" style="color:${color}" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</g>`;
  }

  function stage(height, lang, colors, title, description, body) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${height}" viewBox="0 0 1200 ${height}" role="img" aria-labelledby="visual-title visual-description" xml:lang="${lang === "zh" ? "zh-CN" : "en"}">
  <title id="visual-title">${escapeXml(title)}</title>
  <desc id="visual-description">${escapeXml(description)}</desc>
  <defs>
    <linearGradient id="canvas" x2="1" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="${colors.wash}"/><stop offset=".54" stop-color="${colors.base}"/><stop offset="1" stop-color="${colors.wash}"/></linearGradient>
    <linearGradient id="emphasis" x2="1" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="${colors.highlight}"/><stop offset="1" stop-color="${colors.surface}"/></linearGradient>
    <filter id="soft-shadow" x="-.1" y="-.2" width="1.2" height="1.5" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="6" stdDeviation="9" flood-color="${colors.shadow}" flood-opacity=".15"/></filter>
  </defs>
  <style>
    text { font-family: ${fonts}; }
    .heading { fill: ${colors.text}; font-size: 46px; font-weight: 720; letter-spacing: -.5px; }
    .section-heading { fill: ${colors.text}; font-size: 34px; font-weight: 690; }
    .title { fill: ${colors.text}; font-size: 31px; font-weight: 690; }
    .body { fill: ${colors.muted}; font-size: 25px; font-weight: 430; }
    .wide-title { fill: ${colors.text}; font-size: 25px; font-weight: 700; }
    .comparison-compact { display: none; }
    @media (max-width: 600px) {
      .comparison-wide { display: none; }
      .comparison-compact { display: inline; }
    }
    .card-pulse { animation: card-pulse 8s ease-in-out infinite; }
    @keyframes card-pulse { 0%, 62%, 100% { opacity: .46; } 32% { opacity: .93; } }
    @media (prefers-reduced-motion: reduce) { .card-pulse { animation: none; opacity: .72; } }
  </style>
  <rect x="1" y="1" width="1198" height="${height - 2}" rx="33" fill="url(#canvas)" stroke="${colors.line}" stroke-width="2"/>
  ${body}
</svg>
`;
  }

  function compareCard(x, y, colors, [name, title, first, second]) {
    const featured = name === "gloss";
    const color = featured ? colors.blue : colors.muted;
    return `<g>
      <rect x="${x}" y="${y}" width="548" height="144" rx="22" fill="${featured ? "url(#emphasis)" : colors.surface}" stroke="${featured ? colors.highlightEdge : colors.line}" stroke-width="2" filter="url(#soft-shadow)"/>
      ${featured ? `<path class="card-pulse" d="M${x + 25} ${y + 1}h498" stroke="${accent.blue}" stroke-width="2" stroke-linecap="round"/>` : ""}
      ${icon(x + 24, y + 22, name, color)}
      ${label(x + 74, y + 49, title, "title")}
      ${label(x + 74, y + 88, first, "body")}
      ${label(x + 74, y + 120, second, "body")}
    </g>`;
  }

  function wideCompareCard(x, colors, name, [title, lines]) {
    const featured = name === "gloss";
    return `<g>
      <rect x="${x}" y="104" width="264" height="305" rx="22" fill="${featured ? "url(#emphasis)" : colors.surface}" stroke="${featured ? colors.highlightEdge : colors.line}" stroke-width="2" filter="url(#soft-shadow)"/>
      ${featured ? `<path class="card-pulse" d="M${x + 25} 105h214" stroke="${accent.blue}" stroke-width="2" stroke-linecap="round"/>` : ""}
      ${icon(x + 24, 136, name, featured ? colors.blue : colors.muted)}
      ${label(x + 24, 220, title, "wide-title")}
      <path d="M${x + 24} 246h216" stroke="${colors.line}" stroke-width="2"/>
      ${lines.map((line, i) => label(x + 24, 290 + i * 36, line, "body")).join("")}
    </g>`;
  }

  function detailCard(x, y, width, height, colors, [name, tone, title, detail], phase) {
    return `<g>
      <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="22" fill="${colors.surface}" stroke="${colors.line}" stroke-width="2" filter="url(#soft-shadow)"/>
      <rect x="${x + 22}" y="${y + 24}" width="44" height="44" rx="11" fill="${colors.inner}"/>
      <rect class="card-pulse" x="${x + 22}" y="${y + 24}" width="44" height="44" rx="11" fill="none" stroke="${accent[tone]}" style="animation-delay:${phase * -.8}s"/>
      ${icon(x + 28, y + 30, name, colors[tone])}
      ${label(x + 83, y + 54, title, "title")}
      ${label(x + 83, y + 88, detail, "body")}
    </g>`;
  }

  function compare(lang, colors) {
    const words = copy[lang];
    const wideCards = words.wideCompare.map((card, i) => wideCompareCard(42 + i * 284, colors, words.compare[i][0], card));
    const compactCards = words.compare.map((card, i) =>
      compareCard(42 + (i % 2) * 568, 104 + Math.floor(i / 2) * 161, colors, card));
    const features = words.features.map((card, i) =>
      detailCard(42 + (i % 2) * 568, 484 + Math.floor(i / 2) * 125, 548, 108, colors, card, i));
    return stage(880, lang, colors, words.compareTitle, words.compareDescription, [
      label(42, 72, words.compareTitle, "heading"),
      `<g class="comparison-wide">${wideCards.join("\n")}</g>`,
      `<g class="comparison-compact">${compactCards.join("\n")}</g>`,
      `<path d="M42 427h1116" stroke="${colors.line}" stroke-width="2"/>`,
      label(42, 463, words.featureTitle, "section-heading"),
      ...features,
    ].join("\n")).replace(/[ \t]+$/gm, "");
  }

  function modes(lang, colors) {
    const words = copy[lang];
    const [general, ...specific] = words.modes;
    const inset = 36;
    const progressY = inset + 56;
    const cards = specific.map((card, i) =>
      detailCard(42 + (i % 2) * 568, inset + 130 + Math.floor(i / 2) * 129, 548, 110, colors, card, i + 1));
    return stage(441, lang, colors, words.modesTitle, words.modesDescription, [
      detailCard(42, inset, 1116, 112, colors, general, 0),
      `<path d="M700 ${progressY}h390" stroke="${colors.line}" stroke-width="2" stroke-linecap="round"/>
        <path class="card-pulse" d="M700 ${progressY}h92" stroke="${accent.blue}" stroke-width="2" stroke-linecap="round"/>
        <circle cx="700" cy="${progressY}" r="4" fill="${accent.blue}"/><circle cx="1090" cy="${progressY}" r="4" fill="${colors.line}"/>`,
      ...cards,
    ].join("\n"));
  }

  const files = [];
  for (const lang of langs) {
    for (const [mode, colors] of Object.entries(theme)) {
      for (const [name, render] of [["compare", compare], ["modes", modes]]) {
        const file = path.join(outputDir, `${name}-${mode}-${lang}.svg`);
        writeFileSync(file, render(lang, colors));
        files.push(file);
      }
    }
  }
  return files;
}

// ─────────────────────────── Run ───────────────────────────

mkdirSync(images, { recursive: true });
if (wants("demo")) {
  for (const file of writeReadmeVectors(images, brand, LANGS)) done(file);
  for (const file of writeReadmeCards(images, LANGS)) done(file);
}
const browser = wants("shots") || wants("social") ? await launch() : null;
try {
  if (browser) {
    let social;
    if (wants("shots")) social = await screenshots(browser);
    // Alone, the social preview takes its own picture of the meeting.
    if (!social && wants("social") && LANGS.includes("en")) {
      const scenario = fixture("en").scenarios.meeting;
      const dir = dataFolder("en", scenario);
      await writeSlides(browser, dir, scenario);
      const server = await startServer(dir);
      try {
        social = (await shoot(browser, server.url, { ...SHOTS.find((s) => s.name === "meeting"), theme: "dark", lang: "en", scenario })).png;
      } finally {
        await server.stop();
      }
    }
    if (social && wants("social") && LANGS.includes("en")) await socialPreview(browser, social);
  }
} finally {
  try {
    await browser?.close();
  } finally {
    for (const dir of folders) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
