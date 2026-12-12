import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const options = { skip: !browser && "no browser could be started", timeout: 60_000 };
test.after(cleanup);

// Synthetic remote audio and slides are emitted on demand through normal media
// tracks. The renderer and its separate popup run as they do on the desktop.
function installDesktopFixture(uiLang = "zh") {
  localStorage.setItem("gloss-appearance", JSON.stringify({ theme: "light", uiLang }));
  const NativeWorklet = window.AudioWorkletNode;
  window.fixtureSamples = 0;
  window.AudioWorkletNode = class extends NativeWorklet {
    constructor(context, name, ...args) {
      super(context, name, ...args);
      if (name === "pcm-capture") this.port.addEventListener("message", ({ data }) => {
        if (data instanceof Float32Array) window.fixtureSamples += data.length;
      });
    }
  };
  const stateListeners = new Set();
  window.fixtureCompactLocked = false;
  window.fixtureEmitFloatingState = (locked) => {
    window.fixtureCompactLocked = !!locked;
    for (const listener of stateListeners) listener({ compactHeightLocked: window.fixtureCompactLocked });
  };
  window.glossNative = {
    captureProtected: true,
    async setClickThrough(on) {
      window.fixtureClickThrough = on && !window.fixtureKeyConflict;
      return window.fixtureClickThrough;
    },
    onFloatingMouseRestored(handler) {
      window.fixtureRestoreMouse = () => { window.fixtureClickThrough = false; handler(); };
      return () => { delete window.fixtureRestoreMouse; };
    },
    setFloatingLayout(layout, height) { void window.resizeFixturePopup(layout, height); },
    unlockFloatingHeight() {
      void window.unlockFixturePopup();
      window.fixtureEmitFloatingState(false);
    },
    onFloatingState(handler) {
      stateListeners.add(handler);
      return () => stateListeners.delete(handler);
    },
    async getFloatingState() {
      return { compactHeightLocked: window.fixtureCompactLocked };
    },
    setFloatingOpacity(value) { window.fixtureOpacity = value; },
  };
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const pen = canvas.getContext("2d");
    let slide = 1;
    function draw() {
      pen.fillStyle = slide === 1 ? "#191919" : "#f1f1f1";
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.fillStyle = slide === 1 ? "#fafafa" : "#101010";
      pen.font = "56px sans-serif";
      pen.fillText("Slide " + slide, 32, 110);
    }
    draw();
    window.fixtureNextSlide = () => { slide++; draw(); };
    const stream = canvas.captureStream(6);
    const repaint = setInterval(draw, 120);
    const audio = new AudioContext();
    await audio.resume();
    const destination = audio.createMediaStreamDestination();
    // Keep the virtual remote audio track running before anyone speaks, as an
    // open meeting call would. The marker is below the detector's noise floor.
    const marker = audio.createOscillator(), quiet = audio.createGain();
    quiet.gain.value = 0.00001;
    marker.connect(quiet).connect(destination);
    marker.start();
    stream.addTrack(destination.stream.getAudioTracks()[0]);
    window.fixtureSpeak = frequency => {
      const tone = audio.createOscillator(), envelope = audio.createGain();
      const start = audio.currentTime + 0.05;
      tone.frequency.value = frequency;
      envelope.gain.setValueAtTime(0, start);
      envelope.gain.linearRampToValueAtTime(0.25, start + 0.1);
      envelope.gain.linearRampToValueAtTime(0, start + 1.1);
      tone.connect(envelope).connect(destination);
      tone.start(start);
      tone.stop(start + 1.1);
    };
    window.addEventListener("pagehide", () => { clearInterval(repaint); void audio.close(); }, { once: true });
    return stream;
  };
}

async function desktopMeeting(t, scene = "general", session = {}, clockTime, expirySeconds, uiLang = "zh") {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    scene, sttEngine: "cloud", translateMode: "full", meetingLang: "en", targetLang: "zh",
    screenMode: "image", checkpoints: false, autoMinutes: false,
  }, { extraFiles: { "session.json": {
    source: "tab", qaMode: scene === "interview", utterances: [], answers: [], screens: [], ...session,
  } } });
  const viewport = { width: 1366, height: 768 };
  const context = await browser.newContext({
    viewport, screen: viewport, locale: uiLang === "en" ? "en-US" : "zh-CN", permissions: ["microphone"],
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/145.0.0.0 Electron/45.0 Safari/537.36",
  });
  context.setDefaultTimeout(12_000);
  t.after(async () => { await context.close(); await gloss.stop(); });
  // Playwright's setViewportSize also changes the emulated screen. A native
  // window resize keeps the physical display (used to cap the compact height).
  let popup, requestedSize;
  const floatingState = {
    layout: "compact",
    full: { width: 500, height: 640 },
    compact: { width: 500, height: 154, locked: false },
  };
  await context.exposeBinding("resizeFixturePopup", async (_source, layout, height) => {
    const switching = floatingState.layout !== layout;
    floatingState.layout = layout;
    if (layout === "compact" && floatingState.compact.locked && !switching) return;
    const width = layout === "full" ? floatingState.full.width : floatingState.compact.width;
    const nextHeight = layout === "full"
      ? floatingState.full.height
      : (floatingState.compact.locked ? floatingState.compact.height : height);
    requestedSize = { width, height: nextHeight };
    if (popup && !popup.isClosed()) await popup.setViewportSize(requestedSize);
  });
  await context.exposeBinding("unlockFixturePopup", async () => {
    floatingState.compact.locked = false;
  });
  await context.addInitScript(() => {
    Object.defineProperty(screen, "availHeight", { configurable: true, get: () => 768 });
  });
  await context.addInitScript(installDesktopFixture, uiLang);
  if (expirySeconds !== undefined)
    await context.addInitScript(value => localStorage.setItem("gloss-floating-question-seconds", String(value)), expirySeconds);
  const page = await context.newPage();
  if (clockTime) {
    // Keep browser setup and mouse interactions out of the expiry budget.
    await page.clock.install({ time: new Date(clockTime - 60_000) });
    await page.clock.pauseAt(new Date(clockTime));
  }
  page.once("popup", opened => {
    popup = opened;
    if (requestedSize) void opened.setViewportSize(requestedSize);
  });
  await page.goto(gloss.url, { waitUntil: "networkidle" });
  assert.deepEqual(await page.evaluate(() => [screen.width, screen.height]), [1366, 768]);
  let open = page.locator("header").getByRole("button", { name: uiLang === "en" ? /^Floating window/ : /^悬浮窗/ });
  if (!await open.count()) {
    await page.locator("header").getByRole("button", { name: uiLang === "en" ? "More" : "更多" }).click();
    open = page.getByRole("menuitem", { name: uiLang === "en" ? /^Floating window/ : /^悬浮窗/ });
  }
  const [floating] = await Promise.all([
    page.waitForEvent("popup"),
    open.click(),
  ]);
  await floating.locator('[data-floating-layout="compact"]').waitFor();
  const manualResize = async (width, height) => {
    if (floatingState.layout === "compact") {
      floatingState.compact.width = width;
      floatingState.compact.height = height;
      floatingState.compact.locked = true;
      await page.evaluate((locked) => window.fixtureEmitFloatingState(locked), true);
    } else {
      floatingState.full.width = width;
      floatingState.full.height = height;
    }
    requestedSize = { width, height };
    if (popup && !popup.isClosed()) await popup.setViewportSize(requestedSize);
  };
  return { page, floating, provider, manualResize };
}

async function startListening(page) {
  const header = page.locator("header");
  await header.getByRole("button", { name: "开始聆听" }).click();
  await header.getByText("聆听中", { exact: true }).waitFor();
}

function eventStream(text) {
  return {
    contentType: "text/event-stream",
    body: [{ type: "delta", delta: text }, { type: "done", model: "fixture", totalMs: 1 }]
      .map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
  };
}

// Each utterance has its own pitch. A speculative clip and its confirmed audio
// should identify the same line, whatever order the provider receives them in.
function fixtureLineIndex(body) {
  const wav = Buffer.from(body.input_audio.data, "base64");
  const rate = wav.readUInt32LE(24);
  const samples = (wav.length - 44) / 2;
  let first = -1, last = -1, crossings = 0;
  for (let i = 0; i < samples; i++) {
    if (Math.abs(wav.readInt16LE(44 + 2 * i)) > 200) {
      if (first < 0) first = i;
      last = i;
    }
  }
  assert.ok(last > first, "the submitted fixture clip must contain a voiced tone");
  for (let i = first + 1; i <= last; i++) {
    if (wav.readInt16LE(44 + 2 * (i - 1)) <= 0 && wav.readInt16LE(44 + 2 * i) > 0) crossings++;
  }
  const hz = crossings * rate / (last - first);
  const index = Math.round((hz - 230) / 120);
  assert.ok(index >= 0 && index < 4 && Math.abs(hz - (230 + 120 * index)) < 45, "unexpected fixture pitch: " + hz);
  return index;
}

test("On one screen the desktop popup switches between full and compact, shows the current caption and answers the current interview question", options, async t => {
  const { page, floating, provider } = await desktopMeeting(t, "interview");
  assert.ok(await page.getByText("在 Gloss 的共享选择器中选择会议窗口。Windows 桌面版可同时收录电脑声音（任意软件系统音频）。").isVisible());
  await floating.getByRole("button", { name: "切换到完整视图" }).click();
  await floating.locator('[data-floating-layout="full"]').waitFor();
  await floating.getByRole("textbox", { name: "向 Gloss 提问" }).waitFor();
  await floating.getByRole("button", { name: "切换到紧凑视图" }).click();
  await floating.locator('[data-floating-layout="compact"]').waitFor();
  await floating.waitForFunction(() => window.innerWidth === 500 && window.innerHeight < 768 / 2);
  await floating.getByRole("button", { name: /透明度.*100/ }).click();
  assert.equal(await page.evaluate(() => window.fixtureOpacity), 0.85);

  const lines = [
    "Our team is hiring.", "We can start the pilot next week.",
    "How do you plan a release?", "How would you measure success?",
  ];
  provider.transcribe = (_, body) => ({ json: { text: lines[fixtureLineIndex(body)] } });
  const speak = index => page.evaluate(i => window.fixtureSpeak(230 + 120 * i), index);
  const oldRequested = Promise.withResolvers(), releaseOld = Promise.withResolvers();
  const oldReply = "I start with a release checklist.";
  const newReply = "I would measure the completion rate.";
  await page.route("**/api/ask", async route => {
    const question = route.request().postDataJSON().question;
    if (question === lines[2]) {
      oldRequested.resolve();
      await releaseOld.promise;
    }
    const spoken = question === lines[2] ? oldReply : newReply;
    await route.fulfill(eventStream("---REPLY---\n" + spoken + " I would check the details later.\n---NOTES---\n- A private outline.")).catch(() => {});
  });
  try {
    await startListening(page);
    await page.waitForFunction(() => window.fixtureSamples >= 16000);
    const caption = floating.locator("[data-compact-caption]");
    const finalRows = page.locator("[data-utterance]");
    for (const [index, line] of lines.slice(0, 2).entries()) {
      await speak(index);
      await caption.getByText(line, { exact: true }).waitFor();
      await caption.getByText("我们可以下周开始试点。", { exact: true }).waitFor();
      // The popup can show a draft before the audio segment ends. Wait for the
      // committed transcript row so the next tone starts a separate utterance.
      await finalRows.nth(index).getByText(line, { exact: true }).waitFor();
    }
    assert.doesNotMatch(await caption.innerText(), /Our team is hiring/);
    const display = page.getByRole("radiogroup", { name: "字幕显示" });
    await display.getByRole("radio", { name: "译文", exact: true }).click();
    await caption.getByText(lines[1], { exact: true }).waitFor({ state: "hidden" });
    assert.ok(await caption.getByText("我们可以下周开始试点。", { exact: true }).isVisible());
    const question = floating.locator("[data-compact-question]");
    await speak(2);
    await question.filter({ hasText: lines[2] }).waitFor();
    await finalRows.nth(2).waitFor();
    await oldRequested.promise;
    await speak(3);
    await question.filter({ hasText: lines[3] }).waitFor();
    await finalRows.nth(3).waitFor();
    const reply = floating.locator("[data-compact-reply]");
    await reply.filter({ hasText: newReply }).waitFor();
    assert.doesNotMatch((await reply.allInnerTexts()).join(" "), /check the details|private outline|---/);
    releaseOld.resolve();
    await page.locator("[data-answer]").filter({ hasText: oldReply }).waitFor();
    assert.deepEqual(await question.allTextContents(), lines.slice(2));
    assert.deepEqual(await reply.allTextContents(), [oldReply, newReply]);
    assert.ok(await caption.getByText("我们可以下周开始试点。", { exact: true }).isVisible());
    await floating.getByRole("button", { name: "切换到完整视图" }).click();
    const full = floating.locator('[data-floating-layout="full"]');
    assert.deepEqual(await full.locator("[data-compact-question]").allTextContents(), lines.slice(2));
    await full.locator("[data-floating-captions] li").filter({ hasText: lines[3] }).waitFor();
  } finally { releaseOld.resolve(); }
});

test("Older questions expand and a pinned question stays while the completed answer expires", options, async t => {
  const at = Date.now();
  const utterances = ["How would you", "plan the release?", "How would you test it?", "What would it cost?"].map((en, i) => ({
    id: "utt_qa_clock_" + i, status: "final", spk: "A", isQuestion: true, speaker: "them", channel: "system",
    at: at - 2400 + 500 * i, en, zh: "测试字幕", lang: "en", tl: "zh",
  }));
  const answers = utterances.slice(1).reverse().map(u => ({
    id: "ans_qa_clock_" + u.id.slice(-1), at, completedAt: at, mode: "reply", status: "ready", utteranceId: u.id,
    question: u.en, raw: "---REPLY---\nMy answer.", sources: [],
  }));
  const { page, floating } = await desktopMeeting(t, "interview", { utterances, answers }, at + 1000);
  const questions = floating.locator("[data-floating-question]");
  const older = floating.getByRole("button", { name: "还有 1 题", expanded: false });
  await older.waitFor();
  assert.equal(await questions.count(), 2);
  await older.click();
  await questions.getByText("How would you plan the release?", { exact: true }).waitFor();
  await floating.getByRole("button", { name: "还有 1 题", expanded: true }).click();
  await older.waitFor();
  const pinnedQuestion = questions.filter({ hasText: "How would you test it?" });
  await pinnedQuestion.getByRole("button", { name: "固定此题", pressed: false }).click();
  await pinnedQuestion.getByRole("button", { name: "固定此题", pressed: true }).waitFor();
  await floating.mouse.move(1, 1);
  await page.clock.fastForward(31_000);
  await questions.getByText("What would it cost?", { exact: true }).waitFor({ state: "hidden" });
  assert.deepEqual(await floating.locator("[data-compact-question]").allTextContents(), ["How would you test it?"]);
  assert.ok(await floating.locator("[data-compact-caption]").isVisible());
});

for (const seconds of [15, 60, 0]) {
  test("Floating card timeout and held interactions at " + seconds + " seconds", options, async t => {
    const at = Date.now(), question = "Who owns the pilot?";
    const utterances = [{ id: "utt_qa_timed", at, en: question, zh: "谁负责试点？", lang: "en", tl: "zh",
      isQuestion: true, status: "final", spk: "A", speaker: "them", channel: "system" }];
    const answers = [{ id: "ans_qa_timed", at, completedAt: at, mode: "reply", status: "ready", utteranceId: utterances[0].id,
      question, raw: "---REPLY---\nAlex owns it.", sources: [] }];
    const { page, floating } = await desktopMeeting(t, "interview", { utterances, answers }, at + 100, seconds);
    const card = floating.locator("[data-floating-question]");
    await card.waitFor();
    if (seconds === 15) await card.hover();
    if (seconds === 60) await card.getByRole("button", { name: "固定此题" }).focus();
    await page.clock.fastForward((seconds || 120) * 1000 + 1000);
    assert.ok(await card.isVisible());
    if (seconds === 0) return;
    if (seconds === 60) await card.getByRole("button", { name: "固定此题" }).blur();
    await floating.mouse.move(1, 1);
    await page.clock.fastForward((seconds - 5) * 1000);
    assert.ok(await card.isVisible());
    await page.clock.fastForward(6000);
    await card.waitFor({ state: "detached" });
    assert.ok(await floating.locator("[data-compact-caption]").isVisible());
  });
}

test("A slide thumbnail expands on demand and keeps its summary in place through a page change", options, async t => {
  const { page, floating } = await desktopMeeting(t);
  let captures = 0;
  let slideText = "Project Alpha 15";
  await page.route("**/api/screens/inspect", route => route.fulfill({ json: { text: slideText, boxes: [] } }));
  await page.route("**/api/screens", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const n = ++captures;
    await route.fulfill(eventStream("TITLE: 投影片 " + n + "\nSUMMARY: 本页小结 " + n + "\n- 要点 " + n));
  });
  assert.equal(await floating.locator("[data-compact-screen]").count(), 0);
  await page.getByRole("radio", { name: "线上会议" }).click();
  await page.getByRole("switch", { name: "也收我的麦克风" }).uncheck();
  await page.getByRole("switch", { name: "读共享画面" }).check();
  await startListening(page);
  await page.getByRole("button", { name: "读整个画面" }).click();
  const card = floating.locator("[data-compact-screen]");
  await card.filter({ hasText: "投影片 1" }).waitFor();
  await floating.waitForFunction(() => {
    const image = document.querySelector("[data-compact-screen] img");
    return image?.complete && image.naturalWidth > 0;
  });
  const toggle = floating.locator("[data-compact-screen-toggle]");
  await toggle.click();
  await card.getByText("本页小结 1", { exact: true }).waitFor();
  assert.equal(captures, 1, "opening a recognized page must not request another model description");
  slideText = "Project Beta 42";
  await page.evaluate(() => window.fixtureNextSlide());
  await card.getByRole("button", { name: "查看新画面" }).waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.ok(await card.getByText("本页小结 1", { exact: true }).isVisible());
  await toggle.click();
  await card.filter({ hasText: "投影片 2" }).waitFor();
  await toggle.click();
  await card.getByText("本页小结 2", { exact: true }).waitFor();
  await page.locator("header").getByRole("button", { name: "共享画面", exact: true }).click();
  await card.waitFor({ state: "hidden" });
});

test("Compact floating window allows free height resize with internal scrolling and resets to auto height", options, async t => {
  const utterances = [{
    id: "utt_free_resize",
    status: "final",
    spk: "A",
    speaker: "them",
    channel: "system",
    at: Date.now(),
    en: Array(25).fill("Long caption segment for testing free compact height stretching and internal scrolling.").join(" "),
    zh: Array(25).fill("这是一段用于测试紧凑悬浮窗自由拉伸高度以及内容区内部滚动的长字幕译文。").join(""),
    lang: "en",
    tl: "zh",
  }];
  const { page, floating, manualResize } = await desktopMeeting(t, "general", { utterances });
  const compactRoot = floating.locator('[data-floating-layout="compact"]');
  const resetBtn = floating.locator("[data-floating-reset-height]");
  assert.equal(await resetBtn.count(), 0);
  assert.equal(await compactRoot.getAttribute("data-compact-height-locked"), null);
  const limit = await floating.locator("[data-compact-content]").evaluate(
    node => node.style.getPropertyValue("--floating-limit"),
  );
  assert.equal(limit, "768px");

  // Stretch past the old 0.8 * availHeight (614px) cap.
  await manualResize(500, 680);
  await floating.locator('[data-compact-height-locked]').waitFor();
  await floating.waitForFunction(() => window.innerHeight === 680);
  await resetBtn.waitFor();
  const stretchedBox = await compactRoot.boundingBox();
  assert.equal(Math.round(stretchedBox.height), 680);
  assert.equal(
    await floating.locator(".caption-source").evaluate(node => getComputedStyle(node).maxHeight),
    "none",
  );
  assert.equal(
    await floating.locator(".caption-target").evaluate(node => getComputedStyle(node).maxHeight),
    "none",
  );

  // Caption updates and layout round-trips preserve the locked compact height.
  const display = page.getByRole("radiogroup", { name: "字幕显示" });
  await display.getByRole("radio", { name: "译文", exact: true }).click();
  await floating.locator(".caption-source").waitFor({ state: "hidden" });
  assert.equal(await floating.evaluate(() => window.innerHeight), 680);
  await display.getByRole("radio", { name: "双语", exact: true }).click();
  await floating.locator(".caption-source").waitFor();

  await floating.getByRole("button", { name: "切换到完整视图" }).click();
  await floating.locator('[data-floating-layout="full"]').waitFor();
  await floating.waitForFunction(() => window.innerHeight === 640);
  await floating.getByRole("button", { name: "切换到紧凑视图" }).click();
  await floating.locator('[data-floating-layout="compact"]').waitFor();
  await floating.waitForFunction(() => window.innerHeight === 680);

  // Shrinking below content height scrolls inside [data-compact-body] while keeping header visible.
  await manualResize(500, 150);
  await floating.waitForFunction(() => window.innerHeight === 150);
  const scrollMetrics = await floating.locator("[data-compact-body]").evaluate(
    node => ({ scrollHeight: node.scrollHeight, clientHeight: node.clientHeight }),
  );
  assert.ok(scrollMetrics.scrollHeight > scrollMetrics.clientHeight, "locked compact body should scroll internally");
  assert.ok(await floating.locator("header").isVisible());

  // Reset restores auto height and the max-h-24 caption clamp.
  await resetBtn.click();
  await floating.waitForFunction(() => !document.querySelector("[data-floating-reset-height]"));
  assert.equal(await compactRoot.getAttribute("data-compact-height-locked"), null);
  await floating.waitForFunction(() => window.innerHeight > 150);
  assert.equal(
    await floating.locator(".caption-source").evaluate(node => getComputedStyle(node).maxHeight),
    "96px",
  );
});

test("Click-through banner displays Ctrl+Alt+Shift+T move/resize hint in Chinese and English", options, async t => {
  const zh = await desktopMeeting(t, "general", {}, undefined, undefined, "zh");
  await zh.floating.getByRole("button", { name: "鼠标穿透" }).click();
  const zhBanner = zh.floating.locator("[data-click-through-banner]");
  await zhBanner.waitFor();
  assert.match(await zhBanner.innerText(), /需要拖动或调整大小时按 Ctrl\+Alt\+Shift\+T 恢复操作/);
  await zh.page.getByRole("button", { name: "恢复鼠标操作", exact: true }).click();
  await zhBanner.waitFor({ state: "hidden" });
  assert.equal(await zh.page.evaluate(() => window.fixtureClickThrough), false);

  const en = await desktopMeeting(t, "general", {}, undefined, undefined, "en");
  await en.floating.getByRole("button", { name: "Click-through" }).click();
  const enBanner = en.floating.locator("[data-click-through-banner]");
  await enBanner.waitFor();
  const enText = await enBanner.innerText();
  assert.match(enText, /Ctrl\+Alt\+Shift\+T/);
  assert.match(enText, /moving or resizing/i);
  await en.page.evaluate(() => window.fixtureRestoreMouse());
  await enBanner.waitFor({ state: "hidden" });
  await en.page.getByRole("button", { name: "Restore interaction" }).waitFor({ state: "hidden" });
});

test("Click-through stays off when the interview overlay cannot register its escape shortcut", options, async t => {
  const { page, floating } = await desktopMeeting(t, "interview");
  await page.evaluate(() => { window.fixtureKeyConflict = true; });
  await page.getByRole("button", { name: "打开置顶悬浮窗" }).click();
  await page.getByText(/Ctrl\+Alt\+Shift\+T 被占用或不可用/).waitFor();
  assert.equal(await page.evaluate(() => window.fixtureClickThrough), false);
  assert.equal(await floating.locator("[data-click-through-banner]").count(), 0);
  await floating.getByRole("button", { name: "切换到完整视图" }).click();
  await floating.locator('[data-floating-layout="full"]').waitFor();
});
