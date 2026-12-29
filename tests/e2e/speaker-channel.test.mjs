import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const speech = speechWav();
const browser = await launchBrowser(speech);
test.after(cleanup);

test("V2 translates one shared utterance once, keeps a healthy input running, and pauses when both fail", {
  skip: !browser && "no browser could be started", timeout: 65_000,
}, async t => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    sttEngine: "cloud", speechPipeline: "v2", sttPlan: "chunked", checkpoints: false, autoMinutes: false,
    autoGlossary: false, meetingLang: "en", targetLang: "zh", translateMode: "full",
  });
  const app = await openApp(browser, gloss.url);
  t.after(async () => { await app.close(); await gloss.stop(); });
  const { page } = app;
  const common = "The quarterly meeting starts next Monday.";
  provider.transcribe = n => ({ json: { text: n <= 2 ? common : `We have another update on item ${n}.` } });
  await page.evaluate(async wav => {
    // The looping fake microphone may already be halfway through a phrase.
    // Play the fixture from sample zero after both worklets receive silence,
    // so the first two STT requests always refer to overlapping audio.
    const audio = new AudioContext({ sampleRate: 48_000 });
    const source = audio.createBufferSource();
    source.buffer = await audio.decodeAudioData(Uint8Array.from(atob(wav), c => c.charCodeAt(0)).buffer);
    source.loop = true;
    const output = audio.createMediaStreamDestination();
    source.connect(output);
    window.startSpeech = () => source.start();
    window.readyInputs = new Set();
    window.AudioWorkletNode = class extends window.AudioWorkletNode {
      constructor(context, ...args) {
        super(context, ...args);
        if (args[0] === "gloss-pcm-frame-v2") {
          this.port.addEventListener("message", () => window.readyInputs.add(context), { once: true });
        }
      }
    };
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.getContext("2d").fillRect(0, 0, 24, 24);
      const display = canvas.captureStream(1);
      await audio.resume();
      window.sharedSound = output.stream.getAudioTracks()[0];
      display.addTrack(window.sharedSound);
      return display;
    };
    navigator.mediaDevices.getUserMedia = async () => {
      window.userMic = window.sharedSound.clone();
      return new MediaStream([window.userMic]);
    };
  }, readFileSync(speech).toString("base64"));
  await page.getByRole("radio", { name: "线上会议" }).click();
  await page.getByRole("switch", { name: "也收我的麦克风" }).check();
  const header = page.locator("header");
  const start = header.getByRole("button", { name: "开始聆听" });
  const pause = header.getByRole("button", { name: "暂停聆听" });
  await start.click();
  await page.waitForFunction(() => window.readyInputs.size === 2, null, { timeout: 12_000 });
  await page.evaluate(() => window.startSpeech());
  const rows = page.locator("[data-utterance]");
  await rows.filter({ hasText: common }).first().waitFor({ timeout: 15_000 });
  await rows.filter({ hasText: "another update" }).first().waitFor({ timeout: 15_000 });
  assert.equal(await rows.filter({ hasText: common }).count(), 1);
  const translations = provider.to("/chat/completions").filter(r => {
    const messages = r.body.messages;
    return messages.some(m => m.role === "system" && m.content.includes("source_text")) &&
      JSON.parse(messages.at(-1).content).source_text === common;
  });
  assert.equal(translations.length, 1);
  const before = await rows.count();
  await page.evaluate(() => {
    window.userMic.stop();
    window.userMic.dispatchEvent(new Event("ended"));
  });
  await page.getByText("麦克风已断开，电脑声音仍在收录。", { exact: false }).first().waitFor({ timeout: 5000 });
  await rows.nth(before).waitFor({ timeout: 10_000 });
  assert.ok(await pause.isVisible());
  await page.evaluate(() => window.sharedSound.dispatchEvent(new Event("mute")));
  await start.waitFor({ timeout: 16_000 });
  await page.getByText(/麦克风和电脑声音均已中断/).first().waitFor({ timeout: 4000 });
});

test("online microphone captions stay mine while computer audio receives remote speaker labels", {
  skip: !browser && "no browser could be started", timeout: 60_000,
}, async t => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    sttEngine: "cloud", checkpoints: false, autoMinutes: false, meetingLang: "en", targetLang: "en",
  });
  const app = await openApp(browser, gloss.url);
  t.after(async () => { await app.close(); await gloss.stop(); });
  const { page } = app;
  const utterances = [
    "Blueberries grow near the forest.", "A sparrow landed beside us.",
    "Shipping takes five days.", "The pilot starts in June.", "We published the worksheet.",
  ];
  let clip = 0;
  provider.transcribe = () => ({ json: { text: utterances[clip++ % utterances.length] } });
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.getContext("2d").fillRect(0, 0, 24, 24);
      const display = canvas.captureStream(1);
      const synthetic = await navigator.mediaDevices.getUserMedia({ audio: true });
      display.addTrack(synthetic.getAudioTracks()[0]);
      return display;
    };
  });
  await page.getByRole("radio", { name: "线上会议" }).click();
  await page.getByRole("switch", { name: "也收我的麦克风" }).check();
  await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
  const until = Date.now() + 25_000;
  let rows = [];
  while (Date.now() < until) {
    rows = (await gloss.api("/api/session")).utterances;
    if (rows.some(r => r.channel === "system" && r.speaker === "them" && r.spk) && rows.some(r => r.channel === "mic")) break;
    await delay(150);
  }
  assert.ok(rows.some(r => r.channel === "system" && r.speaker === "them" && r.spk));
  assert.ok(rows.some(r => r.channel === "mic"));
  assert.ok(rows.filter(r => r.channel === "mic").every(r => r.speaker === "me" && !r.spk));
});
