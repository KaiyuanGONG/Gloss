import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
test.after(cleanup);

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
