// The full app on a phone held upright: the new meeting page, the five session
// modes, a meeting with its photo button, and the answers sheet, at 390×844 and
// 360×780, in Chinese and English, light and dark. Nothing may run past the
// edge of the screen, and every control a thumb needs must be reachable.
// Also check first-run setup and the space left above the phone keyboard.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createInviteGateway, defaultInviteModels } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, fakeProvider, launchBrowser, root, speechWav, startGloss, tempDir } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: !browser && "No browser available", timeout: 120_000 };
test.after(cleanup);

// A phone browser: it says so in its user agent, and has no screen to share.
const PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const SCENES = ["general", "interview", "business", "presentation", "lecture"];
const LABELS = {
  zh: {
    newMeeting: "新会议", start: "开始聆听", pause: "暂停聆听", settings: "设置", more: "更多", end: "结束", minutes: "会后整理",
    library: "会议库", session: "会话设置", camera: "拍照", album: "添加单张图片", answers: /^回答\s*·/, fold: "收起回答",
    ask: "向 Gloss 提问", send: "发送", mic: "麦克风收音", online: "线上会议", readScreen: "读共享画面", photoTip: /顶栏「拍照」/,
  },
  en: {
    newMeeting: "New meeting", start: "Start listening", pause: "Pause listening", settings: "Settings", more: "More", end: "End meeting",
    minutes: "Minutes", library: "Meeting library", session: "Session", camera: "Take a photo", album: "Add one picture", answers: /^Answers\s*·/,
    fold: "Fold the answers away", ask: "Ask Gloss", send: "Send", mic: "Microphone", online: "Online meeting", readScreen: "Read the shared screen",
    photoTip: /tap Photo in the top bar/,
  },
};

async function until(check, message, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 150)))
    if (await check()) return;
  assert.fail(message);
}

const shot = async (page, name) => {
  const folder = process.env.GLOSS_MOBILE_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: path.join(folder, `layout-${name}.png`), animations: "disabled" });
};

/**
 * What does not fit (after the check of tests/e2e/meeting.test.mjs): the page
 * scrolling either way, anything past either edge outside a box that clips or
 * scrolls, text cut short with no full version on hover, a hint cut off in an
 * empty field, text under 12px, a short button label broken over two lines.
 */
const misfits = () => {
  const width = document.documentElement.clientWidth;
  const found = new Set();
  if (document.documentElement.scrollWidth > width + 1) found.add(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${width})`);
  if (document.documentElement.scrollHeight > innerHeight + 1) found.add(`the page scrolls (${document.documentElement.scrollHeight} > ${innerHeight})`);
  const name = (el) => `${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  const clippedWithin = (el) => {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const box = parent.getBoundingClientRect();
      if (/(hidden|auto|scroll|clip)/.test(getComputedStyle(parent).overflowX) && box.left >= -1 && box.right <= width + 1) return true;
    }
    return false;
  };
  for (const el of document.querySelectorAll("body *")) {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (!box.width || !box.height || style.visibility === "hidden" || el.closest("[aria-hidden=true], .sr-only, [inert]")) continue;
    if ((box.right > width + 1 || box.left < -1) && !clippedWithin(el))
      found.add(`past the ${box.right > width + 1 ? "right" : "left"} edge: ${name(el)}`);
    if (style.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1 && !el.closest("[title]")) found.add(`cut short: ${name(el)}`);
    if (el.matches("input[placeholder]") && !el.value) {
      const canvas = document.createElement("canvas").getContext("2d");
      canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (canvas.measureText(el.placeholder).width > room + 1) found.add(`hint cut off: input "${el.placeholder}"`);
    }
    const text = [...el.childNodes].find((node) => node.nodeType === 3 && node.textContent.trim());
    if (!text) continue;
    if (parseFloat(style.fontSize) < 11.95) found.add(`text ${style.fontSize}: ${name(el)}`);
    if (el.matches("button, label, [role=radio], [role=tab], [role=menuitem], .rounded-full") && text.textContent.trim().length <= 30) {
      const range = document.createRange();
      range.selectNodeContents(text);
      if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) found.add(`broken over two lines: ${name(el)}`);
    }
  }
  return [...found];
};
const fits = async (page, where) => assert.deepEqual(await page.evaluate(misfits), [], where);

/**
 * In view, on top at its centre (nothing covers it), and big enough to hit
 * with a thumb: at least `min` pixels each way.
 */
async function reachable(locator, where, min = 32) {
  await locator.scrollIntoViewIfNeeded();
  const hit = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return {
      inView: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1,
      onTop: !!top && (el === top || el.contains(top) || top.contains(el)),
      size: [Math.round(r.width), Math.round(r.height)],
      top: top?.outerHTML.slice(0, 160),
    };
  });
  const label = `${where}: ${(await locator.getAttribute("aria-label")) || (await locator.innerText()).trim()}`;
  assert.ok(hit.inView, `${label} is out of view ${JSON.stringify(hit)}`);
  assert.ok(hit.onTop, `${label} is covered ${JSON.stringify(hit)}`);
  assert.ok(hit.size[0] >= min && hit.size[1] >= min, `${label} is ${hit.size.join("×")}, under ${min}px`);
}

/** No two controls of the bar overlap. */
async function apart(page, where) {
  const clashes = await page.locator("header").first().evaluate((bar) => {
    const boxes = [...bar.querySelectorAll("button, label, [role=status]")]
      .filter((el) => el.getBoundingClientRect().width && !el.closest(".sr-only"))
      .filter((el) => !el.parentElement.closest("button, label"))
      .map((el) => ({ el, r: el.getBoundingClientRect() }));
    const clashes = [];
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r, b = boxes[j].r;
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1)
          clashes.push(`${boxes[i].el.getAttribute("aria-label") || boxes[i].el.textContent} / ${boxes[j].el.getAttribute("aria-label") || boxes[j].el.textContent}`);
      }
    return clashes;
  });
  assert.deepEqual(clashes, [], `${where}: controls of the bar overlap`);
}

async function phone(t, { width, height, lang, theme }) {
  const context = await browser.newContext({
    viewport: { width, height }, userAgent: PHONE, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
    locale: lang === "zh" ? "zh-CN" : "en-US", permissions: ["microphone"], serviceWorkers: "block",
  });
  t.after(() => context.close());
  await context.addInitScript(([theme, lang]) => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ theme, uiLang: lang }));
    // What the meeting asks of the screen, and of screen sharing (a phone has none).
    window.wake = { requests: 0, held: 0 };
    let hidden = false;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    window.setHidden = (value) => {
      hidden = value;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        request: async () => {
          window.wake.requests++;
          window.wake.held++;
          const sentinel = {
            released: false,
            release: async () => {
              if (sentinel.released) return;
              sentinel.released = true;
              window.wake.held--;
            },
            addEventListener() {},
            removeEventListener() {},
          };
          return sentinel;
        },
      },
    });
    window.displayCalls = 0;
    const display = navigator.mediaDevices.getDisplayMedia?.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = (...args) => {
      window.displayCalls++;
      return display(...args);
    };
  }, [theme, lang]);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return { page, errors };
}

/** A picture of a slide, as a phone's camera would hand it over. */
async function slidePhoto(page) {
  const raw = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 240;
    const ink = canvas.getContext("2d");
    ink.fillStyle = "#fff";
    ink.fillRect(0, 0, 320, 240);
    ink.fillStyle = "#222";
    ink.font = "28px sans-serif";
    ink.fillText("Pilot: 140 seats", 16, 60);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
  return { name: "slide.jpg", mimeType: "image/jpeg", buffer: Buffer.from(raw, "base64") };
}

const runs = [];
for (const [width, height] of [[390, 844], [360, 780]])
  for (const lang of ["zh", "en"]) for (const theme of ["light", "dark"]) runs.push({ width, height, lang, theme });

for (const run of runs) {
  const { width, height, lang, theme } = run;
  const where = `${width}×${height} ${lang} ${theme}`;
  test(`A phone at ${where}: new meeting, five modes, a meeting with photos and the answers sheet all fit`, options, async (t) => {
    const L = LABELS[lang];
    const provider = await fakeProvider();
    provider.transcribe = (n) => ({ json: { text: `We can start the pilot next week, part ${n}. What budget do you have?` } });
    // The last meeting was set up on a computer, with its sound and screen.
    const gloss = await startGloss(
      provider,
      { sttEngine: "cloud", checkpoints: false, autoMinutes: false, meetingLang: "en", targetLang: "zh" },
      { extraFiles: { "session.json": { source: "both", onlineMic: true, screenOn: true, utterances: [], answers: [], screens: [] } } },
    );
    t.after(() => gloss.stop());
    const { page, errors } = await phone(t, run);
    await page.goto(gloss.url, { waitUntil: "networkidle" });
    const header = page.locator("header").first();
    await page.getByRole("heading", { name: L.newMeeting, exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);

    // Installable, edge to edge.
    const head = await page.evaluate(() => ({
      viewport: document.querySelector('meta[name="viewport"]').content,
      capable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.content,
      mobile: document.querySelector('meta[name="mobile-web-app-capable"]')?.content,
      icon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href"),
    }));
    assert.match(head.viewport, /viewport-fit=cover/);
    assert.equal(head.capable, "yes");
    assert.equal(head.mobile, "yes");
    assert.ok(head.icon, "a home-screen icon");

    // The new meeting page: no online meeting or screen reading on a phone, the microphone instead, and photos.
    await fits(page, `${where} new meeting`);
    for (const name of [L.start, L.settings, L.more]) await reachable(header.getByRole("button", { name, exact: true }), where);
    const audio = page.locator("[data-source-field=phone]");
    await audio.scrollIntoViewIfNeeded();
    await audio.getByText(L.mic, { exact: true }).waitFor();
    assert.equal(await page.getByRole("radio", { name: L.online }).count(), 0);
    assert.equal(await page.getByRole("switch", { name: L.readScreen }).count(), 0);
    await page.locator('[data-tip="photo"]').getByText(L.photoTip).waitFor();
    await reachable(page.locator('[data-tip="photo"] [data-photo="camera"]'), `${where} photo tip`, 40);
    await reachable(page.locator('[data-tip="photo"] [data-photo="album"]'), `${where} photo tip`, 40);
    await fits(page, `${where} audio`);
    await shot(page, `${width}x${height}-${lang}-${theme}-1-ready`);

    // The five modes: each one a thumb's height, chosen with a tap, described under them.
    const cards = page.getByRole("radiogroup").first();
    await cards.scrollIntoViewIfNeeded();
    for (const id of [...SCENES.slice(1), SCENES[0]]) {
      const card = page.locator(`[data-scene="${id}"]`);
      await reachable(card, `${where} mode ${id}`, 44);
      await card.tap();
      await page.waitForFunction((id) => document.querySelector(`[data-scene="${id}"]`)?.getAttribute("aria-checked") === "true", id);
      await page.locator(`[data-scene-subtitle="${id}"]`).waitFor();
      await fits(page, `${where} mode ${id}`);
    }
    const tiles = await page.locator("[data-scene]").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    assert.ok(tiles.every((h) => h >= 44), `mode cards are ${tiles.join(", ")}px tall`);

    // Into the meeting: the bar becomes two rows, with the photo button first in the second.
    await header.getByRole("button", { name: L.start, exact: true }).tap();
    await page.locator("[data-utterance]").first().waitFor({ timeout: 30_000 });
    assert.equal(await page.evaluate(() => window.displayCalls), 0, "no screen sharing was asked for");
    // The meeting set up on a computer was heard through the microphone, and is saved that way.
    await until(async () => {
      const session = await gloss.api("/api/session");
      return session?.source === "mic" && session.screenOn === false && session.utterances.length > 0;
    }, "the meeting still captures computer audio");
    const bar = page.locator('header[data-bar="stacked"]');
    await bar.waitFor();
    const camera = bar.locator('[data-photo="camera"]');
    await camera.waitFor();
    assert.equal(await camera.innerText(), lang === "zh" ? "拍照" : "Photo");
    assert.equal(await bar.getByLabel(L.camera, { exact: true }).getAttribute("capture"), "environment");
    assert.equal(await bar.getByLabel(L.album, { exact: true }).getAttribute("capture"), null);
    await reachable(camera, `${where} bar`, 40);
    await reachable(bar.locator('[data-photo="album"]'), `${where} bar`, 40);
    for (const name of [L.pause, L.end, L.minutes]) await reachable(bar.getByRole("button", { name, exact: true }), `${where} bar`, 40);
    for (const name of [L.library, L.session, L.more, L.settings]) await reachable(bar.getByRole("button", { name, exact: true }), `${where} bar`, 36);
    await apart(page, where);
    await fits(page, `${where} meeting`);
    // The screen stays on while it listens, not while it is in the background.
    await page.waitForFunction(() => window.wake.held === 1);
    await page.evaluate(() => window.setHidden(true));
    await page.waitForFunction(() => window.wake.held === 0);
    await page.evaluate(() => window.setHidden(false));
    await page.waitForFunction(() => window.wake.held === 1 && window.wake.requests === 2);

    // A photo of a slide goes into the meeting.
    const read = page.waitForResponse((r) => r.url().endsWith("/api/screens") && r.request().method() === "POST");
    await bar.getByLabel(L.camera, { exact: true }).setInputFiles(await slidePhoto(page));
    assert.ok((await read).ok());
    await page.locator("[data-screen-marker]").first().waitFor();
    await fits(page, `${where} meeting with a photo`);
    await shot(page, `${width}x${height}-${lang}-${theme}-2-meeting`);

    // The session panel opens under the bar, across it.
    await bar.getByRole("button", { name: L.session, exact: true }).tap();
    const panel = page.getByRole("dialog", { name: L.session });
    await panel.waitFor();
    await panel.evaluate(async (el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const box = await panel.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width + 0.5, `the session panel is at ${box.x}–${box.x + box.width} of ${width}`);
    await fits(page, `${where} session panel`);
    await bar.getByRole("button", { name: L.session, exact: true }).tap();
    await panel.waitFor({ state: "detached" });

    // The answers: open the sheet, everything in reach, fold it again.
    const sheet = page.locator("[data-answer-sheet]");
    await reachable(sheet.getByRole("textbox", { name: L.ask }), `${where} folded answers`);
    await sheet.getByRole("button", { name: L.answers }).tap();
    await page.locator('[data-answer-sheet="open"]').waitFor();
    await sheet.evaluate((el) => new Promise((resolve) => (el.getAnimations().length ? Promise.all(el.getAnimations().map((a) => a.finished)).then(resolve) : setTimeout(resolve, 400))));
    await page.waitForTimeout(150);
    await reachable(sheet.getByRole("textbox", { name: L.ask }), `${where} answers`);
    await reachable(sheet.getByRole("button", { name: L.send, exact: true }), `${where} answers`, 40);
    await reachable(sheet.getByRole("button", { name: L.fold, exact: true }), `${where} answers`);
    await fits(page, `${where} answers open`);
    await shot(page, `${width}x${height}-${lang}-${theme}-3-answers`);
    await sheet.getByRole("button", { name: L.fold, exact: true }).tap();
    await page.locator('[data-answer-sheet="folded"]').waitFor();
    await page.waitForTimeout(400);
    await fits(page, `${where} answers folded`);

    // Paused, the screen may sleep again.
    await bar.getByRole("button", { name: L.pause, exact: true }).tap();
    await page.waitForFunction(() => window.wake.held === 0);
    assert.deepEqual(errors, []);
  });
}

test("First-run Web App guide fits all three steps at 360×780", options, async (t) => {
  // The default build uses a local server. Run the web-only entry so step 3
  // comes from a fresh browser database and shows the online storage text.
  const { build } = await import("vite");
  const listener = createServer().listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  await once(listener, "listening");
  const url = `http://127.0.0.1:${listener.address().port}`;
  const outDir = tempDir("mobile-web");
  await build({
    root,
    logLevel: "error",
    define: {
      "import.meta.env.VITE_WEB_ONLY": JSON.stringify("1"),
      "import.meta.env.VITE_INVITE_GATEWAY": JSON.stringify(`${url}/v1`),
    },
    build: { outDir, reportCompressedSize: false },
  });
  const store = openInviteStore(":memory:");
  t.after(() => store.close());
  const invitation = store.issue("Mobile guide", "direct", { models: defaultInviteModels });
  const gateway = createInviteGateway({
    store, upstreamKey: "fixture-key", directModels: defaultInviteModels,
    upstreamFetch: async () => { throw new Error("The guide should not request model output"); },
  });
  const web = express();
  web.use(express.static(outDir));
  web.use(gateway);
  listener.on("request", web);

  const { page, errors } = await phone(t, { width: 360, height: 780, lang: "en", theme: "light" });
  await page.goto(url, { waitUntil: "networkidle" });
  const guide = page.getByRole("dialog", { name: "Welcome to Gloss" });
  const checkStep = async (step) => {
    await guide.and(page.locator(`[data-welcome="${step}"]`)).waitFor();
    await guide.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
    const box = await guide.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 360 && box.y >= 0 && box.y + box.height <= 780,
      `Welcome step ${step} is outside 360×780: ${JSON.stringify(box)}`);
    await fits(page, `Welcome step ${step}`);
    await reachable(guide.getByRole("button", { name: "切换到中文" }), `Welcome step ${step} language switch`, 44);
    for (const button of await guide.locator("footer button").all()) await reachable(button, `Welcome step ${step}`, 44);
  };

  const target = guide.getByRole("combobox", { name: "Your language" });
  const meeting = guide.getByRole("combobox", { name: "Language of most meetings" });
  assert.equal(await target.inputValue(), "en", "a fresh browser uses its supported language");
  await meeting.selectOption("fr");
  await target.selectOption("zh");
  await checkStep(1);
  for (const select of [target, meeting]) await reachable(select, "Welcome languages", 44);
  await shot(page, "360x780-en-welcome-1-languages");
  await guide.locator('[data-action="welcome-next"]').tap();

  await guide.locator("[data-web-services]").waitFor();
  await checkStep(2);
  await shot(page, "360x780-en-welcome-2-services");
  await guide.getByRole("button", { name: /Use an invitation/ }).tap();
  const code = guide.getByLabel("Invitation code or link");
  await code.fill(invitation.code);
  await fits(page, "Welcome step 2 invitation form");
  await guide.getByRole("button", { name: "Redeem and use" }).tap();

  await guide.getByText(/this browser’s local database/i).waitFor();
  await checkStep(3);
  await shot(page, "360x780-en-welcome-3-location");
  await guide.locator('[data-action="welcome-done"]').tap();
  await guide.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
});

test("A focused question and live captions stay visible at 390×430 above the keyboard", options, async (t) => {
  const gloss = await startGloss(await fakeProvider(), {
    sttEngine: "cloud", translateMode: "off", checkpoints: false, autoMinutes: false, meetingLang: "en", targetLang: "en",
  });
  t.after(() => gloss.stop());
  const { page, errors } = await phone(t, { width: 390, height: 844, lang: "en", theme: "dark" });
  await page.goto(gloss.url, { waitUntil: "networkidle" });
  const L = LABELS.en;
  await page.locator("header").first().getByRole("button", { name: L.start, exact: true }).tap();
  await page.locator("[data-utterance] .caption-solo").first().waitFor({ timeout: 30_000 });

  await page.locator('[data-answer-sheet="folded"]').getByRole("button", { name: L.answers }).tap();
  const sheet = page.locator('[data-answer-sheet="open"]');
  const ask = sheet.getByRole("textbox", { name: L.ask });
  const send = sheet.getByRole("button", { name: L.send, exact: true });
  const list = sheet.getByRole("region", { name: "Answers", exact: true }).locator(":scope > .overflow-y-auto");
  await ask.focus();
  await ask.fill("What should we do next?");

  const checkKeyboardLayout = async (mode, expectedHeight) => {
    await page.waitForFunction((expected) => {
      const { offsetTop, height } = visualViewport;
      const sheetEl = document.querySelector('[data-answer-sheet="open"]');
      const sheet = sheetEl.getBoundingClientRect();
      return Math.abs(height - expected) <= 1 && sheetEl.getAnimations().length === 0 && sheet.bottom <= offsetTop + height + 1;
    }, expectedHeight);
    const layout = await ask.evaluate((el) => {
      const bar = document.querySelector('header[data-bar="stacked"]').getBoundingClientRect();
      const sheet = el.closest("[data-answer-sheet]").getBoundingClientRect();
      const input = el.getBoundingClientRect();
      const { offsetTop, offsetLeft, height, width } = visualViewport;
      const x = input.x + input.width / 2;
      const y = input.y + input.height / 2;
      const caption = [...document.querySelectorAll("[data-utterance] .caption-solo")].some((line) => {
        const scroller = line.closest(".overflow-y-auto").getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(line);
        return [...text.getClientRects()].some((box) => {
          const top = Math.max(box.top, scroller.top, bar.bottom, offsetTop);
          const bottom = Math.min(box.bottom, scroller.bottom, sheet.top, offsetTop + height);
          return bottom - top >= 16 && line.contains(document.elementFromPoint(box.left + box.width / 2, (top + bottom) / 2));
        });
      });
      return {
        focused: document.activeElement === el,
        inView: input.left >= offsetLeft && input.right <= offsetLeft + width + 1 &&
          input.top >= offsetTop && input.bottom <= offsetTop + height + 1,
        uncovered: el === document.elementFromPoint(x, y),
        belowBar: input.top >= bar.bottom && sheet.top >= bar.bottom,
        caption,
      };
    });
    assert.deepEqual(layout, { focused: true, inView: true, uncovered: true, belowBar: true, caption: true }, mode);
    assert.equal(await ask.inputValue(), "What should we do next?");
    assert.ok(await send.isEnabled(), `${mode}: the question can be sent`);
    assert.ok(await send.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const { offsetTop, height } = visualViewport;
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.top >= offsetTop && box.bottom <= offsetTop + height + 1 && el.contains(hit);
    }), `${mode}: Send is visible and uncovered`);
    assert.ok(await list.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const { offsetTop, height } = visualViewport;
      const visible = Math.min(box.bottom, offsetTop + height) - Math.max(box.top, offsetTop);
      el.scrollTop = 40;
      return visible >= 16 && el.scrollHeight > el.clientHeight && el.scrollTop > 0;
    }), `${mode}: the answers still have visible space to scroll`);
    await fits(page, mode);
    await apart(page, mode);
  };

  // Some phone browsers shrink only the visual viewport with the keyboard up.
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, value: 430 });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  assert.equal(await page.evaluate(() => innerHeight), 844);
  await checkKeyboardLayout("390×430 visual viewport", 430);

  // Shrink the layout viewport itself, leaving even less room above the keyboard.
  await page.evaluate(() => { delete visualViewport.height; });
  await page.setViewportSize({ width: 390, height: 420 });
  await checkKeyboardLayout("390×420 layout viewport", 420);
  await shot(page, "390x420-en-keyboard");
  await ask.blur();
  await page.getByRole("textbox", { name: "Type a line said in the meeting" }).waitFor();
  assert.deepEqual(errors, []);
});
