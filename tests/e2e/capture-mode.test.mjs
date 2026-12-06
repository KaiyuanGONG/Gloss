import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: browser ? false : "no browser could be started", timeout: 60_000 };
test.after(cleanup);

async function meeting(t, settings = {}, extraFiles = {}) {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    sttEngine: "cloud", checkpoints: false, autoMinutes: false, meetingLang: "en", targetLang: "en", ...settings,
  }, { extraFiles });
  const app = await openApp(browser, gloss.url);
  t.after(async () => { await app.close(); await gloss.stop(); });
  return { page: app.page, provider, gloss };
}

const listen = (page) => page.locator("header").getByRole("button", { name: "开始聆听" }).click();
const share = (page) => page.locator("header").getByRole("button", { name: "共享画面", exact: true });
const captions = (page) => page.locator("[data-utterance]");

async function instrumentMedia(page) {
  await page.evaluate(() => {
    window.mediaCalls = { mic: 0, display: 0 };
    const mic = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (...args) => { window.mediaCalls.mic++; return mic(...args); };
    navigator.mediaDevices.getDisplayMedia = () => {
      window.mediaCalls.display++;
      throw new DOMException("Cancelled", "NotAllowedError");
    };
  });
}

function countScreenRequests(page) {
  const counts = { ocr: 0, image: 0 };
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    // The status bar can probe OCR capabilities without sending a frame.
    if (path === "/api/screens/inspect") counts.ocr++;
    if (path === "/api/screens") counts.image++;
  });
  return counts;
}

test("An in-person meeting after a saved online setup only opens the microphone", options, async (t) => {
  const { page, provider, gloss } = await meeting(t, {}, {
    "session.json": { source: "both", screenOn: true, crop: { x: 0, y: 0, w: 0.5, h: 0.5 }, utterances: [], answers: [], screens: [] },
  });
  const readScreen = page.getByRole("switch", { name: "读共享画面" });
  assert.equal(await readScreen.isChecked(), false, "restoring an old setup must not resume screen reading");
  await page.getByRole("radio", { name: "线下会议" }).click();
  assert.equal(await readScreen.count(), 0);
  assert.equal(await page.getByLabel("添加单张图片").count(), 1);
  assert.equal(await share(page).count(), 0);
  const setup = page.locator("section").filter({ has: page.getByRole("heading", { name: "Gloss 帮到什么程度" }) });
  assert.equal(await setup.getByRole("radio", { name: "别人的每个问题都给回答" }).isVisible(), true);
  const counts = countScreenRequests(page);
  await instrumentMedia(page);
  await listen(page);
  await captions(page).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.mediaCalls), { mic: 1, display: 0 });
  assert.deepEqual(counts, { ocr: 0, image: 0 });
  assert.equal(provider.to("/chat/completions").length, 0);
  const saved = await gloss.api("/api/session");
  assert.equal(saved.source, "mic");
  assert.equal(saved.crop, null);
});

test("In-person keeps photo input and hides screen sharing throughout setup and the meeting; switching back to online restores them", options, async (t) => {
  const { page } = await meeting(t);
  const picture = page.getByLabel("添加单张图片");
  const readScreen = page.getByRole("switch", { name: "读共享画面" });
  await page.setViewportSize({ width: 1680, height: 900 });
  await page.locator("header").getByRole("button", { name: "设置" }).click();
  const settings = page.getByRole("dialog");
  await settings.locator("aside").getByRole("button", { name: "高级" }).click();
  await settings.locator("[data-fold='screen'] > button").click();
  assert.ok(await settings.getByRole("switch", { name: "宽屏读屏时展开画面栏" }).isChecked());
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  const screens = page.getByRole("region", { name: "屏幕画面" });
  assert.equal(await screens.count(), 0);
  assert.equal(await readScreen.count(), 0);
  assert.equal(await share(page).count(), 0);
  await page.getByRole("radio", { name: "线上会议" }).click();
  await page.getByRole("switch", { name: "也收我的麦克风" }).uncheck();
  await page.getByRole("switch", { name: "读共享画面" }).check();
  assert.equal(await screens.isVisible(), true);
  assert.equal(await readScreen.isChecked(), true);
  assert.equal(await picture.count(), 1);
  assert.equal(await share(page).getAttribute("aria-pressed"), "true");
  await page.getByRole("radio", { name: "线下会议" }).click();
  assert.equal(await screens.count(), 0);
  assert.equal(await picture.count(), 1);
  assert.equal(await share(page).count(), 0);
  const sessionButton = page.locator("header").getByRole("button", { name: /麦克风/ });
  await sessionButton.click();
  const popover = page.getByRole("dialog", { name: "会话设置" });
  assert.equal(await popover.getByRole("radio", { name: "线下会议" }).isChecked(), true);
  assert.equal(await popover.getByLabel("读共享画面").count(), 0);
  await page.keyboard.press("Escape");
  await instrumentMedia(page);
  await listen(page);
  await captions(page).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.mediaCalls), { mic: 1, display: 0 });
  assert.equal(await share(page).count(), 0);
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("menuitem", { name: /全部画面/ }).click();
  await page.getByRole("heading", { name: "全部画面" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /共享屏幕/ }).count(), 0);
});

async function mockComputerAudio(page) {
  await page.evaluate(() => {
    window.displayCalls = 0;
    navigator.mediaDevices.getDisplayMedia = async (constraints) => {
      window.displayCalls++;
      const canvas = document.createElement("canvas");
      canvas.getContext("2d").fillRect(0, 0, 16, 16);
      const stream = canvas.captureStream(1);
      window.onlineVideo = stream.getVideoTracks()[0];
      if (constraints.audio) {
        const wav = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.addTrack(wav.getAudioTracks()[0]);
      }
      return stream;
    };
  });
}

test("Online audio still gets computer sound from the share picker with its video disabled", options, async (t) => {
  const { page } = await meeting(t);
  const counts = countScreenRequests(page);
  await mockComputerAudio(page);
  await page.getByRole("radio", { name: "线上会议" }).click();
  await page.getByRole("switch", { name: "也收我的麦克风" }).uncheck();
  await listen(page);
  await captions(page).first().waitFor();
  assert.deepEqual(await page.evaluate(() => [window.displayCalls, window.onlineVideo.enabled]), [1, false]);
  assert.deepEqual(counts, { ocr: 0, image: 0 });
});

test("Online audio can add a single picture without turning on screen reading", options, async (t) => {
  const { page } = await meeting(t, { screenMode: "image" });
  await mockComputerAudio(page);
  await page.getByRole("radio", { name: "线上会议" }).click();
  await page.getByRole("switch", { name: "也收我的麦克风" }).uncheck();
  const counts = countScreenRequests(page);
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 200;
    const g = canvas.getContext("2d");
    g.fillStyle = "white"; g.fillRect(0, 0, 400, 200);
    g.fillStyle = "black"; g.fillText("Meeting note", 10, 35);
    return canvas.toDataURL().split(",")[1];
  });
  const done = page.waitForResponse((r) => r.url().endsWith("/api/screens") && r.request().method() === "POST");
  await page.getByLabel("添加单张图片").setInputFiles({ name: "note.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await (await done).finished();
  await listen(page);
  await captions(page).first().waitFor();
  assert.deepEqual(counts, { image: 1, ocr: 0 });
  assert.deepEqual(await page.evaluate(() => [window.displayCalls, window.onlineVideo.enabled]), [1, false]);
  assert.equal(await share(page).getAttribute("aria-pressed"), "false");
});

test("Stopping screen reading aborts active slides, discards the queue and keeps listening", options, async (t) => {
  const { page, gloss, provider } = await meeting(t, { screenMode: "image" });
  const spoken = "The audio continued after screen sharing stopped.";
  provider.transcribe = () => ({ json: { text: spoken } });
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640; canvas.height = 360;
    const g = canvas.getContext("2d");
    let slide = 0;
    function draw() {
      g.fillStyle = ["#101010", "#f2f2f2", "#888888"][slide];
      g.fillRect(0, 0, 640, 360);
      g.fillStyle = slide === 1 ? "black" : "white";
      g.font = "48px sans-serif"; g.fillText("Slide " + slide, 25, 100);
    }
    window.nextSlide = () => { slide++; draw(); };
    draw();
    setInterval(draw, 100);
    navigator.mediaDevices.getDisplayMedia = async () => {
      const stream = canvas.captureStream(6);
      const context = new AudioContext();
      await context.resume();
      const destination = context.createMediaStreamDestination();
      stream.addTrack(destination.stream.getAudioTracks()[0]);
      window.sharedStream = stream;
      // Silence until the test explicitly supplies a segment after stopping the video.
      window.playTestSpeech = () => {
        const tone = context.createOscillator();
        const envelope = context.createGain();
        tone.frequency.value = 230;
        const start = context.currentTime + 0.05;
        envelope.gain.setValueAtTime(0, start);
        envelope.gain.linearRampToValueAtTime(0.25, start + 0.1);
        envelope.gain.linearRampToValueAtTime(0, start + 1.1);
        tone.connect(envelope).connect(destination);
        tone.start(start);
        tone.stop(start + 1.1);
      };
      return stream;
    };

    // Hold the browser's response to each real HTTP request until the watcher
    // is stopped. A third pending card must never reach fetch.
    window.slideRequests = 0;
    window.abortedSlides = 0;
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (url !== "/api/screens" || init?.method !== "POST") return nativeFetch(url, init);
      window.slideRequests++;
      const response = await nativeFetch(url, init);
      await new Promise((resolve) => {
        const onAbort = () => { window.abortedSlides++; resolve(); };
        if (init.signal.aborted) onAbort();
        else init.signal.addEventListener("abort", onAbort, { once: true });
      });
      return response;
    };
  });
  await page.getByRole("radio", { name: "线上会议" }).click();
  await page.getByRole("switch", { name: "也收我的麦克风" }).uncheck();
  await page.getByRole("switch", { name: "读共享画面" }).check();
  await listen(page);
  await page.getByRole("button", { name: "读整个画面" }).click();
  await page.waitForFunction(() => window.slideRequests === 1);
  await page.evaluate(() => window.nextSlide());
  await page.waitForFunction(() => window.slideRequests === 2);
  await page.evaluate(() => window.nextSlide());
  await page.waitForFunction(async () => ((await (await fetch("/api/session")).json())?.screens ?? []).length >= 3);
  await share(page).click();
  await page.waitForFunction(() => window.abortedSlides === 2);
  const trackState = await page.evaluate(() => {
    const [audio] = window.sharedStream.getAudioTracks();
    const [video] = window.sharedStream.getVideoTracks();
    return { audio: audio.readyState, audioEnabled: audio.enabled, videoEnabled: video.enabled };
  });
  assert.deepEqual(trackState, { audio: "live", audioEnabled: true, videoEnabled: false });
  assert.equal(provider.to("/audio/transcriptions").length, 0);
  const [transcription] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/transcribe") && response.request().method() === "POST"),
    page.evaluate(() => window.playTestSpeech()),
  ]);
  assert.equal(transcription.status(), 200);
  await captions(page).filter({ hasText: spoken }).waitFor();
  assert.equal(provider.to("/audio/transcriptions").length, 1);
  assert.equal(await page.evaluate(() => window.slideRequests), 2);
  assert.equal(await share(page).getAttribute("aria-pressed"), "false");
  assert.equal((await gloss.api("/api/session")).screens.length, 0);
});
