// Screenshots for the README (docs/images/) and the repository's social
// preview (docs/brand/social-preview.png), taken from a made-up meeting
// (scripts/fixtures/readme-meeting.*.json), so they can be redone whenever the
// interface changes:
//
//   npm run screenshots
//
// It builds the app, starts it on free ports with temporary data folders and
// photographs it. The browser is Playwright's Chromium
// (`npx playwright install chromium`) or else the installed Edge or Chrome.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { DEMO_SLIDES } from "../src/lib/demo-slides.ts";
import { PRESETS } from "../src/lib/providers.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const images = path.join(root, "docs", "images");
const brand = path.join(root, "docs", "brand");
const folders = [];

async function launch() {
  for (const options of [{}, { channel: "msedge" }, { channel: "chrome" }]) {
    try {
      return await chromium.launch(options);
    } catch {
      /* try the next browser */
    }
  }
  throw new Error("No browser found. Run: npx playwright install chromium");
}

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

/** A data folder with the meeting of `fixture`, or only its settings. */
function dataFolder(lang, withMeeting) {
  const dir = mkdtempSync(path.join(tmpdir(), `gloss-screenshots-${lang}-`));
  folders.push(dir);
  const fixture = path.join(root, "scripts", "fixtures", `readme-meeting.${lang}.json`);
  const { settings, session } = JSON.parse(readFileSync(fixture, "utf8"));
  const service = PRESETS.find((p) => p.id === "openrouter");
  writeFileSync(
    path.join(dir, "settings.json"),
    JSON.stringify({
      version: 2,
      providers: [{ id: service.id, name: service.name, kind: service.kind, preset: service.id, baseUrl: service.baseUrl, defaults: service.defaults, caps: service.caps }],
      onboarded: true,
      ...settings,
    }),
  );
  if (withMeeting) writeFileSync(path.join(dir, "session.json"), JSON.stringify(session));
  // A key that is never valid, so the page does not ask for one.
  writeFileSync(path.join(dir, "secrets.json"), JSON.stringify({ providers: { openrouter: `sk-or-v1-${"0".repeat(64)}` } }));
  return dir;
}

async function startServer(dataDir) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, "server", "index.mjs")], {
    cwd: root,
    // Saved meetings stay in the temporary folder, never in the real Documents.
    env: { ...process.env, PORT: String(port), GLOSS_DATA_DIR: dataDir, GLOSS_LIBRARY_DIR: path.join(dataDir, "library") },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    try {
      const health = await (await fetch(`${url}/api/health`)).json();
      if (health.app === "gloss-local")
        return {
          url,
          stop: () =>
            new Promise((resolve) => {
              child.once("exit", resolve);
              child.kill();
            }),
        };
    } catch {
      /* not up yet */
    }
  }
  child.kill();
  throw new Error("The Gloss server did not start. Run `npm run build` and try again.");
}

/** The demo deck's first four slides as the meeting's screens. */
async function writeSlides(browser, dir) {
  const screens = path.join(dir, "screens");
  mkdirSync(screens, { recursive: true });
  const page = await browser.newPage();
  for (const [i, svg] of DEMO_SLIDES.slice(0, 4).entries()) {
    const id = `scr_demo_${String(i + 1).padStart(4, "0")}`;
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.setContent(`<body style="margin:0">${svg}</body>`);
    writeFileSync(path.join(screens, `${id}.jpg`), await page.screenshot({ type: "jpeg", quality: 85 }));
    await page.setViewportSize({ width: 320, height: 180 });
    await page.setContent(
      `<body style="margin:0"><div style="transform:scale(.25);transform-origin:0 0">${svg}</div></body>`,
    );
    writeFileSync(path.join(screens, `${id}-thumb.jpg`), await page.screenshot({ type: "jpeg", quality: 80 }));
  }
  await page.close();
}

async function shoot(browser, url, { theme, lang, width, height }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
    timezoneId: "UTC",
    locale: lang === "zh" ? "zh-CN" : "en-US",
  });
  await context.addInitScript(
    ([theme, uiLang]) => localStorage.setItem("gloss-appearance", JSON.stringify({ theme, uiLang })),
    [theme, lang],
  );
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  const png = await page.screenshot();
  await context.close();
  return png;
}

/** Scaled to `width` and saved as WebP: sharp on high-density screens, a quarter of the PNG's size. */
async function saveWebp(browser, png, width, file) {
  const page = await browser.newPage();
  const data = await page.evaluate(
    async ([b64, width]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = Math.round((img.height * width) / img.width);
      const g = canvas.getContext("2d");
      g.imageSmoothingQuality = "high";
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = "";
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s);
    },
    [png.toString("base64"), width],
  );
  await page.close();
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`  ${path.relative(root, file)}`);
}

async function socialPreview(browser, meetingPng) {
  const mark = readFileSync(path.join(brand, "gloss-mark-dark.svg"), "utf8");
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.setContent(`<!doctype html><html><body style="margin:0">
<div style="position:relative;width:1280px;height:640px;overflow:hidden;background:radial-gradient(120% 90% at 0% 0%,#232327 0%,#141416 60%);font-family:-apple-system,'Segoe UI',system-ui,sans-serif;color:#f2f2f4">
  <div style="position:absolute;left:72px;top:96px;width:470px">
    <div style="width:150px">${mark.replace(/width="200" height="120"/, 'width="150" height="90"')}</div>
    <div style="margin-top:28px;font-size:76px;font-weight:650;letter-spacing:-0.03em;line-height:1">Gloss</div>
    <div style="margin-top:18px;font-size:29px;line-height:1.3;color:#d1d1d6">A local-first bilingual<br>meeting copilot</div>
    <div style="margin-top:30px;font-size:19px;line-height:1.75;color:#8e8e93">Live translation and glosses<br>OCR-first screen reading<br>Phonetic glossary · replies from your documents</div>
  </div>
  <img src="data:image/png;base64,${meetingPng.toString("base64")}" style="position:absolute;left:600px;top:84px;width:920px;border-radius:14px;box-shadow:0 0 0 1px rgb(255 255 255 / .12),0 30px 80px rgb(0 0 0 / .55)">
</div></body></html>`);
  await page.waitForTimeout(300);
  const file = path.join(brand, "social-preview.png");
  writeFileSync(file, await page.screenshot());
  await page.close();
  console.log(`  ${path.relative(root, file)}`);
}

const browser = await launch();
const servers = [];
try {
  mkdirSync(images, { recursive: true });
  for (const lang of ["en", "zh"]) {
    const meetingDir = dataFolder(lang, true);
    await writeSlides(browser, meetingDir);
    const meeting = await startServer(meetingDir);
    const empty = await startServer(dataFolder(lang, false));
    servers.push(meeting, empty);
    for (const theme of ["light", "dark"]) {
      const png = await shoot(browser, meeting.url, { theme, lang, width: 1680, height: 1050 });
      await saveWebp(browser, png, 2400, path.join(images, `meeting-${theme}-${lang}.webp`));
      if (theme === "dark" && lang === "en") await socialPreview(browser, png);
    }
    const start = await shoot(browser, empty.url, { theme: "light", lang, width: 1440, height: 1000 });
    await saveWebp(browser, start, 2000, path.join(images, `start-light-${lang}.webp`));
  }
} finally {
  await Promise.all(servers.map((server) => server.stop()));
  await browser.close();
  for (const dir of folders) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
