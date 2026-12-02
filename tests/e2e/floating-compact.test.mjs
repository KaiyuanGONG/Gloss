import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const options = { skip: !browser && "no browser could be started", timeout: 60_000 };
test.after(cleanup);

// Synthetic remote audio and slides are emitted on demand through normal media
// tracks. The renderer and its separate popup run as they do on the desktop.
function installDesktopFixture() {
  localStorage.setItem("gloss-appearance", JSON.stringify({ theme: "light", uiLang: "zh" }));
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
  window.glossNative = {
    captureProtected: true,
    setClickThrough() {},
    setFloatingLayout(layout, height) { void window.resizeFixturePopup(layout, height); },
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

async function desktopMeeting(t, scene = "general") {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    scene, sttEngine: "cloud", translateMode: "full", meetingLang: "en", targetLang: "zh",
    screenMode: "image", checkpoints: false, autoMinutes: false,
  }, { extraFiles: { "session.json": {
    source: "tab", qaMode: scene === "interview", utterances: [], answers: [], screens: [],
  } } });
  const viewport = { width: 1366, height: 768 };
  const context = await browser.newContext({
    viewport, screen: viewport, locale: "zh-CN", permissions: ["microphone"],
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/145.0.0.0 Electron/45.0 Safari/537.36",
  });
  context.setDefaultTimeout(12_000);
  t.after(async () => { await context.close(); await gloss.stop(); });
  let popup;
  await context.exposeBinding("resizeFixturePopup", async (_source, layout, height) => {
    if (popup && !popup.isClosed()) await popup.setViewportSize({
      width: 420, height: layout === "full" ? 640 : height,
    });
  });
  await context.addInitScript(installDesktopFixture);
  const page = await context.newPage();
  page.once("popup", opened => { popup = opened; });
  await page.goto(gloss.url, { waitUntil: "networkidle" });
  assert.deepEqual(await page.evaluate(() => [screen.width, screen.height]), [1366, 768]);
  await page.locator("header").getByRole("button", { name: "更多" }).click();
  const [floating] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("menuitem", { name: /^悬浮窗/ }).click(),
  ]);
  await floating.locator('[data-floating-layout="compact"]').waitFor();
  return { page, floating, provider };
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
  await floating.getByRole("button", { name: "切换到完整视图" }).click();
  await floating.locator('[data-floating-layout="full"]').waitFor();
  await floating.getByRole("textbox", { name: "向 Gloss 提问" }).waitFor();
  await floating.getByRole("button", { name: "切换到紧凑视图" }).click();
  await floating.locator('[data-floating-layout="compact"]').waitFor();
  await floating.waitForFunction(() => window.innerWidth === 420 && window.innerHeight < 768 / 2);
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
    for (const [index, line] of lines.slice(0, 2).entries()) {
      await speak(index);
      await caption.getByText(line, { exact: true }).waitFor();
      await caption.getByText("我们可以下周开始试点。", { exact: true }).waitFor();
    }
    assert.doesNotMatch(await caption.innerText(), /Our team is hiring/);
    const display = page.getByRole("radiogroup", { name: "字幕显示" });
    await display.getByRole("radio", { name: "译文", exact: true }).click();
    await caption.getByText(lines[1], { exact: true }).waitFor({ state: "hidden" });
    assert.ok(await caption.getByText("我们可以下周开始试点。", { exact: true }).isVisible());
    const question = floating.locator("[data-compact-question]");
    await speak(2);
    await question.filter({ hasText: lines[2] }).waitFor();
    await oldRequested.promise;
    await speak(3);
    await question.filter({ hasText: lines[3] }).waitFor();
    const reply = floating.locator("[data-compact-reply]");
    await reply.filter({ hasText: newReply }).waitFor();
    assert.doesNotMatch(await reply.innerText(), /check the details|private outline|---/);
    releaseOld.resolve();
    await page.locator("[data-answer]").filter({ hasText: oldReply }).waitFor();
    assert.ok((await question.innerText()).includes(lines[3]));
    assert.ok((await reply.innerText()).includes(newReply));
  } finally { releaseOld.resolve(); }
});

test("A slide thumbnail expands on demand and keeps its summary in place through a page change", options, async t => {
  const { page, floating } = await desktopMeeting(t);
  let captures = 0;
  await page.route("**/api/screens", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const n = ++captures;
    await route.fulfill(eventStream("TITLE: 投影片 " + n + "\nSUMMARY: 本页小结 " + n + "\n- 要点 " + n));
  });
  assert.equal(await floating.locator("[data-compact-screen]").count(), 0);
  await page.getByRole("radio", { name: "线上 · 声音和画面" }).click();
  await startListening(page);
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
  await page.evaluate(() => window.fixtureNextSlide());
  await page.locator("[data-page-strip]").getByText(/投影片 2/).waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.ok(await card.getByText("本页小结 1", { exact: true }).isVisible());
  await toggle.click();
  await card.filter({ hasText: "投影片 2" }).waitFor();
  await toggle.click();
  await card.getByText("本页小结 2", { exact: true }).waitFor();
  await page.locator("header").getByRole("button", { name: "共享画面", exact: true }).click();
  await card.waitFor({ state: "hidden" });
});
