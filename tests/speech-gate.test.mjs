import assert from "node:assert/strict";
import test from "node:test";
import { wavSamples } from "../src/lib/voiceprint.mjs";
import { speechBus } from "../src/lib/speech/bus.mjs";
import { DEFAULT_GATE_POLICY } from "../src/lib/speech/defaults.mjs";
import { createSpeechGate } from "../src/lib/speech/gate-policy.mjs";
import {
  SILERO_CONTEXT_SAMPLES,
  SILERO_INPUT_SAMPLES,
  SILERO_STATE_SIZE,
  SILERO_WINDOW_SAMPLES,
  createVadGate,
  loadSileroModelBytes,
  sha256Hex,
} from "../src/lib/speech/silero-vad.mjs";
import { attachGateWorker } from "../src/lib/speech/gate-worker.mjs";
import {
  captureAudio,
  clearDualTrackDebugRecording,
  createAudioClock,
  createDualTrackRecorder,
  dualTrackConstraints,
  encodeInt16Wav,
  getLastDualTrackDebugRecording,
  isDualTrackDebugEnabled,
} from "../src/lib/audio-capture.ts";

function makeMemoryCache() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.get(key) ?? null;
    },
    async set(key, bytes) {
      map.set(key, new Uint8Array(bytes));
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

function makeInt16Frame(sampleCount, amplitude = 0, freqHz = 220, sampleRate = 16_000) {
  const out = new Int16Array(sampleCount);
  if (!amplitude) return out;
  for (let i = 0; i < sampleCount; i++) {
    const v = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    out[i] = Math.round(v * 32767);
  }
  return out;
}

function makeMockOrt(onRun) {
  class MockTensor {
    constructor(type, data, dims) {
      this.type = type;
      this.data = data;
      this.dims = dims;
      this.disposed = false;
    }
    dispose() {
      this.disposed = true;
    }
  }
  return {
    env: { wasm: { wasmPaths: undefined, numThreads: 1 }, logLevel: "warning" },
    Tensor: MockTensor,
    InferenceSession: {
      async create(modelBytes, opts) {
        return {
          modelBytes,
          opts,
          released: false,
          async run(feeds) {
            return onRun(feeds, MockTensor);
          },
          async release() {
            this.released = true;
          },
        };
      },
    },
  };
}

test.afterEach(() => {
  speechBus.clear();
  clearDualTrackDebugRecording();
  delete globalThis.__GLOSS_DUAL_TRACK_DEBUG__;
});

test("gate-policy: normal pause segmentation with pre-roll and post-roll timestamps", () => {
  const gate = createSpeechGate(DEFAULT_GATE_POLICY);
  const events = [];

  // 0..992 ms silence
  for (let t = 0; t < 992; t += 32) {
    events.push(...gate.push("system", t, 0.05, 32));
  }
  assert.equal(events.length, 0);

  // 992..2976 ms speech -> starts at 992 - 200 = 792
  for (let t = 992; t < 2976; t += 32) {
    events.push(...gate.push("system", t, 0.9, 32));
  }
  assert.deepEqual(events, [
    { type: "speech-start", channel: "system", at: 792, prob: 0.9 },
  ]);
  assert.equal(gate.isSpeaking("system"), true);

  // 15 frames of silence = 480 ms (< minSilenceMs 500): must stay open
  for (let i = 0; i < 15; i++) {
    const ev = gate.push("system", 2976 + i * 32, 0.1, 32);
    assert.equal(ev.length, 0);
  }
  assert.equal(gate.isSpeaking("system"), true);

  // 16th frame = 512 ms (>= 500 ms): closes at lastVoicedEnd (2976) + postRollMs (200) = 3176
  const endEvents = gate.push("system", 2976 + 15 * 32, 0.1, 32);
  assert.deepEqual(endEvents, [
    { type: "speech-end", channel: "system", at: 3176, reason: "pause" },
  ]);
  assert.equal(gate.isSpeaking("system"), false);

  // Next speech soon after at 3264 ms must clamp pre-roll >= lastEndAt (3176)
  const nextStart = gate.push("system", 3264, 0.85, 32);
  assert.deepEqual(nextStart, [
    { type: "speech-start", channel: "system", at: 3176, prob: 0.85 },
  ]);

  // Early speech on another channel clamps pre-roll >= 0
  const earlyStart = gate.push("mic", 64, 0.8, 32);
  assert.deepEqual(earlyStart, [
    { type: "speech-start", channel: "mic", at: 0, prob: 0.8 },
  ]);
});

test("gate-policy: hysteresis deadband, multi-channel isolation, and reset", () => {
  const gate = createSpeechGate();

  // Idle frame in [offProb=0.35, onProb=0.5) must not start speech
  assert.deepEqual(gate.push("mic", 0, 0.42, 32), []);
  assert.equal(gate.isSpeaking("mic"), false);

  // Start mic at 500 ms; system stays idle
  assert.equal(gate.push("mic", 500, 0.75, 32)[0].type, "speech-start");
  assert.equal(gate.isSpeaking("mic"), true);
  assert.equal(gate.isSpeaking("system"), false);

  // Deadband prob=0.42 while voiced must not advance silence even over 700 ms
  for (let i = 1; i <= 25; i++) {
    assert.deepEqual(gate.push("mic", 500 + i * 32, 0.42, 32), []);
  }
  assert.equal(gate.isSpeaking("mic"), true);

  gate.reset("mic");
  assert.equal(gate.isSpeaking("mic"), false);
});

test("gate-policy: 12 s soft-max + 250 ms pause cuts with reason soft-max", () => {
  const gate = createSpeechGate(DEFAULT_GATE_POLICY);

  // Contrast: < 12 s (11_520 ms) followed by 256 ms silence does NOT end early
  assert.equal(gate.push("system", 0, 0.9, 32)[0].type, "speech-start");
  for (let t = 32; t < 11_520; t += 32) {
    assert.equal(gate.push("system", t, 0.85, 32).length, 0);
  }
  for (let t = 11_520; t < 11_520 + 256; t += 32) {
    assert.equal(gate.push("system", t, 0.1, 32).length, 0);
  }
  assert.equal(gate.isSpeaking("system"), true);

  // Resume speech past 12 s (to 12_512 ms voiced span)
  for (let t = 11_520 + 256; t < 12_512; t += 32) {
    assert.equal(gate.push("system", t, 0.85, 32).length, 0);
  }

  // 7 frames = 224 ms (< softPauseMs 250) stays open; 8th frame = 256 ms triggers soft-max
  for (let i = 0; i < 7; i++) {
    assert.equal(gate.push("system", 12_512 + i * 32, 0.1, 32).length, 0);
  }
  const endEvents = gate.push("system", 12_512 + 7 * 32, 0.1, 32);
  assert.deepEqual(endEvents, [
    { type: "speech-end", channel: "system", at: 12_512 + 200, reason: "soft-max" },
  ]);
  assert.equal(gate.isSpeaking("system"), false);
});

test("gate-policy: 20 s hard-max cuts at lowest-probability frame in last 4 s and keeps tail speech", () => {
  const gate = createSpeechGate(DEFAULT_GATE_POLICY);
  const events = [];

  for (let t = 0; t < 20_000; t += 32) {
    let prob = 0.9;
    // Dip outside the last 4 s window (at 4000 ms): must be ignored by hard-max search
    if (t === 4_000) prob = 0.05;
    // Lowest dip inside [16000, 20000] at 17600..17632 ms
    if (t === 17_600) prob = 0.36;
    events.push(...gate.push("system", t, prob, 32));
  }

  assert.deepEqual(events, [
    { type: "speech-start", channel: "system", at: 0, prob: 0.9 },
    { type: "speech-end", channel: "system", at: 17_632, reason: "hard-max" },
    { type: "speech-start", channel: "system", at: 17_632, prob: 0.9 },
  ]);
  assert.equal(gate.isSpeaking("system"), true);

  // When lowest-prob frame IS the very final frame at 19_968..20_000, no trailing speech-start emits
  gate.reset("system");
  const edgeEvents = [];
  for (let t = 0; t < 20_000; t += 32) {
    const prob = t === 19_968 ? 0.38 : 0.9;
    edgeEvents.push(...gate.push("system", t, prob, 32));
  }
  assert.deepEqual(edgeEvents, [
    { type: "speech-start", channel: "system", at: 0, prob: 0.9 },
    { type: "speech-end", channel: "system", at: 20_000, reason: "hard-max" },
  ]);
  assert.equal(gate.isSpeaking("system"), false);
});

test("gate-policy: flush emits speech-end with reason flush and respects post-roll on trailing silence", () => {
  const gate = createSpeechGate();
  gate.push("mic", 1_000, 0.9, 32); // start at 800, voiced ends at 1032
  gate.push("mic", 1_032, 0.9, 32); // voiced ends at 1064

  assert.deepEqual(gate.flush(1_500, "mic"), [
    { type: "speech-end", channel: "mic", at: 1_500, reason: "flush" },
  ]);
  assert.deepEqual(gate.flush(1_600, "mic"), []);

  // Active speech followed by 320 ms silence before flush trims at lastVoicedEnd + 200
  gate.push("system", 2_000, 0.9, 32); // voiced ends at 2032
  for (let i = 0; i < 10; i++) gate.push("system", 2_032 + i * 32, 0.1, 32);
  assert.deepEqual(gate.flush(3_000, "system"), [
    { type: "speech-end", channel: "system", at: 2_232, reason: "flush" },
  ]);
});

test("silero-vad: runs 512+64 context, [2,1,128] state, int64 sr, and 20 ms -> 32 ms windowing", async () => {
  const dummyBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const dummySha = await sha256Hex(dummyBytes);
  const cache = makeMemoryCache();
  await cache.set("silero-vad-v5.1.2", dummyBytes);

  const runs = [];
  const ort = makeMockOrt((feeds, MockTensor) => {
    runs.push({
      inputDims: [...feeds.input.dims],
      inputCopy: new Float32Array(feeds.input.data),
      stateDims: [...feeds.state.dims],
      stateCopy: new Float32Array(feeds.state.data),
      srType: feeds.sr.type,
      srVal: feeds.sr.data[0],
    });
    const nextState = new Float32Array(SILERO_STATE_SIZE).fill(runs.length * 0.25);
    const prob = runs.length >= 2 && runs.length <= 5 ? 0.9 : 0.1;
    return {
      output: new MockTensor("float32", new Float32Array([prob]), [1, 1]),
      stateN: new MockTensor("float32", nextState, [2, 1, 128]),
    };
  });

  const busEvents = [];
  const off = speechBus.on("gate", (ev) => busEvents.push(ev));
  try {
    const vadGate = createVadGate({
      channel: "system",
      cache,
      ort,
      model: {
        id: "silero-vad-v5.1.2",
        name: "silero_vad_v5.onnx",
        url: "https://example.invalid/silero.onnx",
        size: dummyBytes.byteLength,
        sha256: dummySha,
        maxBytes: 1024,
      },
      fetcher() {
        throw new Error("cache hit must not fetch");
      },
    });

    // Feed 5 frames * 320 samples (20 ms each = 100 ms = 1600 samples -> 3 full 512-sample windows)
    for (let i = 0; i < 5; i++) {
      const frame = new Int16Array(320);
      for (let j = 0; j < 320; j++) frame[j] = (i * 320 + j + 1) % 30000;
      await vadGate.pushFrame({ channel: "system", at: i * 20, sampleRate: 16_000, samples: frame });
    }

    assert.equal(runs.length, 3);
    assert.deepEqual(runs[0].inputDims, [1, SILERO_INPUT_SAMPLES]);
    assert.deepEqual(runs[0].stateDims, [2, 1, 128]);
    assert.equal(runs[0].srType, "int64");
    assert.equal(runs[0].srVal, 16000n);

    // First window prepends 64 zeros; initial state is all zeros
    assert.equal(runs[0].inputCopy.subarray(0, SILERO_CONTEXT_SAMPLES).every((v) => v === 0), true);
    assert.equal(runs[0].stateCopy.every((v) => v === 0), true);

    // Second window prepends last 64 samples of first window and feeds stateN from run 1
    assert.deepEqual(
      runs[1].inputCopy.subarray(0, SILERO_CONTEXT_SAMPLES),
      runs[0].inputCopy.subarray(SILERO_WINDOW_SAMPLES, SILERO_INPUT_SAMPLES),
    );
    assert.equal(runs[1].stateCopy[0], 0.25);

    assert.equal(busEvents[0].type, "gate-health");
    assert.equal(busEvents[0].vad, "silero");
    assert.equal(busEvents.some((e) => e.type === "speech-start" && e.channel === "system"), true);

    await vadGate.flush(100);
    assert.equal(busEvents.some((e) => e.type === "speech-end" && e.reason === "flush"), true);
    await vadGate.dispose();
  } finally {
    off();
  }
});

test("silero-vad: caches verified downloads, rejects corrupt payloads, and never hits network in privacy mode", async () => {
  const bytes = new Uint8Array(64).map((_, i) => i + 1);
  const sha = await sha256Hex(bytes);
  const model = {
    id: "silero-test",
    name: "silero.onnx",
    url: "https://models.example.test/silero.onnx",
    size: bytes.byteLength,
    sha256: sha,
    maxBytes: 1024,
  };
  const cache = makeMemoryCache();
  let fetchCalls = 0;

  // 1. Privacy mode with cold cache: zero fetch calls, degrades cleanly to energy VAD
  const busEvents = [];
  const off = speechBus.on("gate", (ev) => busEvents.push(ev));
  try {
    const privacyGate = createVadGate({
      channel: "mic",
      privacy: true,
      model,
      cache,
      fetcher() {
        fetchCalls++;
        return new Response(bytes);
      },
    });
    const initResult = await privacyGate.init();
    assert.equal(initResult.vad, "energy");
    assert.equal(fetchCalls, 0);
    assert.deepEqual(busEvents, [{ type: "gate-health", channel: "mic", vad: "energy", level: 0 }]);

    // Energy fallback still triggers speech-start on voiced audio and speech-end on silence
    const loud = makeInt16Frame(320, 0.2);
    const quiet = makeInt16Frame(320, 0);
    for (let i = 0; i < 10; i++) {
      await privacyGate.pushFrame({ channel: "mic", at: i * 20, sampleRate: 16_000, samples: loud });
    }
    for (let i = 10; i < 45; i++) {
      await privacyGate.pushFrame({ channel: "mic", at: i * 20, sampleRate: 16_000, samples: quiet });
    }
    assert.equal(busEvents.some((e) => e.type === "speech-start" && e.channel === "mic"), true);
    assert.equal(busEvents.some((e) => e.type === "speech-end" && e.channel === "mic" && e.reason === "pause"), true);
    await privacyGate.dispose();
  } finally {
    off();
  }

  // 2. Corrupt checksum does not populate cache
  await assert.rejects(
    loadSileroModelBytes({
      model,
      cache,
      fetcher: async () => new Response(new Uint8Array(bytes.length)),
    }),
    /checksum/i,
  );
  assert.equal(cache.map.size, 0);

  // 3. Valid download populates cache; later privacy-mode load hits cache offline
  const downloaded = await loadSileroModelBytes({
    model,
    cache,
    fetcher: async () => {
      fetchCalls++;
      return new Response(bytes);
    },
  });
  assert.deepEqual(downloaded, bytes);
  assert.equal(fetchCalls, 1);

  const cachedInPrivacy = await loadSileroModelBytes({
    model,
    privacy: true,
    cache,
    fetcher() {
      throw new Error("should not call fetcher when cached");
    },
  });
  assert.deepEqual(cachedInPrivacy, bytes);
});

test("silero-vad: mid-stream ONNX failure falls back to energy VAD and emits gate-health", async () => {
  const dummyBytes = new Uint8Array([9, 8, 7, 6]);
  const dummySha = await sha256Hex(dummyBytes);
  const cache = makeMemoryCache();
  await cache.set("silero-vad-v5.1.2", dummyBytes);

  let inferCalls = 0;
  const ort = makeMockOrt((_feeds, MockTensor) => {
    inferCalls++;
    if (inferCalls >= 2) throw new Error("WASM runtime fault");
    return {
      output: new MockTensor("float32", new Float32Array([0.8]), [1, 1]),
      stateN: new MockTensor("float32", new Float32Array(SILERO_STATE_SIZE), [2, 1, 128]),
    };
  });

  const emitted = [];
  const off = speechBus.on("gate", (ev) => emitted.push(ev));
  try {
    const vadGate = createVadGate({
      channel: "system",
      cache,
      ort,
      model: {
        id: "silero-vad-v5.1.2",
        name: "silero.onnx",
        url: "https://example.invalid/silero.onnx",
        size: dummyBytes.byteLength,
        sha256: dummySha,
        maxBytes: 1024,
      },
    });

    const loud = makeInt16Frame(320, 0.25);
    // 4 * 320 = 1280 samples -> 2 full 512-sample windows (run 1 succeeds, run 2 throws and degrades)
    for (let i = 0; i < 4; i++) {
      await vadGate.pushFrame({ channel: "system", at: i * 20, sampleRate: 16_000, samples: loud });
    }

    assert.equal(vadGate.status().vad, "energy");
    assert.match(vadGate.status().fallbackReason ?? "", /WASM runtime fault/);
    const healthEvents = emitted.filter((e) => e.type === "gate-health");
    assert.equal(healthEvents[0].vad, "silero");
    assert.equal(healthEvents.some((e) => e.vad === "energy" && e.level > 0), true);
    await vadGate.dispose();
  } finally {
    off();
  }
});

test("gate-worker: handles init, frame, flush, and energy fallback messages", async () => {
  const posted = [];
  const endpoint = {
    onmessage: null,
    postMessage(msg) {
      posted.push(msg);
    },
  };
  attachGateWorker(endpoint);

  // Trigger offline privacy fallback inside worker
  await endpoint.onmessage({
    data: {
      type: "init",
      channel: "mic",
      privacy: true,
      modelUrl: "https://models.example.invalid/silero.onnx",
    },
  });
  assert.equal(posted[0].type, "gate");
  assert.deepEqual(posted[0].event, { type: "gate-health", channel: "mic", vad: "energy", level: 0 });
  assert.equal(posted[1].type, "ready");
  assert.equal(posted[1].vad, "energy");

  const loud = makeInt16Frame(320, 0.2);
  for (let i = 0; i < 4; i++) {
    await endpoint.onmessage({
      data: { type: "frame", channel: "mic", at: i * 20, sampleRate: 16_000, samples: loud },
    });
  }
  await endpoint.onmessage({ data: { type: "flush", id: 42, at: 120 } });

  assert.equal(posted.some((m) => m.type === "gate" && m.event.type === "speech-start"), true);
  assert.equal(posted.some((m) => m.type === "gate" && m.event.type === "speech-end" && m.event.reason === "flush"), true);
  assert.deepEqual(posted.at(-1), { type: "flushed", id: 42 });

  await endpoint.onmessage({ data: { type: "dispose" } });
});

test("audio-capture: unified MonoMs clock stays monotonic and dual-track debug recorder exports valid WAVs", () => {
  // Monotonic clock with AudioContext currentTime and backward jitter clamping
  let perfNow = 5_000;
  const ctx = { currentTime: 0.1 };
  const clock = createAudioClock(ctx, () => perfNow);
  const t1 = clock.toMonoMs(0.1);
  assert.equal(t1, 5_000);

  ctx.currentTime = 0.2;
  perfNow = 5_100;
  assert.equal(clock.toMonoMs(0.2), 5_100);

  // Backward audioTimeSec jitter must never move MonoMs backwards
  assert.equal(clock.toMonoMs(0.15), 5_100);

  // getOutputTimestamp calibration
  const tsClock = createAudioClock(
    {
      currentTime: 1.0,
      getOutputTimestamp: () => ({ contextTime: 0.95, performanceTime: 9_950 }),
    },
    () => 10_000,
  );
  assert.equal(tsClock.toMonoMs(1.0), 10_000);

  // Dual-track debug flag + MediaStream constraints
  assert.equal(isDualTrackDebugEnabled(), false);
  globalThis.__GLOSS_DUAL_TRACK_DEBUG__ = true;
  assert.equal(isDualTrackDebugEnabled(), true);
  assert.equal(isDualTrackDebugEnabled(false), false);

  const constraints = dualTrackConstraints("mic-1");
  assert.equal(constraints.raw.audio.noiseSuppression, false);
  assert.equal(constraints.raw.audio.autoGainControl, false);
  assert.equal(constraints.processed.audio.noiseSuppression, true);
  assert.equal(constraints.processed.audio.autoGainControl, true);

  // Dual-track recorder WAV encoding + duration cap + cleanup
  const rec = createDualTrackRecorder({ sampleRate: 16_000, maxDurationSec: 1, startedAt: 100 });
  const chunk = makeInt16Frame(8_000, 0.25);
  rec.push("raw", chunk);
  rec.push("raw", chunk);
  rec.push("raw", chunk); // exceeds 1 s cap (16000 samples) -> truncated at 16000
  rec.push("processed", chunk);

  const snap = rec.snapshot();
  assert.equal(snap.sampleRate, 16_000);
  assert.equal(snap.startedAt, 100);
  assert.equal(snap.durationMs, 500);
  assert.equal(snap.raw.byteLength, 44 + 16_000 * 2);
  assert.equal(snap.processed.byteLength, 44 + 8_000 * 2);

  const decodedProc = wavSamples(Buffer.from(snap.processed));
  assert.equal(decodedProc.rate, 16_000);
  assert.equal(decodedProc.samples.length, 8_000);
  assert.equal(getLastDualTrackDebugRecording(), null);

  rec.clear();
  assert.equal(encodeInt16Wav([], 16_000).byteLength, 44);
});

test("audio-capture: captureAudio with speechPipeline v2 emits MonoMs PcmFrames, gate events, and dual-track debug WAVs", async () => {
  const prevAudioContext = globalThis.AudioContext;
  const prevAudioWorkletNode = globalThis.AudioWorkletNode;
  const prevMediaStream = globalThis.MediaStream;
  const prevWorker = globalThis.Worker;
  const prevNavigator = globalThis.navigator;

  const stoppedTracks = [];
  const makeTrack = (label) => ({
    label,
    getSettings: () => ({ deviceId: "mic-dev-1" }),
    stop() {
      stoppedTracks.push(label);
    },
  });
  const makeStream = (tracks) => ({
    getTracks: () => tracks,
    getAudioTracks: () => tracks,
  });

  const nodes = [];
  const workerMsgs = [];
  let workerInstance;

  try {
    globalThis.MediaStream = class MockMediaStream {
      constructor(tracks) {
        this.tracks = tracks;
      }
      getTracks() {
        return this.tracks;
      }
      getAudioTracks() {
        return this.tracks;
      }
    };
    globalThis.AudioContext = class MockAudioContext {
      constructor() {
        this.currentTime = 0;
        this.sampleRate = 16_000;
        this.destination = {};
        this.audioWorklet = { addModule: async () => {} };
      }
      async resume() {}
      async close() {}
      createMediaStreamSource(stream) {
        return { stream, connect() {}, disconnect() {} };
      }
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
    };
    globalThis.AudioWorkletNode = class MockAudioWorkletNode {
      constructor() {
        this.port = {
          onmessage: null,
          postMessage: (msg) => {
            if (msg === "flush") {
              queueMicrotask(() => this.port.onmessage?.({ data: { type: "flushed" } }));
            }
          },
        };
        nodes.push(this);
      }
      connect() {}
      disconnect() {}
    };
    globalThis.Worker = class MockWorker {
      constructor() {
        this.onmessage = null;
        this.onerror = null;
        workerInstance = this;
      }
      postMessage(msg) {
        workerMsgs.push(msg);
        if (msg.type === "init") {
          queueMicrotask(() => this.onmessage?.({
            data: { type: "gate", event: { type: "gate-health", channel: msg.channel, vad: "energy", level: 0 } },
          }));
        } else if (msg.type === "flush") {
          queueMicrotask(() => this.onmessage?.({ data: { type: "flushed", id: msg.id } }));
        }
      }
      terminate() {}
    };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => makeStream([makeTrack("raw-mic")]),
        },
      },
    });

    const frames = [];
    const gates = [];
    const offBus = speechBus.on("gate", (ev) => gates.push(ev));
    let completed = null;
    try {
      const stop = await captureAudio(
        makeStream([makeTrack("proc-mic")]),
        () => {
          throw new Error("v1 chunk callback must not run in v2 mode");
        },
        "adaptive",
        undefined,
        {
          speechPipeline: "v2",
          channel: "mic",
          privacy: true,
          onFrame: (f) => frames.push(f),
          dualTrackDebug: {
            enabled: true,
            onComplete: (rec) => {
              completed = rec;
            },
          },
        },
      );

      assert.equal(nodes.length, 2);
      const [procNode, rawNode] = nodes;
      const procSamples = makeInt16Frame(320, 0.25);
      const rawSamples = makeInt16Frame(320, 0.15);
      procNode.port.onmessage({ data: { type: "frame", samples: procSamples, audioTimeSec: 0.02 } });
      rawNode.port.onmessage({ data: { type: "frame", samples: rawSamples, audioTimeSec: 0.02 } });
      procNode.port.onmessage({ data: { type: "frame", samples: procSamples, audioTimeSec: 0.04 } });

      await stop();
    } finally {
      offBus();
    }

    assert.ok(workerInstance);
    assert.equal(frames.length, 2);
    assert.equal(frames[0].channel, "mic");
    assert.equal(frames[0].sampleRate, 16_000);
    assert.equal(frames[0].samples.length, 320);
    assert.ok(frames[1].at >= frames[0].at + 19);
    assert.equal(gates[0].type, "gate-health");
    assert.equal(workerMsgs[0].type, "init");
    assert.equal(workerMsgs.filter((m) => m.type === "frame").length, 2);
    assert.ok(completed);
    assert.equal(completed.processed.byteLength, 44 + 640 * 2);
    assert.equal(completed.raw.byteLength, 44 + 320 * 2);
    assert.equal(getLastDualTrackDebugRecording(), completed);
    assert.deepEqual(stoppedTracks.sort(), ["proc-mic", "raw-mic"]);
  } finally {
    globalThis.AudioContext = prevAudioContext;
    globalThis.AudioWorkletNode = prevAudioWorkletNode;
    globalThis.MediaStream = prevMediaStream;
    globalThis.Worker = prevWorker;
    if (prevNavigator !== undefined) {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    }
  }
});
