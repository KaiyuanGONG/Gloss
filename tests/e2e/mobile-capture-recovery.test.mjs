import assert from "node:assert/strict";
import test from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { listenSafe } from "../fixtures/loopback.mjs";
import { cleanup, launchBrowser, speechWav } from "./helpers.mjs";
import { connectInvitePwa, startInvitePwa, webappUrl } from "./invite-pwa.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: !browser && "No browser available", timeout: 65_000 };
test.after(cleanup);

async function listeningPhone(t) {
  const pwa = await startInvitePwa(t);
  const store = openInviteStore(":memory:");
  let turn = 0;
  const gateway = await listenSafe(createInviteGateway({
    store, webappUrl, webOrigins: pwa, upstreamKey: "test-only",
    upstreamFetch: async (url, init) => {
      if (String(url).endsWith("/audio/transcriptions")) {
        return Response.json({ text: `Our next meeting starts at noon on day ${++turn}.` });
      }
      const photo = Array.isArray(JSON.parse(init.body).messages.at(-1).content);
      const content = photo ? "TITLE: Agenda\nSUMMARY: Presentation\n- Lunch at noon" : "我们中午开会。";
      const packet = JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] });
      return new Response("data: " + packet + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    },
  }));
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "zh-CN",
    permissions: ["microphone"], serviceWorkers: "block",
  });
  t.after(async () => {
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    store.close();
  });
  await connectInvitePwa(context, "http://127.0.0.1:" + gateway.address().port, pwa);
  await context.routeWebSocket("**/*", ws => ws.close());
  await context.addInitScript(() => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" }));
    // All third-party hosts are blocked. A fresh browser must still be able
    // to start the real speech detector from the built application.
    window.Worker = class extends window.Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", e => {
          if (e.data?.type === "ready" && e.data.vad) window.speechDetector = e.data.vad;
        });
      }
    };
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const source = await open(constraints);
      window.meetingMic = source.getAudioTracks()[0];
      return source;
    };
    window.inputs = [];
    // A suspended phone may never acknowledge the final worklet flush.
    // Exercise the real 500 ms fallback before another capture can start.
    window.AudioWorkletNode = class extends window.AudioWorkletNode {
      constructor(context, ...args) {
        super(context, ...args);
        if (args[0] === "gloss-pcm-frame-v2") {
          window.sampleCount = 0;
          this.port.addEventListener("message", e => {
            if (e.data?.type === "frame") window.sampleCount += e.data.samples.length;
          });
        }
        const post = this.port.postMessage.bind(this.port);
        this.port.postMessage = (data, ...rest) => {
          if (context.blockResume && data === "flush") return;
          post(data, ...rest);
        };
      }
    };
    window.AudioContext = class extends window.AudioContext {
      constructor(options) {
        super(options);
        if (options?.sampleRate === 16000) window.inputs.push(this);
      }
      resume() {
        this.calls = (this.calls || 0) + 1;
        if (this.blockResume) return new Promise(() => {});
        return super.resume();
      }
    };
    window.visibility = state => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
      Object.defineProperty(document, "hidden", { configurable: true, value: state === "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    window.openCamera = async blocked => {
      window.visibility("hidden");
      const input = window.inputs.at(-1);
      input.blockResume = blocked;
      await input.suspend();
    };
  });
  const page = await context.newPage();
  await page.goto(pwa + "/#invite=" + store.issue().code, { waitUntil: "networkidle" });
  const header = page.locator("header").first();
  const start = header.getByRole("button", { name: "开始聆听", exact: true });
  const pause = header.getByRole("button", { name: "暂停聆听", exact: true });
  await start.tap();
  const rows = page.locator("[data-utterance][data-caption-status=final]");
  await rows.filter({ hasText: /Our next meeting starts at noon on day \d+\./ }).first().waitFor({ timeout: 20_000 });
  const first = await rows.first().getAttribute("data-utterance");
  return { page, start, pause, header, rows, first, turns: () => turn };
}

test("A minute of continuous input keeps delivering full-rate PCM after the silent output goes idle",
  { ...options, timeout: 95_000 }, async t => {
    const { page, pause, turns } = await listeningPhone(t);
    const sample = () => page.evaluate(() => [performance.now(), window.sampleCount]);
    const [start, count] = await sample();
    const before = turns();
    // Measure both sides of the silent output timeout. Checking only the
    // context state or that a few requests arrived would miss partial loss.
    await page.waitForTimeout(60_000);
    const [end, total] = await sample();
    const deliveredMs = (total - count) / 16;
    assert.ok(Math.abs(deliveredMs - (end - start)) < 0.05 * (end - start),
      `Received ${deliveredMs} ms of audio over ${end - start} ms`);
    assert.ok(turns() > before);
    await pause.tap();
  });

test("A phone resumes the existing microphone and produces new English captions after taking a photo", options, async t => {
  const { page, pause, header, rows, first, turns } = await listeningPhone(t);
  await page.waitForFunction(() => window.speechDetector, null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => window.speechDetector), "silero");
  const canvas = createCanvas(360, 240);
  const ink = canvas.getContext("2d");
  ink.fillStyle = "white";
  ink.fillRect(0, 0, canvas.width, canvas.height);
  ink.fillStyle = "black";
  ink.fillText("Agenda", 20, 40);
  await page.evaluate(() => window.openCamera(false));
  assert.equal(await page.evaluate(() => window.inputs.at(-1).state), "suspended");
  await header.getByLabel("拍照", { exact: true }).setInputFiles({
    name: "agenda.jpg", mimeType: "image/jpeg", buffer: canvas.toBuffer("image/jpeg"),
  });
  const before = turns();
  await page.evaluate(() => window.visibility("visible"));
  await page.waitForFunction(() => window.inputs[0].state === "running", null, { timeout: 5000 }).catch(async error => {
    const state = await page.evaluate(() => window.inputs.map(c => ({ state: c.state, resumeCalls: c.calls })));
    throw new Error("Audio after returning from the camera " + JSON.stringify(state), { cause: error });
  });
  await page.locator("[data-screen-marker]").first().waitFor({ timeout: 12_000 });
  await rows.filter({ hasText: `Our next meeting starts at noon on day ${before + 1}.` }).first().waitFor({ timeout: 15_000 });
  assert.equal(await page.evaluate(() => window.inputs.length), 1);
  assert.equal(await rows.first().getAttribute("data-utterance"), first);
  await pause.tap();
});

test("An unresponsive phone microphone leaves the meeting paused, recoverable and safe from late resume events", options, async t => {
  const { page, start, pause, header, rows, first, turns } = await listeningPhone(t);
  await page.evaluate(async () => { await window.openCamera(true); window.visibility("visible"); });
  const finishing = header.getByRole("button", { name: "正在处理上一段录音", exact: true });
  await finishing.waitFor({ timeout: 11_000 });
  assert.ok(await finishing.isDisabled());
  await start.waitFor({ timeout: 11_000 }).catch(async error => {
    throw new Error("After 11s without audio, the pause button is still visible: " + await pause.isVisible(), { cause: error });
  });
  await page.getByText(/麦克风信号中断，已暂停收音/).first().waitFor({ timeout: 3000 });
  assert.equal(await rows.first().getAttribute("data-utterance"), first);
  await start.tap();
  await page.waitForFunction(() => window.inputs.length === 2 &&
    window.inputs[0].state === "closed" && window.inputs[1].state === "running", null, { timeout: 8000 });
  await pause.waitFor({ timeout: 3000 });
  const before = turns();
  await rows.filter({ hasText: `Our next meeting starts at noon on day ${before + 1}.` }).first().waitFor({ timeout: 15_000 });
  assert.equal(await rows.first().getAttribute("data-utterance"), first);
  await pause.tap();
  await start.waitFor();
  await page.waitForFunction(() => window.inputs.every(c => c.state === "closed"), null, { timeout: 4000 });
  const counts = () => page.evaluate(() => window.inputs.map(c => c.calls));
  const stopped = await counts();
  await page.evaluate(() => {
    window.visibility("hidden");
    window.visibility("visible");
    window.dispatchEvent(new Event("pageshow"));
  });
  await page.waitForTimeout(500);
  assert.deepEqual(await counts(), stopped);
  assert.ok(await start.isVisible());
});

test("A brief mute followed by a quiet room does not pause healthy mobile capture", options, async t => {
  const { page, pause, rows, first, turns } = await listeningPhone(t);
  await page.evaluate(() => {
    // Disabling the live track supplies silent PCM. Simulate a short OS
    // interruption separately, then keep sending zeros for longer than 6 s.
    window.meetingMic.enabled = false;
    window.meetingMic.dispatchEvent(new Event("mute"));
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    window.meetingMic.dispatchEvent(new Event("unmute"));
    window.quietSince = window.inputs[0].currentTime;
  });
  await page.waitForFunction(() => window.inputs[0].currentTime - window.quietSince >= 7.2, null, { timeout: 12_000 });
  assert.ok(await pause.isVisible());
  assert.equal(await page.evaluate(() => window.meetingMic.readyState), "live");
  const before = turns();
  await page.evaluate(() => { window.meetingMic.enabled = true; });
  await rows.filter({ hasText: `Our next meeting starts at noon on day ${before + 1}.` }).first().waitFor({ timeout: 15_000 });
  assert.equal(await rows.first().getAttribute("data-utterance"), first);
  await pause.tap();
});
