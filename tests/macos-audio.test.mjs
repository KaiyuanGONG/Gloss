import test from "node:test";
import assert from "node:assert/strict";
import { createSignalMeter, liveAudioTracks, sharePendingDrain } from "../src/lib/mac-signal.mjs";

test("Bundled Vosk may acknowledge creation with no payload, including after resetting the draft", async t => {
  const { openLivePreview } = await import("../server/invite-web/live-preview.mjs");
  const names = ["Worker", "location", "dispatchEvent", "fetch"];
  const saved = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const messages = [], text = [];
  let worker, terminated = false;
  globalThis.location = { origin: "http://127.0.0.1" };
  globalThis.dispatchEvent = () => true;
  globalThis.fetch = async () => ({ ok: false });
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage(data) {
      messages.push(data);
      if (data.action === "load") queueMicrotask(() => this.onmessage({ data: { event: "load", result: true } }));
    }
    terminate() { terminated = true; }
  };
  const draft = await openLivePreview({ onText: line => text.push(line) });
  const last = () => messages.at(-1).recognizerId;
  const partial = (id, line) => worker.onmessage({ data: { event: "partialresult", recognizerId: id, result: { partial: line } } });
  try {
    const first = last();
    assert.ok(first);
    worker.onmessage({ data: undefined });
    partial(first, "blue train");
    draft.reset();
    const next = last();
    assert.notEqual(first, next);
    worker.onmessage({ data: undefined });
    worker.onmessage({ data: null });
    partial(first, "late text");
    partial(next, "green bus");
  } finally { draft.close(); }
  partial(last(), "after close");
  assert.deepEqual(text, ["blue train", "green bus"]);
  assert.equal(terminated, true);
});

test("Only Mac analysis requests a silent clock, with a fallback for unsupported Chromium options", async t => {
  const saved = new Map(["AudioContext", "glossNative", "navigator"].map(name =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  let fault;
  const calls = [];
  globalThis.AudioContext = class {
    get sinkId() { return ""; }
    constructor(options) {
      calls.push(options);
      if (options.sinkId && fault) throw fault;
    }
  };
  const options = Object.freeze({ sampleRate: 16000, latencyHint: 0.020 });
  const context = async (platform, desktop, key) => {
    globalThis.glossNative = { platform };
    Object.defineProperty(globalThis, "navigator", {
      value: { userAgent: desktop ? "Electron/45.6.1" : "Safari/17.0" }, configurable: true,
    });
    const api = await import("../src/lib/platform.ts?analysis=" + key);
    return api.inputAudioContext;
  };
  const mac = await context("darwin", true, "mac");
  // The recorder and level meter don't supply a rate. Keep their clock at
  // the same 20 ms hint as capture while preserving explicit caller hints.
  mac();
  mac({ sampleRate: 44100 });
  mac({ latencyHint: "playback" });
  assert.deepEqual(calls.splice(0), [
    { latencyHint: 0.020, sinkId: { type: "none" } },
    { sampleRate: 44100, latencyHint: 0.020, sinkId: { type: "none" } },
    { latencyHint: "playback", sinkId: { type: "none" } },
  ]);
  mac(options);
  const silent = { ...options, sinkId: { type: "none" } };
  assert.deepEqual(calls.splice(0), [silent]);
  fault = new DOMException("Unsupported", "NotSupportedError");
  mac(options);
  assert.deepEqual(calls.splice(0), [silent, options]);
  fault = new DOMException("Unavailable", "NotAllowedError");
  assert.throws(() => mac(options), { name: "NotAllowedError" });
  assert.deepEqual(calls.splice(0), [silent]);
  const win = await context("win32", true, "windows");
  const browser = await context("darwin", false, "browser");
  win(options);
  browser(options);
  win();
  browser();
  assert.deepEqual(calls, [options, options, {}, {}]);
});

test("A simultaneous pause and input loss share a drain without suppressing a later retry", async () => {
  let attempts = 0;
  const drain = sharePendingDrain(async () => ++attempts > 1);
  const first = drain();
  assert.equal(first, drain());
  assert.equal(await first, false);
  assert.equal(await drain(), true);
  assert.equal(attempts, 2);
});

test("A missing or already ended computer track is not an active input", () => {
  const ended = { readyState: "ended" };
  const muted = { readyState: "live", muted: true };
  const select = (...tracks) => liveAudioTracks({ getAudioTracks: () => tracks });
  assert.deepEqual(select(), []);
  assert.deepEqual(select(ended), []);
  assert.deepEqual(select(ended, muted), [muted]);
});

test("No samples, silence, muted hardware and an audible signal are distinct", () => {
  const meter = createSignalMeter();
  assert.equal(meter.read(10).phase, "waiting");
  meter.push(new Float32Array(0), 3000);
  assert.equal(meter.read(3010).phase, "stalled");
  for (let i = 1; i < 100; ++i) {
    meter.push(new Int16Array(320), 3010 + i * 200);
    assert.deepEqual(meter.read(3010 + i * 200), { phase: "quiet", level: 0 });
  }
  meter.push(new Int16Array([0, -8192]), 24000);
  assert.deepEqual(meter.read(24010), { phase: "signal", level: 50 });
  meter.push(new Float32Array([0, -0.25]), 24100);
  assert.deepEqual(meter.read(24200), { phase: "signal", level: 50 });
  assert.equal(meter.read(24400).phase, "quiet");
  assert.equal(meter.read(27200, true).phase, "muted");
  assert.equal(meter.read(27200).phase, "stalled");
  meter.push(new Int16Array([-32768]), 27300);
  assert.deepEqual(meter.read(27400), { phase: "signal", level: 100 });
});
