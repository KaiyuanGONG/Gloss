import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const options = { skip: !browser && "no browser could be started", timeout: 60_000 };
test.after(cleanup);

// Simulate the OS boundary only. The meeting, real MediaStreamTracks, PCM
// worklets, stop/restart logic and rendered status are the production code.
async function openMac(t, source, speechPipeline = "v2") {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    speechPipeline, sttPlan: "chunked", sttEngine: "cloud", translateMode: "off",
    meetingLang: "en", targetLang: "en", checkpoints: false, autoMinutes: false,
  }, { extraFiles: { "session.json": { source, utterances: [], answers: [], screens: [] } } });
  const context = await browser.newContext({
    locale: "en-US", viewport: { width: 1280, height: 800 },
    userAgent: "Mozilla/5.0 (Macintosh; Apple Silicon Mac OS X 14_2) Chrome/145.0.0.0 Electron/45.6.1 Safari/537.36",
  });
  t.after(async () => { await context.close(); await gloss.stop(); });
  context.setDefaultTimeout(12_000);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.hostname === "127.0.0.1" ? route.continue() : route.abort();
  });
  let draftWorkers = 0;
  // Exercise Vosk's failure fallback without any model download in CI.
  await context.route("**/asr-preview/draft-worker.js", route => {
    draftWorkers++;
    return route.fulfill({ contentType: "text/javascript",
      body: 'self.onmessage = e => { if (e.data.action === "load") self.postMessage({event:"error"}) }' });
  });
  await context.addInitScript(() => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "en" }));
    window.settings = [];
    window.glossNative = {
      platform: "darwin", captureProtected: false,
      getUnavailableShortcuts: async () => [],
      getMediaAccessStatus: async () => window.denyScreen ? "denied" : "granted",
      openMediaSettings: async kind => { window.settings.push(kind); return true; },
    };
    window.picks = [];
    window.mics = [];
    window.inputs = [];
    // Keep the synthetic sources independent of the test host's speaker.
    // Observe the application's own contexts without changing its options.
    const OriginalContext = window.AudioContext;
    window.captureClocks = [];
    window.AudioContext = class extends OriginalContext {
      constructor(...args) {
        super(...args);
        window.captureClocks.push({ rate: this.sampleRate, sink: this.sinkId?.type, hint: args[0]?.latencyHint });
      }
    };
    async function tone(volume) {
      const audio = new OriginalContext({ sinkId: { type: "none" }, latencyHint: 0.020 });
      await audio.resume();
      const sink = audio.createMediaStreamDestination();
      const gain = audio.createGain();
      gain.gain.value = volume;
      const sine = audio.createOscillator();
      sine.connect(gain).connect(sink);
      sine.start();
      window.inputs.push({ audio, sink, sine, gain });
      return sink.stream.getAudioTracks()[0];
    }
    navigator.mediaDevices.getUserMedia = async () => {
      if (window.denyMic) throw new DOMException("Denied", "NotAllowedError");
      const track = await tone(0);
      window.mics.push(track);
      return new MediaStream([track]);
    };
    navigator.mediaDevices.getDisplayMedia = async () => {
      if (window.denyScreen) throw new DOMException("Denied", "NotAllowedError");
      if (window.cancelPick) throw new DOMException("Cancelled", "NotAllowedError");
      const canvas = document.createElement("canvas");
      canvas.getContext("2d").fillRect(0, 0, 10, 10);
      const stream = canvas.captureStream(5);
      const audio = await tone(0.08);
      if (window.endAudio) audio.stop();
      stream.addTrack(audio);
      window.picks.push({ audio, video: stream.getVideoTracks()[0], canvas });
      if (window.delayPick) await new Promise(resolve => { window.finishPick = resolve; });
      return stream;
    };
  });
  const page = await context.newPage();
  await page.goto(gloss.url, { waitUntil: "networkidle" });
  const header = page.locator("header");
  return {
    page,
    draftWorkers: () => draftWorkers,
    start: () => header.getByRole("button", { name: "Start listening" }).click(),
    stop: () => header.getByRole("button", { name: "Pause listening" }).click(),
  };
}

for (const pipeline of ["v1", "v2"]) {
  test("Mac " + pipeline + " repairs an ended system track without losing the live mic or video", options, async t => {
    const { page, start, stop, draftWorkers } = await openMac(t, "both", pipeline);
    await page.evaluate(() => { window.endAudio = true; });
    await start();
    const repair = page.getByRole("button", { name: "Add computer audio" });
    await page.locator('[data-input="mic"][data-phase="quiet"]').waitFor();
    await page.locator('[data-input="system"][data-phase="ended"]').waitFor();
    await page.getByRole("button", { name: "System audio access" }).click();
    assert.deepEqual(await page.evaluate(() => window.settings), ["audio"]);
    await repair.click();
    await page.waitForFunction(() => window.picks.length === 2 && window.picks[1].video.readyState === "ended");
    await page.evaluate(() => { window.endAudio = false; window.cancelPick = true; });
    await repair.click();
    await repair.waitFor();
    await page.evaluate(() => { window.cancelPick = false; });
    await repair.click();
    await page.locator('[data-input="system"][data-phase="signal"]').waitFor();
    assert.equal(draftWorkers(), pipeline === "v1" ? 1 : 0);
    const clocks = await page.evaluate(() => window.captureClocks);
    assert.ok(clocks.filter(c => c.rate === 16000).length >= 2, "mic and replacement system worklets started");
    assert.ok(clocks.every(c => c.sink === "none"), "no physical speaker dependency during capture");
    assert.ok(clocks.every(c => c.hint === 0.020), "mixer and PCM clocks request 20 ms buffers");
    assert.deepEqual(await page.evaluate(() => [
      window.mics.length, window.mics[0].readyState, window.picks[0].video.readyState, window.picks[2].video.readyState,
    ]), [1, "live", "live", "ended"]);
    // The original window closing after a second pick must not end the
    // replacement audio or the still-live microphone.
    await page.evaluate(() => {
      const { video } = window.picks[0];
      video.stop();
      video.dispatchEvent(new Event("ended"));
    });
    assert.deepEqual(await page.evaluate(() => [
      window.mics[0].readyState, window.picks[2].audio.readyState,
    ]), ["live", "live"]);
    await page.evaluate(() => { window.picks[2].audio.stop(); });
    await repair.waitFor();
    assert.equal(await page.evaluate(() => window.mics[0].readyState), "live");
    await page.evaluate(() => { window.delayPick = true; });
    await repair.click();
    await page.waitForFunction(() => !!window.finishPick);
    await stop();
    await page.evaluate(() => window.finishPick());
    await page.waitForFunction(() => window.picks.every(p => [p.audio, p.video].every(t => t.readyState === "ended"))
      && window.mics[0].readyState === "ended");
    assert.equal(await page.locator("[data-input]").count(), 0);
  });
}

test("Mac screen cancellation is distinct from denial and a dead single track cannot start listening", options, async t => {
  const { page, start } = await openMac(t, "tab");
  await page.evaluate(() => { window.cancelPick = true; });
  await start();
  await page.getByText("Sharing was cancelled.").first().waitFor();
  assert.equal(await page.getByRole("button", { name: "System Settings" }).count(), 0);
  await page.evaluate(() => { window.denyScreen = true; });
  await start();
  await page.getByRole("button", { name: "System Settings" }).click();
  await page.evaluate(() => { window.cancelPick = false; window.denyScreen = false; window.endAudio = true; });
  await start();
  await page.getByText(/Computer audio unavailable/).first().waitFor();
  assert.deepEqual(await page.evaluate(() => [window.settings, window.mics.length, window.picks[0].video.readyState]),
    [["screen"], 0, "ended"]);
  assert.equal(await page.getByRole("button", { name: "Pause listening" }).count(), 0);
});

test("Mac stops after the only available input stalls, including when mic access was denied", options, async t => {
  const { page, start } = await openMac(t, "both");
  await page.evaluate(() => { window.denyMic = true; });
  await start();
  await page.locator('[data-input="system"][data-phase="signal"]').waitFor();
  await page.evaluate(() => {
    const track = window.picks[0].audio;
    Object.defineProperty(track, "muted", { value: true });
    track.dispatchEvent(new Event("mute"));
  });
  await page.getByText(/Both audio inputs were interrupted/).first().waitFor({ timeout: 16_000 });
  assert.equal(await page.getByRole("button", { name: "Pause listening" }).count(), 0);
  assert.equal(await page.evaluate(() => window.picks[0].audio.readyState), "ended");
});

test("Mac v2 recognizes a healthy replacement when the other input subsequently stalls", options, async t => {
  const { page, start, stop } = await openMac(t, "both");
  await start();
  await page.locator('[data-input="mic"][data-phase="quiet"]').waitFor();
  await page.locator('[data-input="system"][data-phase="signal"]').waitFor();
  const mute = kind => page.evaluate(kind => {
    const track = kind === "mic" ? window.mics[0] : window.picks[0].audio;
    Object.defineProperty(track, "muted", { value: true });
    track.dispatchEvent(new Event("mute"));
  }, kind);
  await mute("system");
  await page.getByText(/The microphone will continue/).first().waitFor({ timeout: 16_000 });
  await page.evaluate(() => window.picks[0].audio.stop());
  await page.getByRole("button", { name: "Add computer audio" }).click();
  await page.locator('[data-input="system"][data-phase="signal"]').waitFor();
  await mute("mic");
  await page.getByText(/Computer audio will continue/).first().waitFor({ timeout: 16_000 });
  assert.equal(await page.evaluate(() => window.picks[1].audio.readyState), "live");
  await stop();
});

test("Mac microphone denial preserves system sound and a retry asks only for the microphone", options, async t => {
  const { page, start, stop } = await openMac(t, "both");
  await page.evaluate(() => { window.denyMic = true; });
  await start();
  await page.locator('[data-input="system"][data-phase="signal"]').waitFor();
  await page.getByRole("button", { name: "Microphone access" }).click();
  await page.evaluate(() => { window.denyMic = false; });
  await page.getByRole("button", { name: "Reconnect microphone" }).click();
  await page.locator('[data-input="mic"][data-phase="quiet"]').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.settings, window.picks.length, window.picks[0].audio.readyState]),
    [["microphone"], 1, "live"]);
  await stop();
  await page.waitForFunction(() => window.mics[0].readyState === "ended" && window.picks[0].audio.readyState === "ended");
});
