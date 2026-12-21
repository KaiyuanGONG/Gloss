// Optional, real-time Mac preview check. Run after app:preview:mac (docs/macos-preview.md).
// Both input tracks are generated. No capture hardware or online provider is used.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as asar from "@electron/asar";
import { preview, root } from "../../scripts/macos-config.mjs";
import { sourceDigest } from "../../scripts/macos-stage.mjs";
import { VOSK_EN } from "../../server/vosk-model.mjs";
import { listenSafe } from "../fixtures/loopback.mjs";
import { cleanup, fakeProvider, openrouterService, launchBrowser, tempDir } from "./helpers.mjs";
import { whisperFixture, observeWhisper, verifyWhisper } from "./macos-whisper.fixture.mjs";

const [id = preview.revision.toUpperCase(), seconds = "300", pipeline] = process.argv.slice(2);
assert.match(id, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/);
const offline = seconds === "--whisper";
const duration = offline ? 120 : Number(seconds);
assert.ok(Number.isInteger(duration) && duration >= 30 && duration <= 3600, "Use 30–3600 seconds");
const base = path.join(root, "output", "mac-dual");
const stage = path.join(base, id);
const models = path.join(base, "inputs");
const external = [];

// A fresh process prevents module-level settings or providers leaking across runs.
if (!pipeline) {
  for (const mode of ["v1", "v2"]) {
    const child = spawnSync(process.execPath, ["--experimental-sqlite", process.argv[1], id, seconds, mode],
      { stdio: "inherit", timeout: (duration + 120) * 1000 });
    if (child.error) throw child.error;
    if (child.status !== 0) process.exitCode = 1;
  }
} else {
  assert.ok(pipeline === "v1" || pipeline === "v2");
  const metadata = JSON.parse(readFileSync(path.join(stage, "stage.json"), "utf8"));
  assert.equal(metadata.fingerprint, sourceDigest(), "Rebuild the preview after modifying the application");
  assert.equal(metadata.preview.revision, preview.revision);
  const bytes = readFileSync(path.join(models, VOSK_EN.name));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), VOSK_EN.sha256, "Check the offline speech model");
  console.log("Mac preview", id, metadata.fingerprint, pipeline, duration, "seconds");
  try { await exercise(metadata.headers.universal); } finally { await cleanup(); }
}

function synthesize(sentence, voice) {
  return execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
    "flite=text=" + sentence + ":voice=" + voice, "-ar", "48000", "-ac", "1", "-f", "f32le", "-"],
    { maxBuffer: 4 * 1024 * 1024, timeout: 15_000 }).toString("base64");
}

// Serve exactly the renderer verified in the universal archive. Never use a stale dist directory.
function archiveRenderer(expected) {
  const bundle = path.join(stage, "universal", "app.asar");
  const { headerString } = asar.getRawHeader(bundle);
  assert.equal(createHash("sha256").update(headerString).digest("hex"), expected);
  const files = new Map();
  for (const entry of asar.listPackage(bundle)) {
    const name = entry.replaceAll("\\", "/").replace(/^\/+/, "");
    if (!name.startsWith("dist/")) continue;
    const info = asar.statFile(bundle, path.normalize(name));
    if (info.files) continue;
    const data = asar.extractFile(bundle, path.normalize(name));
    assert.equal(createHash("sha256").update(data).digest("hex"), info.integrity.hash);
    files.set(name.slice(4), data);
  }
  assert.ok(files.has("/index.html"));
  return (req, res, next) => {
    const file = req.path === "/" ? "/index.html" : req.path;
    if (!files.has(file)) return next();
    res.type(path.extname(file)).send(files.get(file));
  };
}

async function exercise(header) {
  const whisper = offline ? await whisperFixture(base) : null;
  const fixtures = whisper?.clips ?? [synthesize("The blue train leaves at nine on Friday", "slt"),
    synthesize("The green bus arrives at six on Monday", "rms")];
  const provider = whisper ? null : await fakeProvider();
  const data = tempDir("soak");
  process.env.GLOSS_DATA_DIR = data;
  process.env.GLOSS_LIBRARY_DIR = tempDir("soak-library");
  process.env.GLOSS_DOCUMENTS_DIR = tempDir("soak-documents");
  process.env.GLOSS_VOSK_MODEL_DIR = models;
  for (const name of ["OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"])
    process.env[name] = "";
  const save = (name, value) => writeFileSync(path.join(data, name + ".json"), JSON.stringify(value));
  save("settings", {
    version: 2, roles: { stt: "auto", translate: "auto", answer: "auto", screen: "auto" },
    ...(whisper?.settings ?? { providers: [openrouterService(provider)], sttEngine: "cloud" }),
    speechPipeline: pipeline, sttPlan: "chunked", translateMode: "off", meetingLang: "en",
    targetLang: "en", onboarded: true, checkpoints: false, autoMinutes: false,
  });
  save("session", { source: "both", utterances: [], answers: [], screens: [] });
  if (provider) save("secrets", { providers: { openrouter: "sk-or-v1-" + "0".repeat(64) } }); // Loopback fixture only.
  const fetchLocal = globalThis.fetch;
  globalThis.fetch = (input, ...args) => {
    const url = new URL(input.url ?? input);
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      external.push("server");
      throw Error("Blocked a non-local request");
    }
    return fetchLocal(input, ...args);
  };
  const { createApp } = await import("../../server/app.mjs");
  const app = createApp();
  app.use(archiveRenderer(header));
  const server = await listenSafe(app);
  try {
    const url = "http://127.0.0.1:" + server.address().port;
    const browser = whisper ? await whisper.launch() : await launchBrowser();
    assert.ok(browser, "Install Playwright Chromium");
    const context = await browser.newContext({
      locale: "en-US", viewport: { width: 1290, height: 840 },
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/156.0.0.0 Electron/45.6.1 Safari/537.36",
    });
    try {
      await context.route("**/*", route => {
        const u = new URL(route.request().url());
        if (u.origin === url || whisper?.allows(u) || ["data:", "blob:"].includes(u.protocol)) return route.continue();
        external.push("browser");
        return route.abort();
      });
      if (whisper) await context.addInitScript(observeWhisper);
      await context.addInitScript(instrument, [...fixtures, offline ? duration : 0]);
      await measure(await context.newPage(), url, provider, whisper);
    } finally { await context.close(); }
    assert.deepEqual(external, [], "Unexpected network access");
  } finally {
    globalThis.fetch = fetchLocal;
    app.locals.sessionStore?.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

// Serialized by Playwright. Observe the app's worklet ports and recorder, leaving options unchanged.
function instrument([a, b, offlineSeconds]) {
  localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "en" }));
  window.glossNative = {
    platform: "darwin", captureProtected: false, requestMicrophone: async () => "granted",
    getMediaAccessStatus: async () => "granted", getUnavailableShortcuts: async () => [],
  };
  const log = window.probe = { tracks: [], contexts: [], pcm: [], chunks: [], errors: 0 };
  window.AudioContext = class extends window.AudioContext {
    constructor(opts) { super(opts); log.contexts.push(this); }
  };
  window.AudioWorkletNode = class extends window.AudioWorkletNode {
    constructor(...args) {
      super(...args);
      const index = log.pcm.push(0) - 1;
      this.port.addEventListener("message", ({ data }) => {
        if (data?.type === "frame") log.pcm[index] += data.samples.length;
        if (data instanceof Float32Array) log.pcm[index] += data.length;
      });
    }
  };
  window.MediaRecorder = class extends window.MediaRecorder {
    constructor(...args) {
      super(...args);
      log.mimeType = this.mimeType;
      log.started = performance.now();
      this.addEventListener("error", () => { log.errors++; });
      this.addEventListener("dataavailable", e => {
        if (e.data.size) { log.chunks.push(e.data); log.last = performance.now(); }
        if (this.state === "paused") log.flushed = true;
      });
      this.addEventListener("stop", () => { log.flushed = true; });
    }
  };

  function source(clip, video) {
    // Stamp 10 ms packets against wall time. An oscillator on a second AudioContext
    // can slow down with the capture clock and hide a real loss of input.
    const decoded = new Float32Array(Uint8Array.from(atob(clip), c => c.charCodeAt(0)).buffer);
    // Alternate A and B every five seconds when testing exact transcription.
    const pcm = new Float32Array(offlineSeconds ? 480_000 : Math.ceil(decoded.length / 480) * 480 + 96_000);
    pcm.set(decoded, offlineSeconds ? (video ? 16_800 : 256_800) : 0);
    const generator = new MediaStreamTrackGenerator({ kind: "audio" });
    const stream = new MediaStream([generator]);
    const writer = generator.writable.getWriter();
    const start = performance.now();
    const row = { stream, count: 0, maxBurst: 0 };
    log.tracks.push(row);
    row.done = (async () => {
      try {
        while (generator.readyState === "live") {
          const until = Math.floor((performance.now() - start) / 10) + 1;
          row.maxBurst = Math.max(row.maxBurst, until - row.count);
          while (row.count < until && generator.readyState === "live") {
            let offset = (row.count * 480 + (video ? 0 : 84_000)) % pcm.length;
            if (offlineSeconds) {
              const tick = Math.floor((start + row.count * 10 - (log.startAudioMs ?? Infinity)) / 10);
              offset = tick >= 0 && tick < offlineSeconds * 100 ? (tick * 480) % pcm.length : 0;
            }
            const chunk = new AudioData({
              format: "f32-planar", sampleRate: 48_000, numberOfFrames: 480, numberOfChannels: 1,
              data: pcm.subarray(offset, offset + 480), timestamp: Math.round(start * 1000) + row.count++ * 10_000,
            });
            try { await writer.write(chunk); } finally { chunk.close(); }
          }
          await new Promise(resolve => setTimeout(resolve, Math.max(1, start + row.count * 10 - performance.now())));
        }
      } catch (error) {
        if (generator.readyState !== "ended") throw error;
      } finally { writer.releaseLock(); }
    })();
    if (video) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 12;
      canvas.getContext("2d").fillRect(0, 0, 2, 2);
      stream.addTrack(canvas.captureStream(1).getVideoTracks()[0]);
      row.canvas = canvas;
    }
    return stream;
  }
  navigator.mediaDevices.getUserMedia = async () => source(b, false);
  navigator.mediaDevices.getDisplayMedia = async () => source(a, true);
}

function sample() {
  const x = window.probe;
  return {
    now: performance.now(), pcm: x.pcm, packets: x.tracks.map(t => t.count),
    clocks: x.contexts.map(c => c.currentTime), sampleRates: x.contexts.map(c => c.sampleRate),
    running: x.contexts.every(c => c.state === "running" && c.sinkId?.type === "none"),
    inputs: [...document.querySelectorAll("[data-input]")].map(e => [e.dataset.input, e.dataset.phase]),
    chunks: x.chunks.length, errors: x.errors, burst: x.tracks.map(t => t.maxBurst),
  };
}

async function decodeMix() {
  const x = window.probe;
  await Promise.all(x.tracks.map(t => t.done));
  const bytes = await new Blob(x.chunks, { type: x.mimeType }).arrayBuffer();
  const audio = await new OfflineAudioContext(1, 48000, 48000).decodeAudioData(bytes);
  const channel = audio.getChannelData(0);
  let energy = 0, activeSeconds = 0, peak = 0;
  for (let i = 0; i < channel.length; i++) {
    energy += channel[i] ** 2;
    peak = Math.max(peak, Math.abs(channel[i]));
    if ((i + 1) % audio.sampleRate === 0) {
      if (peak > 0.004) activeSeconds++;
      peak = 0;
    }
  }
  return {
    elapsed: (x.last - x.started) / 1000, decoded: audio.duration, activeSeconds,
    rms: Math.sqrt(energy / channel.length), errors: x.errors, blocks: x.chunks.length,
  };
}

async function measure(page, url, provider, whisper) {
  const errors = [];
  page.setDefaultTimeout(20_000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  await page.goto(url, { waitUntil: "networkidle" });
  if (whisper) await whisper.prepare(page);
  const control = name => page.locator("header").getByRole("button", { name, exact: true });
  await control("Start listening").click();
  if (whisper) await control("Pause listening").locator("svg:not(.animate-spin)").waitFor();
  await page.waitForFunction(() => window.probe.pcm.length === 2 &&
    window.probe.pcm.every(n => n >= 16000) && window.probe.started > 0);
  const first = await page.evaluate(sample);
  if (whisper) await page.evaluate(() => { window.probe.startAudioMs = performance.now(); });
  assert.deepEqual(first.sampleRates.slice(0, 2), [16000, 16000]);
  assert.equal(first.clocks.length, 3);
  assert.equal(first.packets.length, 2);
  // A five-second polling cadence can repeatedly hit the same point in a short sentence.
  await page.evaluate(() => {
    const seen = window.probe.seen = { mic: [], system: [] };
    const update = () => {
      for (const { dataset: { input, phase } } of document.querySelectorAll("[data-input]")) {
        if (!seen[input].includes(phase)) seen[input].push(phase);
      }
    };
    update();
    window.probe.observer = new MutationObserver(update);
    window.probe.observer.observe(document, { subtree: true, childList: true, attributeFilter: ["data-phase"] });
  });
  const failed = [];
  let previous = first;
  do {
    await page.waitForTimeout(5000);
    const current = await page.evaluate(sample);
    const ms = current.now - previous.now;
    const pcm = current.pcm.map((n, i) => (n - previous.pcm[i]) / (16 * ms));
    const time = Math.round((current.now - first.now) / 1000);
    const row = { time, pcm, chunks: current.chunks, maxPacketsInOneTick: current.burst };
    console.log("interval", JSON.stringify(row));
    if (pcm.some(r => Math.abs(r - 1) >= 0.15)) failed.push(time);
    assert.ok(current.running);
    assert.equal(current.errors, 0);
    assert.equal(current.inputs.length, 2);
    assert.equal(current.pcm.length, 2);
    for (const [source, state] of current.inputs) {
      assert.ok(["signal", "quiet"].includes(state), source + " " + state);
    }
    previous = current;
  } while (previous.now - first.now < duration * 1000);
  const phases = await page.evaluate(() => {
    window.probe.observer.disconnect();
    return window.probe.seen;
  });
  await control("Pause listening").click();
  await page.waitForFunction(() => window.probe.flushed && window.probe.tracks.every(
    t => t.stream.getTracks().every(track => track.readyState === "ended")));
  assert.equal(await page.locator("[data-input]").count(), 0);
  const mix = await page.evaluate(decodeMix);
  const ms = previous.now - first.now;
  const ratios = (key, units) => previous[key].map((n, i) => (n - first[key][i]) * units / ms);
  const source = ratios("packets", 10), clocks = ratios("clocks", 1000), pcm = ratios("pcm", 1 / 16);
  const requests = whisper ? await verifyWhisper(page, duration)
    : provider.requests.filter(r => r.route === "/audio/transcriptions").length;
  console.log("result", JSON.stringify({ pipeline, seconds: ms / 1000, source, clocks, pcm, requests, mix, phases, failed }));
  assert.deepEqual(errors, []);
  assert.equal(mix.errors, 0);
  assert.ok(requests > 2);
  assert.ok(Object.values(phases).every(s => s.includes("quiet") && s.includes("signal")), "Both inputs must alternate");
  assert.ok(mix.rms > 0.001 && mix.activeSeconds >= ms / 1000 * 0.45, "Insufficient signal in recording");
  assert.ok(mix.decoded >= ms / 1000 * 0.94 && Math.abs(mix.decoded / mix.elapsed - 1) < 0.04, "Mix duration");
  assert.ok([...source, ...clocks, ...pcm].every(r => Math.abs(r - 1) < 0.04), "Input or output clock mismatch");
  assert.deepEqual(failed, [], "PCM drift exceeded 15% in a five second window");
}
