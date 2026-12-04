// The pictures of the README and the user guide, made from made-up sessions
// (scripts/fixtures/readme-meeting.scenes.*.json: a client meeting, a talk
// and a lecture), so they can be redone whenever the interface changes:
//
//   npm run screenshots                      everything
//   npm run screenshots -- --only=shots      the screenshots (docs/images/*.webp)
//   npm run screenshots -- --only=demo       the animated demo (docs/images/demo-*.svg)
//   npm run screenshots -- --only=social     the social preview (docs/brand/social-preview.png)
//   npm run screenshots -- --lang=en         one language only
//
// What it writes, each in English and Chinese, light and dark:
//
//   docs/images/scenes-*.webp         New meeting, with the five session modes
//   docs/images/meeting-*.webp        a meeting: transcript, shared screen, answers
//   docs/images/presentation-*.webp   presenting: slide cues that follow the talk
//   docs/images/lecture-notes-*.webp  a lecture's notes after class
//   docs/images/demo-*.svg            the animated demo at the top of the README
//   docs/brand/social-preview.png     the repository's social preview (English, dark)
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

const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const only = option("only");
const LANGS = option("lang") ? [option("lang")] : ["en", "zh"];
const THEMES = ["light", "dark"];
const wants = (part) => !only || only === part;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fixture = (lang) => JSON.parse(readFileSync(path.join(root, "scripts", "fixtures", `readme-meeting.scenes.${lang}.json`), "utf8"));
const done = (file) => console.log(`  ${path.relative(root, file)}`);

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
function dataFolder(lang, scenario) {
  const dir = mkdtempSync(path.join(tmpdir(), `gloss-screenshots-${lang}-`));
  folders.push(dir);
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
  },
  /** The notes written after the session. */
  async minutes(page) {
    await page.getByRole("button", { name: /^(Minutes|会后整理)$/ }).first().click();
    await page.getByRole("dialog").waitFor({ timeout: 5000 });
    // Without the focus ring the dialog opens with.
    await page.evaluate(() => document.activeElement?.blur());
  },
};

async function shoot(browser, url, { theme, lang, width, height, scenario }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
    timezoneId: "UTC",
    locale: lang === "zh" ? "zh-CN" : "en-US",
  });
  await context.addInitScript(
    ([theme, uiLang]) => {
      localStorage.setItem("gloss-appearance", JSON.stringify({ theme, uiLang }));
      // The reminder about sharing a tab's audio is not part of the picture.
      localStorage.setItem("gloss-share-audio-tip-hidden", "1");
    },
    [theme, lang],
  );
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  for (const action of [scenario?.wait, scenario?.click]) if (action) await ACTIONS[action](page);
  await page.waitForTimeout(500);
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
  done(file);
}

/** The screenshots: `name`, the fixture's scenario (none: the New meeting page) and the window. */
const SHOTS = [
  { name: "scenes", width: 1280, height: 900, save: 2000 },
  { name: "meeting", scenario: "meeting", width: 1600, height: 1040, save: 2400 },
  { name: "presentation", scenario: "presentation", width: 1600, height: 1000, save: 2400 },
  { name: "lecture-notes", scenario: "lecture", width: 1440, height: 1100, save: 2160 },
];

async function screenshots(browser) {
  let social;
  for (const lang of LANGS) {
    const { scenarios } = fixture(lang);
    for (const shot of SHOTS) {
      const scenario = shot.scenario ? scenarios[shot.scenario] : undefined;
      for (const theme of THEMES) {
        // A fresh copy of the meeting each time: looking at it changes it (the slide being presented).
        const dir = dataFolder(lang, scenario);
        if (scenario) await writeSlides(browser, dir, scenario);
        const server = await startServer(dir);
        try {
          const png = await shoot(browser, server.url, { ...shot, theme, lang, scenario });
          await saveWebp(browser, png, shot.save, path.join(images, `${shot.name}-${theme}-${lang}.webp`));
          if (shot.name === "meeting" && theme === "dark" && lang === "en") social = png;
        } finally {
          await server.stop();
        }
      }
    }
  }
  return social;
}

// ─────────────────────────── The social preview ───────────────────────────

async function socialPreview(browser, meetingPng) {
  const mark = readFileSync(path.join(brand, "gloss-mark-dark.svg"), "utf8");
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.setContent(`<!doctype html><html><body style="margin:0">
<div style="position:relative;width:1280px;height:640px;overflow:hidden;background:radial-gradient(90% 120% at 0% 0%,#1d2733 0%,#141416 58%);font-family:-apple-system,'Segoe UI',Inter,system-ui,sans-serif;color:#f2f2f4">
  <div style="position:absolute;left:64px;top:84px;width:530px">
    <div style="width:132px">${mark.replace(/width="200" height="120"/, 'width="132" height="79"')}</div>
    <div style="margin-top:26px;font-size:74px;font-weight:650;letter-spacing:-0.03em;line-height:1">Gloss</div>
    <div style="margin-top:20px;font-size:27px;line-height:1.3;font-weight:500;color:#e4e4e8;white-space:nowrap">Follow any meeting in a second language,<br>and know what to say next.</div>
    <div style="margin-top:28px;display:flex;flex-wrap:wrap;gap:10px;font-size:17px;color:#c9c9cf">
      ${["No bot in the call", "Live glosses", "Sound-alike terms", "Slide cues", "Fully offline mode"]
        .map((s) => `<span style="padding:7px 13px;border-radius:999px;background:rgb(255 255 255 / .07);box-shadow:0 0 0 1px rgb(255 255 255 / .1)">${s}</span>`)
        .join("")}
    </div>
  </div>
  <img src="data:image/png;base64,${meetingPng.toString("base64")}" style="position:absolute;left:620px;top:76px;width:940px;border-radius:14px;box-shadow:0 0 0 1px rgb(255 255 255 / .12),0 30px 80px rgb(0 0 0 / .55)">
</div></body></html>`);
  await page.waitForTimeout(300);
  const file = path.join(brand, "social-preview.png");
  writeFileSync(file, await page.screenshot());
  await page.close();
  done(file);
}

// ─────────────────────────── The animated demo ───────────────────────────
//
// One SVG per language and theme, animated with CSS only (no script), so it
// plays inside an <img> on GitHub. Twenty seconds, three parts: hard words get
// a gloss, a misheard term is found by its sound, and the slide cues tick off
// as the presenter speaks, while the floating window queues two questions.
//
// Text is measured here and written with its width (textLength), so the
// layout holds whatever font the reader's system picks from the stack. With
// reduced motion the picture stands still, with everything on it.

const DEMO_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Noto Sans SC', Helvetica, Arial, sans-serif";
const DEMO_W = 1200;
const DEMO_H = 668;
const LOOP = 20;
const END = 19.1;

const DEMO_COLORS = {
  light: {
    page: "#f5f5f7", surface: "#ffffff", sunken: "#e9e9ee", elevated: "#ffffff", fg: "#1d1d1f", muted: "#505055", faint: "#77777d",
    line: "rgba(0,0,0,0.09)", lineStrong: "rgba(0,0,0,0.16)", brand: "#0066cc", brandFill: "#0066cc", live: "#16702e", onLive: "#ffffff",
    warn: "#a84600", question: "rgba(168,70,0,0.07)", tag: "rgba(168,70,0,0.12)", rec: "#bf2118", shadow: "rgba(0,0,0,0.2)",
  },
  dark: {
    page: "#141416", surface: "#1c1c1e", sunken: "#2c2c30", elevated: "#2a2a2d", fg: "#f2f2f4", muted: "#b8b8bd", faint: "#8e8e94",
    line: "rgba(255,255,255,0.09)", lineStrong: "rgba(255,255,255,0.18)", brand: "#4aa1ff", brandFill: "#0a6cdc", live: "#32d74b", onLive: "#0b2411",
    warn: "#ff9f0a", question: "rgba(255,159,10,0.09)", tag: "rgba(255,159,10,0.16)", rec: "#ff6961", shadow: "rgba(0,0,0,0.6)",
  },
};

const DEMO_COPY = {
  en: {
    alt: "Gloss during a talk: hard words in the French captions get a short English gloss, the misheard “cuber netties” is recognized as Kubernetes, the slide cues are ticked off as the presenter says them, and the floating window shows two questions with a reply for each.",
    listening: "Listening",
    transcript: "Transcript",
    mode: "French + English → English · hard words glossed",
    steps: ["Live glosses", "Sound-alike terms", "Slide cues"],
    question: "Question",
    marker: "Screen 4 · Migration results",
    rows: [
      {
        who: "Claire",
        time: "14:02",
        text: "Très bien. Mais le retour arrière reste-t-il un goulot d'étranglement si on décommissionne l'ancien cluster ?",
        glosses: [["retour arrière", "rollback"], ["goulot d'étranglement", "bottleneck"], ["décommissionne", "retires"]],
      },
      {
        who: "Julien",
        time: "14:03",
        text: "Et est-ce que tout tourne sur cuber netties à Francfort ?",
        misheard: "cuber netties",
        tip: ["Probably “Kubernetes”", "misheard · found by its sound"],
        translation: ["And does everything run on ", "Kubernetes", " in Frankfurt?"],
      },
      {
        who: "Me",
        me: true,
        time: "14:04",
        text: "After the migration, p95 latency dropped from 420 to 180 milliseconds, with zero downtime during the cut-over.",
        ticks: ["milliseconds,", "cut-over."],
      },
    ],
    cue: {
      head: "Slide 4 · Cues",
      count: "4/9",
      phases: ["Presenting", "Taking Q&A"],
      title: "Migration results",
      points: [{ text: "p95 latency: 420 → 180 ms", key: true }, { text: "Zero downtime during the cut-over" }, { text: "Infrastructure cost down 23%", key: true }],
      covered: "Covered",
    },
    floating: {
      label: "Floating window · stays out of your screen share (Windows app)",
      heard: "Question heard",
      captions: "Live captions",
      cards: [
        { q: "Le retour arrière reste-t-il un goulot d'étranglement ?", a: "Non, il prend désormais moins de cinq minutes." },
        { q: "Est-ce que tout tourne sur Kubernetes à Francfort ?", a: "Oui, sur Kubernetes à Francfort depuis mars." },
      ],
    },
  },
  zh: {
    alt: "汇报中的 Gloss：英语字幕里的难词上方出现中文注释，听错的“cuber netties”按发音认出是 Kubernetes，讲到的讲稿要点自动勾选，悬浮窗里排着两个问题和各自的回答。",
    listening: "正在聆听",
    transcript: "字幕",
    mode: "英语 → 中文 · 只标难词",
    steps: ["难词注释", "音近词纠错", "讲稿提词"],
    question: "问题",
    marker: "画面 4 · Migration results",
    rows: [
      {
        who: "Priya",
        time: "14:02",
        text: "Looks good. But is the rollback path still a bottleneck if we sunset the old cluster?",
        glosses: [["rollback path", "回滚路径"], ["bottleneck", "瓶颈"], ["sunset", "逐步停用"]],
      },
      {
        who: "Tom",
        time: "14:03",
        text: "And does all of this run on cuber netties in the Frankfurt region?",
        misheard: "cuber netties",
        tip: ["可能是「Kubernetes」", "识别有误 · 按发音找回"],
        translation: ["这些都跑在法兰克福区域的 ", "Kubernetes", " 上吗？"],
      },
      {
        who: "我",
        me: true,
        time: "14:04",
        text: "After the migration, p95 latency dropped from 420 to 180 milliseconds, with zero downtime during the cut-over.",
        ticks: ["milliseconds,", "cut-over."],
      },
    ],
    cue: {
      head: "当前第 4 页 · 要点",
      count: "4/9",
      phases: ["正在主讲", "答辩问答"],
      title: "Migration results",
      points: [{ text: "p95 latency: 420 → 180 ms", key: true }, { text: "Zero downtime during the cut-over" }, { text: "Infrastructure cost down 23%", key: true }],
      covered: "已提及",
    },
    floating: {
      label: "悬浮窗 · 不进入你共享的屏幕画面（Windows 桌面版）",
      heard: "听到的问题",
      captions: "实时字幕",
      cards: [
        { q: "Is the rollback path still a bottleneck?", a: "No. Rollback now takes under five minutes." },
        { q: "Does all of this run on Kubernetes in Frankfurt?", a: "Yes, on Kubernetes in Frankfurt since March." },
      ],
    },
  },
};

/** The demo as SVG. `measure(text, size, weight)` gives a text's width in pixels. */
function demoSvg(lang, theme, measure) {
  const c = DEMO_COLORS[theme];
  const copy = DEMO_COPY[lang];
  const out = [];
  const keyframes = new Map();
  const pct = (t) => `${Math.max(0, Math.min(100, (t / LOOP) * 100)).toFixed(2)}%`;

  /** The class of something that fades in at `from` and out at `to` (seconds). */
  function shown(from, to = END, fade = 0.3) {
    const name = `s${Math.round(from * 100)}_${Math.round(to * 100)}`;
    if (!keyframes.has(name))
      keyframes.set(
        name,
        `@keyframes ${name}{0%,${pct(from)}{opacity:0}${pct(from + fade)},${pct(to)}{opacity:1}${pct(to + fade)},100%{opacity:0}}.${name}{animation:${name} ${LOOP}s linear infinite}`,
      );
    return name;
  }
  /** The class of something there from the start that fades out at `at`. */
  function until(at, fade = 0.3) {
    const name = `u${Math.round(at * 100)}`;
    if (!keyframes.has(name))
      keyframes.set(
        name,
        `@keyframes ${name}{0%,${pct(at)}{opacity:1}${pct(at + fade)},${pct(LOOP - 0.3)}{opacity:0}100%{opacity:1}}.${name}{animation:${name} ${LOOP}s linear infinite}`,
      );
    return name;
  }
  /** Text with its measured width, so every font draws it in the same place; shrunk to fit `max`. */
  function text(x, y, s, { size = 14, weight = 400, fill = c.fg, anchor = "start", cls = "", max = 0, mono = false } = {}) {
    let width = measure(s, size, weight);
    if (max && width > max) {
      size = Math.floor((size * max * 10) / width) / 10;
      width = measure(s, size, weight);
    }
    const classes = [mono ? "m" : "", cls].filter(Boolean).join(" ");
    const length = s.length > 1 && width > 0 ? ` textLength="${width.toFixed(1)}" lengthAdjust="spacingAndGlyphs"` : "";
    out.push(
      `<text x="${x.toFixed(1)}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor === "start" ? "" : ` text-anchor="${anchor}"`}${classes ? ` class="${classes}"` : ""}${length}>${esc(s)}</text>`,
    );
    return width;
  }
  const rect = (x, y, w, h, r, fill, extra = "") => out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${extra}/>`);

  // The window and its top bar.
  rect(0.5, 0.5, DEMO_W - 1, DEMO_H - 1, 18, c.page, ` stroke="${c.lineStrong}"`);
  const logo = readFileSync(path.join(brand, `gloss-mark-${theme}.svg`), "utf8").replace(/^<svg[^>]*>|<\/svg>\s*$|<title>.*?<\/title>/g, "");
  out.push(`<g transform="translate(24 15) scale(0.23)">${logo}</g>`);
  text(80, 37, "Gloss", { size: 19, weight: 650 });
  rect(146, 16, measure(copy.listening, 13.5, 500) + 38, 28, 14, c.sunken);
  out.push(`<circle cx="162" cy="30" r="4.5" fill="${c.rec}" class="pulse"/>`);
  text(174, 34.5, copy.listening, { size: 13.5, weight: 500, fill: c.muted });
  // Which part is playing: one of three steps is lit.
  const stepTimes = [[0.2, 6.2], [6.2, 12.4], [12.4, END]];
  let stepX = DEMO_W - 24;
  for (let i = copy.steps.length - 1; i >= 0; i--) {
    const label = `${i + 1}  ${copy.steps[i]}`;
    const w = measure(label, 13.5, 600) + 26;
    stepX -= w;
    rect(stepX, 16, w, 28, 14, c.sunken);
    text(stepX + 13, 34.5, label, { size: 13.5, weight: 600, fill: c.faint });
    const lit = `${shown(stepTimes[i][0], stepTimes[i][1], 0.25)} t`;
    rect(stepX, 16, w, 28, 14, c.brandFill, ` class="${lit}"`);
    text(stepX + 13, 34.5, label, { size: 13.5, weight: 600, fill: "#ffffff", cls: lit });
    stepX -= 8;
  }
  out.push(`<line x1="0.5" y1="60" x2="${DEMO_W - 0.5}" y2="60" stroke="${c.line}"/>`);

  // The transcript.
  const left = { x: 16, y: 76, w: 706, h: DEMO_H - 92 };
  rect(left.x, left.y, left.w, left.h, 14, c.surface, ` stroke="${c.line}"`);
  const headWidth = text(left.x + 24, left.y + 36, copy.transcript, { size: 16, weight: 650 });
  text(left.x + 36 + headWidth, left.y + 36, copy.mode, { size: 13, fill: c.faint });

  const SIZE = 21;
  const space = SIZE * 0.27;
  const textX = left.x + 28;
  const textW = left.w - 56;
  const rowStart = [0.6, 6.5, 12.7];
  const step = 0.15;
  const ticks = [];
  const overlays = [];
  let rowY = left.y + 60;

  copy.rows.forEach((row, r) => {
    // Phrases that carry a gloss or the wavy line stay in one piece; so does French punctuation.
    const phrases = [...(row.glosses ?? []).map(([w]) => w), ...(row.misheard ? [row.misheard] : [])];
    let joined = row.text.replace(/ ([?!:;])/g, " $1");
    for (const phrase of phrases) joined = joined.replace(phrase, phrase.replace(/ /g, " "));
    const tokens = joined.split(" ").map((token) => token.replace(/ /g, " "));
    const lines = [[]];
    let x = textX;
    for (const token of tokens) {
      const w = measure(token, SIZE, 400);
      if (x + w > textX + textW && lines.at(-1).length) {
        lines.push([]);
        x = textX;
      }
      lines.at(-1).push({ token, x, w });
      x += w + space;
    }
    // Glosses need room above the words; plain lines sit closer together.
    const LINE = row.glosses ? 46 : 34;
    const top = row.glosses ? 38 : 34;
    const height = top + lines.length * LINE + (row.translation ? 30 : 0) + 14;
    const t0 = rowStart[r];
    if (row.me) {
      // Back on the presenter's slide: the marker of the screen that was read.
      const cls = shown(t0 - 0.6);
      const w = measure(copy.marker, 13, 500);
      const mx = left.x + left.w / 2 - (w + 34) / 2;
      out.push(`<line x1="${left.x + 28}" y1="${rowY + 9}" x2="${(mx - 14).toFixed(1)}" y2="${rowY + 9}" stroke="${c.line}" class="${cls}"/><line x1="${(mx + w + 48).toFixed(1)}" y1="${rowY + 9}" x2="${left.x + left.w - 28}" y2="${rowY + 9}" stroke="${c.line}" class="${cls}"/>`);
      out.push(`<rect x="${mx.toFixed(1)}" y="${rowY + 1}" width="24" height="16" rx="3" fill="${c.sunken}" stroke="${c.lineStrong}" class="${cls}"/>`);
      text(mx + 34, rowY + 14, copy.marker, { size: 13, weight: 500, fill: c.brand, cls });
      rowY += 30;
    }
    const said = t0 + tokens.length * step;
    const head = shown(t0 - 0.3);
    if (!row.me) rect(left.x + 12, rowY, left.w - 24, height, 12, c.question, ` class="${head}"`);
    out.push(`<circle cx="${textX + 4}" cy="${rowY + 22}" r="4" fill="${row.me ? c.faint : c.brand}" class="${head}"/>`);
    let hx = textX + 15;
    hx += text(hx, rowY + 27, row.who, { size: 14, weight: 600, fill: row.me ? c.muted : c.brand, cls: head }) + 10;
    hx += text(hx, rowY + 27, row.time, { size: 12.5, fill: c.faint, cls: head, mono: true }) + 12;
    if (!row.me) {
      const w = measure(copy.question, 12, 600) + 16;
      rect(hx, rowY + 12, w, 21, 10.5, c.tag, ` class="${head}"`);
      text(hx + 8, rowY + 27, copy.question, { size: 12, weight: 600, fill: c.warn, cls: head });
    }
    let n = 0;
    lines.forEach((line, l) => {
      const base = rowY + top + (l + 1) * LINE - 13;
      for (const { token, x } of line) {
        const at = t0 + n++ * step;
        text(x, base, token, { size: SIZE, cls: shown(at, END, 0.18) });
        const span = (phrase) => ({ from: x + measure(token.slice(0, token.indexOf(phrase)), SIZE, 400), width: measure(phrase, SIZE, 400) });
        (row.glosses ?? []).forEach(([phrase, gloss], g) => {
          if (!token.includes(phrase)) return;
          const { from, width } = span(phrase);
          // Glosses arrive one after another once the sentence is there.
          const cls = shown(said + 0.35 + g * 0.45);
          out.push(`<line x1="${from.toFixed(1)}" y1="${base + 7}" x2="${(from + width).toFixed(1)}" y2="${base + 7}" stroke="${c.brand}" stroke-opacity="0.6" stroke-width="1.7" stroke-dasharray="0.1 4.4" stroke-linecap="round" class="${cls}"/>`);
          text(from + width / 2, base - 24, gloss, { size: 13.5, weight: 500, fill: c.brand, anchor: "middle", cls });
        });
        if (row.misheard && token.includes(row.misheard)) {
          const { from, width } = span(row.misheard);
          let d = `M${from.toFixed(1)} ${base + 8}`;
          for (let wx = 0; wx < width - 3; wx += 6) d += " q1.5 -3 3 0 t3 0";
          out.push(`<path d="${d}" fill="none" stroke="${c.warn}" stroke-width="1.6" stroke-linecap="round" class="${shown(said + 0.3)}"/>`);
          // The hint the app shows on hover: here it comes by itself, and leaves again.
          const tip = `${shown(said + 0.8, 12.1)} t`;
          const tipW = Math.max(measure(row.tip[0], 14.5, 650), measure(row.tip[1], 12.5, 400)) + 28;
          const tipX = Math.min(from, textX + textW - tipW);
          const tipY = base - 26 - 54;
          overlays.push(() => {
            out.push(`<g class="${tip}" filter="url(#lift)"><rect x="${tipX.toFixed(1)}" y="${tipY}" width="${tipW.toFixed(1)}" height="54" rx="10" fill="${c.elevated}" stroke="${c.lineStrong}"/></g>`);
            text(tipX + 14, tipY + 23, row.tip[0], { size: 14.5, weight: 650, fill: c.warn, cls: tip });
            text(tipX + 14, tipY + 42, row.tip[1], { size: 12.5, fill: c.muted, cls: tip });
          });
        }
        if (row.ticks?.includes(token)) ticks.push(at + 0.35);
      }
    });
    if (row.translation) {
      // The translation uses the term that was meant.
      const cls = shown(said + 1.5);
      const ty = rowY + top + lines.length * LINE + 16;
      let tx = textX;
      row.translation.forEach((part, i) => {
        tx += text(tx, ty, part, { size: 16.5, weight: i === 1 ? 650 : 400, fill: i === 1 ? c.fg : c.muted, cls });
        if (/\s$/.test(part) || /^\s/.test(row.translation[i + 1] ?? "")) tx += 16.5 * 0.27;
      });
    }
    rowY += height + 14;
  });

  // The cue card of the slide on screen.
  const right = { x: 738, w: DEMO_W - 738 - 16 };
  const cue = { y: 76, h: 252 };
  rect(right.x, cue.y, right.w, cue.h, 14, c.surface, ` stroke="${c.line}"`);
  const cx = right.x + 22;
  out.push(`<path d="M${cx} ${cue.y + 25} l3 3 l5 -6 M${cx} ${cue.y + 36} l3 3 l5 -6 M${cx + 13} ${cue.y + 27} h9 M${cx + 13} ${cue.y + 38} h9" fill="none" stroke="${c.muted}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`);
  const cueHead = text(cx + 32, cue.y + 36, copy.cue.head, { size: 15, weight: 650 });
  text(cx + 42 + cueHead, cue.y + 36, copy.cue.count, { size: 13, fill: c.faint });
  const phaseW = copy.cue.phases.map((p) => measure(p, 13, 600) + 28);
  rect(cx, cue.y + 54, phaseW[0] + phaseW[1] + 6, 30, 9, c.sunken);
  rect(cx + 3, cue.y + 57, phaseW[0], 24, 7, c.elevated, ` stroke="${c.line}"`);
  text(cx + 3 + 14, cue.y + 74, copy.cue.phases[0], { size: 13, weight: 600 });
  text(cx + 6 + phaseW[0] + 14, cue.y + 74, copy.cue.phases[1], { size: 13, weight: 500, fill: c.muted });
  text(cx, cue.y + 118, copy.cue.title, { size: 16.5, weight: 650 });
  copy.cue.points.forEach((point, i) => {
    const py = cue.y + 150 + i * 34;
    const tick = ticks[i];
    const icon = point.key
      ? `<path d="M${cx + 8} ${py - 13} l2.5 5.2 5.7 .7 -4.2 3.9 1.1 5.6 -5.1 -2.8 -5.1 2.8 1.1 -5.6 -4.2 -3.9 5.7 -.7z" fill="none" stroke="${c.warn}" stroke-width="1.5" stroke-linejoin="round"`
      : `<circle cx="${cx + 8}" cy="${py - 5}" r="6.5" fill="none" stroke="${c.faint}" stroke-width="1.5"`;
    if (tick === undefined) {
      out.push(`${icon}/>`);
      text(cx + 28, py, point.text, { size: 15 });
      return;
    }
    // Said: the point is ticked off the moment the presenter gets to it.
    const before = `${until(tick)} t`;
    const after = shown(tick);
    out.push(`${icon} class="${before}"/>`);
    text(cx + 28, py, point.text, { size: 15, cls: before });
    out.push(`<g class="${after}"><circle cx="${cx + 8}" cy="${py - 5}" r="7.5" fill="${c.live}"/><path d="M${cx + 4.3} ${py - 5} l2.6 2.7 l4.8 -5.4" fill="none" stroke="${c.onLive}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g>`);
    text(cx + 28, py, point.text, { size: 15, fill: c.muted, cls: after });
    text(right.x + right.w - 20, py, copy.cue.covered, { size: 12.5, weight: 600, fill: c.live, anchor: "end", cls: after });
  });

  // The floating window: two question cards in speaking order, captions below.
  // It grows for the second card; when the first closes, the second moves up
  // and the window gets shorter again.
  const cardH = 84;
  const grows = 10.1;
  const closes = 13.4;
  const fl = { y: 372, head: 36, captions: 76 };
  const tall = fl.head + 2 * cardH + fl.captions;
  out.push(`<path d="M${right.x + 4} ${fl.y - 15} q7 -8 14 0 q-7 8 -14 0z M${right.x + 5} ${fl.y - 9} l12 -12" fill="none" stroke="${c.faint}" stroke-width="1.4" stroke-linecap="round"/>`);
  text(right.x + 26, fl.y - 10, copy.floating.label, { size: 12.5, fill: c.faint, max: right.w - 30 });
  const frame = (h, cls = "") =>
    out.push(`<g filter="url(#lift)"${cls ? ` class="${cls}"` : ""}><rect x="${right.x}" y="${fl.y}" width="${right.w}" height="${h}" rx="14" fill="${c.elevated}" stroke="${c.lineStrong}"/></g>`);
  const whileTall = shown(grows - 0.05, closes + 0.5, 0.2);
  frame(tall - cardH);
  frame(tall, whileTall);
  out.push(`<g transform="translate(${right.x + 16} ${fl.y + 10}) scale(0.115)">${logo}</g>`);
  text(right.x + 46, fl.y + 23, "Gloss", { size: 13, weight: 650 });
  for (const dx of [58, 40, 22]) out.push(`<circle cx="${right.x + right.w - dx}" cy="${fl.y + 18}" r="3.2" fill="${c.faint}" opacity="0.55"/>`);
  out.push(`<line x1="${right.x}" y1="${fl.y + fl.head}" x2="${right.x + right.w}" y2="${fl.y + fl.head}" stroke="${c.line}"/>`);
  const cardTimes = [{ q: 4.3, a: 5.3, out: closes }, { q: 10.4, a: 11.3, out: END }];
  copy.floating.cards.forEach((card, i) => {
    const y = fl.y + fl.head + i * cardH;
    const q = shown(cardTimes[i].q, cardTimes[i].out);
    const a = shown(cardTimes[i].a, cardTimes[i].out);
    out.push(i === 1 ? '<g class="up">' : "<g>");
    text(right.x + 18, y + 22, copy.floating.heard, { size: 11.5, fill: c.faint, cls: q });
    text(right.x + 18, y + 43, card.q, { size: 14, fill: c.muted, cls: q, max: right.w - 36 });
    text(right.x + 18, y + 66, card.a, { size: 15.5, weight: 650, cls: a, max: right.w - 36 });
    out.push("</g>");
  });
  const capY = fl.y + fl.head + 2 * cardH;
  out.push('<g class="fit">');
  out.push(`<line x1="${right.x}" y1="${capY}" x2="${right.x + right.w}" y2="${capY}" stroke="${c.line}"/>`);
  text(right.x + 18, capY + 24, copy.floating.captions, { size: 11.5, fill: c.faint });
  const capTimes = [[1.2, 6.3], [7.1, 12.5], [13.3, END]];
  copy.rows.forEach((row, i) => {
    // One line of the sentence being said, cut where the window ends.
    let caption = row.text;
    while (caption.includes(" ") && measure(`${caption}…`, 15, 400) > right.w - 36) caption = caption.slice(0, caption.lastIndexOf(" "));
    if (caption !== row.text) caption += "…";
    text(right.x + 18, capY + 49, caption, { size: 15, cls: i === 2 ? shown(capTimes[i][0]) : `${shown(capTimes[i][0], capTimes[i][1])} t` });
  });
  out.push("</g>");
  out.push(`<line x1="${right.x}" y1="${fl.y + fl.head + cardH}" x2="${right.x + right.w}" y2="${fl.y + fl.head + cardH}" stroke="${c.line}" class="${whileTall}"/>`);
  for (const draw of overlays) draw();

  const ease = "cubic-bezier(.45,0,.1,1)";
  const moveUp =
    `@keyframes up{0%,${pct(closes + 0.1)}{transform:translateY(0)}${pct(closes + 0.6)},${pct(LOOP - 0.4)}{transform:translateY(-${cardH}px)}100%{transform:translateY(0)}}.up{animation:up ${LOOP}s ${ease} infinite}` +
    `@keyframes fit{0%,${pct(grows)}{transform:translateY(-${cardH}px)}${pct(grows + 0.5)},${pct(closes + 0.1)}{transform:translateY(0)}${pct(closes + 0.6)},100%{transform:translateY(-${cardH}px)}}.fit{animation:fit ${LOOP}s ${ease} infinite}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${DEMO_W} ${DEMO_H}" width="${DEMO_W}" height="${DEMO_H}" role="img" aria-label="${esc(copy.alt)}">
<title>${esc(copy.alt)}</title>
<defs><filter id="lift" x="-20%" y="-40%" width="140%" height="200%"><feDropShadow dx="0" dy="6" stdDeviation="9" flood-color="${c.shadow}"/></filter></defs>
<style>text{font-family:${DEMO_FONT}}.m{font-family:ui-monospace,'SF Mono','Cascadia Mono',Consolas,Menlo,monospace}.t{opacity:0}.pulse{animation:pulse 1.6s ease-in-out infinite}@keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}${[...keyframes.values()].join("")}${moveUp}@media (prefers-reduced-motion:reduce){*{animation:none!important}}</style>
${out.join("\n")}
</svg>
`;
}

/** Measures in the browser every text the demo draws, then writes the four files. */
async function demo(browser) {
  const page = await browser.newPage();
  const key = (s, size, weight) => `${weight}|${size}|${s}`;
  const known = new Map();
  for (const lang of LANGS)
    for (const theme of THEMES) {
      // Draw, measure what was not known yet, and draw again, until nothing is missing
      // (a text that is shrunk or cut to fit asks for more widths on the next pass).
      let svg = "";
      for (let pass = 0; pass < 8; pass++) {
        const missing = new Map();
        svg = demoSvg(lang, theme, (s, size, weight) => {
          const id = key(s, size, weight);
          if (!known.has(id)) missing.set(id, [s, size, weight]);
          return known.get(id) ?? 0;
        });
        if (!missing.size) break;
        const widths = await page.evaluate(
          ([list, font]) => {
            const g = document.createElement("canvas").getContext("2d");
            return list.map(([id, [s, size, weight]]) => {
              g.font = `${weight} ${size}px ${font}`;
              return [id, g.measureText(s).width];
            });
          },
          [[...missing], DEMO_FONT],
        );
        for (const [id, width] of widths) known.set(id, width);
      }
      const file = path.join(images, `demo-${theme}-${lang}.svg`);
      writeFileSync(file, svg);
      done(file);
    }
  await page.close();
}

// ─────────────────────────── Run ───────────────────────────

const browser = await launch();
try {
  mkdirSync(images, { recursive: true });
  if (wants("demo")) await demo(browser);
  if (wants("shots") || wants("social")) {
    let social;
    if (wants("shots")) social = await screenshots(browser);
    // Alone, the social preview takes its own picture of the meeting.
    if (!social && wants("social")) {
      const scenario = fixture("en").scenarios.meeting;
      const dir = dataFolder("en", scenario);
      await writeSlides(browser, dir, scenario);
      const server = await startServer(dir);
      try {
        social = await shoot(browser, server.url, { ...SHOTS.find((s) => s.name === "meeting"), theme: "dark", lang: "en", scenario });
      } finally {
        await server.stop();
      }
    }
    if (social && wants("social") && LANGS.includes("en")) await socialPreview(browser, social);
  }
} finally {
  await browser.close();
  for (const dir of folders) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
