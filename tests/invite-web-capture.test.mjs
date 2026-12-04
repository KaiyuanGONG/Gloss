import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";
import { cleanup, launchBrowser, tempDir } from "./e2e/helpers.mjs";

test("A browser microphone can retry denial, pause and resume with complete tails, and release capture", async (t) => {
  t.after(cleanup);
  // A continuous WAV goes through Chromium's fake microphone, on the same
  // audio-device clock as the capture graph even when several tests share CI.
  const rate = 48_000;
  const tone = Float32Array.from({ length: rate * 4 }, (_, n) => 0.35 * Math.sin(2 * Math.PI * 220 * n / rate));
  const file = path.join(tempDir("continuous-mic"), "tone.wav");
  writeFileSync(file, Buffer.from(encodeWav(tone, rate)));
  const browser = await launchBrowser(file);
  if (!browser) return t.skip("No supported Chromium browser");
  const assets = {
    "/capture.mjs": "../server/invite-web/capture.mjs",
    "/audio-segmenter.mjs": "../src/lib/audio-segmenter.mjs",
    "/pcm-worklet.js": "../public/pcm-worklet.js",
  };
  const server = createServer((req, res) => {
    if (assets[req.url]) {
      res.setHeader("Content-Type", "text/javascript");
      res.end(readFileSync(new URL(assets[req.url], import.meta.url)));
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end('<button id="prepare">Prepare</button>');
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.evaluate(async () => {
    const { prepareMicrophone } = await import("/capture.mjs");
    const getMic = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.samples = [];
    window.errors = [];
    window.deny = true;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      window.requestedInClick = navigator.userActivation.isActive;
      if (window.deny) throw new DOMException("Test permission denial", "NotAllowedError");
      const stream = await getMic(constraints);
      window.track = stream.getAudioTracks()[0];
      return stream;
    };
    window.tonePermission = async () => {
      const stream = await getMic({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false } });
      window.track = stream.getAudioTracks()[0];
      return stream;
    };
    document.querySelector("button").onclick = () => {
      window.prepared = prepareMicrophone((wav, info) => {
        const head = new DataView(wav);
        window.samples.push({ rate: head.getUint32(24, true), channels: head.getUint16(22, true),
          bytes: head.getUint32(40, true), overlap: info.overlap });
      }, (error) => window.errors.push(error.message))
        .then(mic => { window.mic = mic; return "ready"; }, error => error.name);
    };
  });
  await page.click("button");
  assert.equal(await page.evaluate(() => window.prepared), "NotAllowedError");
  await page.evaluate(() => { window.deny = false; });
  await page.click("button");
  assert.equal(await page.evaluate(() => window.prepared), "ready");
  await page.evaluate(() => window.mic.stop());
  assert.equal(await page.evaluate(() => window.track.readyState), "ended");
  assert.deepEqual(await page.evaluate(() => window.samples), []);
  await page.click("button");
  assert.equal(await page.evaluate(() => window.prepared), "ready");
  assert.ok(await page.evaluate(() => window.requestedInClick));
  await page.evaluate(() => window.mic.start());
  await page.waitForFunction(() => window.samples.length > 0);
  await page.evaluate(() => Promise.all([window.mic.stop(), window.mic.stop()]));
  const chunks = await page.evaluate(() => window.samples);
  assert.ok(chunks.every(wav => wav.rate === 16000 && wav.channels === 1 && wav.bytes > 0));
  assert.equal(await page.evaluate(() => window.track.readyState), "ended");
  assert.deepEqual(await page.evaluate(() => window.errors), []);
  // An uninterrupted tone is still inside a segment when the user stops.
  await page.evaluate(() => {
    window.toneSamples = 0;
    window.frameCount = 0;
    window.AudioWorkletNode = class extends window.AudioWorkletNode {
      constructor(...args) {
        super(...args);
        this.port.addEventListener("message", ({ data }) => {
          if (data instanceof Float32Array) {
            window.frameCount++;
            if (data.some(sample => Math.abs(sample) > 0.05)) window.toneSamples += data.length;
          }
        });
        window.captureContext = this.context;
      }
    };
    navigator.mediaDevices.getUserMedia = window.tonePermission;
    window.samples.length = 0;
  });
  await page.click("button");
  assert.equal(await page.evaluate(() => window.prepared), "ready");
  await page.evaluate(() => window.mic.start());
  async function waitForTone() {
    try {
      await page.waitForFunction(() => window.toneSamples > window.captureContext.sampleRate * 0.4,
        null, { polling: 50, timeout: 15_000 });
    } catch (error) {
      const state = await page.evaluate(() => ({
        samples: window.toneSamples, packets: window.frameCount,
        capture: [window.captureContext.state, window.captureContext.currentTime],
        track: [window.track.readyState, window.track.enabled, window.track.muted],
        errors: window.errors,
      }));
      throw new Error("Audio timeout: " + JSON.stringify(state), { cause: error });
    }
  }
  await waitForTone();
  assert.deepEqual(await page.evaluate(() => window.samples), []);
  await page.evaluate(() => {
    const paused = window.mic.pause();
    window.trackStateOnClick = window.track.readyState;
    return Promise.all([paused, window.mic.pause()]);
  });
  assert.equal(await page.evaluate(() => window.trackStateOnClick), "ended");
  const tail = await page.evaluate(() => window.samples);
  assert.equal(tail.length, 1);
  assert.ok(tail[0].bytes >= 16000 * 2 * 0.2);
  await page.evaluate(() => {
    window.toneSamples = 0;
    window.frameCount = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("Test permission denial", "NotAllowedError");
    };
    document.querySelector("button").onclick = () => {
      window.resumed = window.mic.resume().then(() => "active", error => error.name);
    };
  });
  await page.click("button");
  assert.equal(await page.evaluate(() => window.resumed), "NotAllowedError");
  await page.evaluate(() => {
    window.resumeRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.resumeRequests++;
      window.requestedInClick = navigator.userActivation.isActive;
      return window.tonePermission();
    };
    document.querySelector("button").onclick = () => {
      window.resumed = Promise.all([window.mic.resume(), window.mic.resume()]);
    };
  });
  await page.click("button");
  await page.evaluate(() => window.resumed);
  assert.equal(await page.evaluate(() => window.resumeRequests), 1);
  assert.ok(await page.evaluate(() => window.requestedInClick));
  await waitForTone();
  assert.deepEqual(await page.evaluate(() => window.samples), tail);
  await page.evaluate(() => window.mic.pause());
  assert.equal(await page.evaluate(() => window.samples.length), 2);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
      window.grant = resolve;
    });
    document.querySelector("button").onclick = () => {
      window.resumed = window.mic.resume().then(() => "active", () => "cancelled");
    };
  });
  await page.click("button");
  await page.evaluate(() => window.mic.stop());
  assert.equal(await page.evaluate(() => window.resumed), "cancelled");
  await page.evaluate(async () => window.grant(await window.tonePermission()));
  await page.waitForFunction(() => window.track.readyState === "ended");
  assert.equal(await page.evaluate(() => window.samples.length), 2);
  assert.deepEqual(await page.evaluate(() => window.errors), []);
  await page.close();
});
