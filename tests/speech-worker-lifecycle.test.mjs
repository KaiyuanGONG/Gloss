import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { captureAudioV2 } from "../src/lib/audio-capture.ts";
import { attachGateWorker } from "../src/lib/speech/gate-worker.mjs";
import { createVadGate, SILERO_STATE_SIZE } from "../src/lib/speech/silero-vad.mjs";

const cache = { async get() { return null; }, async set() {} };
const frame = (i, voiced = true) => ({
  type: "frame", at: i * 20, channel: "mic", samples: new Int16Array(320).fill(voiced ? 9000 : 0),
});

function runtime(run) {
  const counts = { tensors: 0, sessions: 0, runs: 0 };
  const ort = {
    Tensor: class {
      constructor() { counts.tensors++; }
      dispose() { counts.tensors--; }
    },
    InferenceSession: {
      async create() {
        counts.sessions++;
        return {
          async run() {
            counts.runs++;
            return { output: { data: [run()] }, stateN: { data: new Float32Array(SILERO_STATE_SIZE) } };
          },
          async release() { counts.sessions--; },
        };
      },
    },
  };
  return { counts, ort };
}

test("A cold Worker gates live frames before model readiness and switches to Silero without dropping or duplicating speech", async () => {
  for (const loadFrames of [2, 160, 300]) {
    const ready = Promise.withResolvers(), messages = [];
    const { ort, counts } = runtime(() => 0.9);
    const endpoint = { postMessage: m => messages.push(m) };
    attachGateWorker(endpoint, {
      createGate: opts => createVadGate({ ...opts, cache, ort, fetcher: () => ready.promise }),
    });
    const post = data => endpoint.onmessage({ data });
    const starting = post({ type: "init", channel: "mic", modelUrl: "https://example.invalid/model" });
    let completed = 0;
    for (let i = 0; i < loadFrames; i++) void post({ ...frame(i), seq: i + 1 }).then(() => completed++);
    await tick();
    assert.equal(completed, loadFrames, "no PCM backlog while the model is unavailable");
    assert.deepEqual(messages.filter(m => m.type === "processed").map(m => m.seq),
      Array.from({ length: Math.floor(loadFrames / 25) }, (_, i) => (i + 1) * 25));
    assert.equal(messages.filter(m => m.event?.type === "speech-start").length, 1);
    assert.ok(messages.some(m => m.event?.vad === "energy"));
    ready.resolve(new Response(new Uint8Array([1, 2, 3])));
    await starting;
    assert.ok(messages.some(m => m.type === "ready" && m.vad === "silero"));
    for (let i = loadFrames; i < loadFrames + 5; i++) await post(frame(i));
    assert.ok(counts.runs >= 3);
    await post({ type: "flush", at: (loadFrames + 5) * 20, id: 8 });
    assert.deepEqual(messages.filter(m => m.event?.type.startsWith("speech-")).map(m => m.event.type),
      ["speech-start", "speech-end"]);
    assert.deepEqual(messages.at(-1), { type: "flushed", id: 8 });
    await post({ type: "dispose" });
    assert.equal(counts.sessions, 0);
    assert.equal(counts.tensors, 0);
  }
});

test("Flush and disposal finish during a pending download, including when capture has just started", async () => {
  for (const count of [2, 160, 300]) {
    let signal;
    const events = [];
    const gate = createVadGate({
      channel: "mic", cache, bus: null, onEvent: e => events.push(e),
      fetcher: (_, init) => new Promise((_, reject) => {
        signal = init.signal;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    });
    const starting = gate.init();
    for (let i = 0; i < count; i++) await gate.pushFrame(frame(i));
    const ends = await gate.flush(count * 20);
    assert.equal(ends[0].reason, "flush");
    const emitted = events.length;
    await gate.dispose();
    assert.equal(signal.aborted, true);
    await starting;
    assert.deepEqual(await gate.pushFrame(frame(count)), []);
    assert.deepEqual(await gate.flush(count * 20), []);
    assert.equal(events.length, emitted, "disposed gates must not publish late health events");
  }
});

test("A failed Silero inference releases both input tensors, the sample-rate tensor and the session", async () => {
  const { ort, counts } = runtime(() => { throw new Error("Inference failure"); });
  const gate = createVadGate({ bus: null, ort, modelBytes: new Uint8Array([1]) });
  await gate.init();
  await gate.pushFrame(frame(0));
  await gate.pushFrame(frame(1));
  assert.equal(gate.status().vad, "energy");
  assert.deepEqual(counts, { tensors: 0, sessions: 0, runs: 1 });
  await gate.dispose();
});

test("Capture cancels stale initialization and releases Worker, tracks and Web Audio on errors or privacy changes", { timeout: 5000 }, async t => {
  const keys = ["MediaStream", "AudioContext", "AudioWorkletNode", "Worker"];
  const saved = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  t.after(() => keys.forEach((key, i) => {
    if (saved[i]) Object.defineProperty(globalThis, key, saved[i]);
    else delete globalThis[key];
  }));
  for (const fault of ["init", "flush", "during-init", "during-capture", "during-flush", "stalled", "stalled-open", "healthy"]) {
    const controller = new AbortController();
    const ready = Promise.withResolvers();
    const events = [], messages = [];
    const releases = { worker: 0, track: 0, context: 0, worklet: 0, source: 0, gain: 0 };
    let port, worker;
    globalThis.MediaStream = class {
      getTracks() { return [{ stop() { releases.track++; } }]; }
      getAudioTracks() { return this.getTracks(); }
    };
    globalThis.AudioContext = class {
      currentTime = 0;
      audioWorklet = { addModule: () => ready.promise };
      async resume() {}
      async close() { releases.context++; }
      createMediaStreamSource() { return { connect() {}, disconnect() { releases.source++; } }; }
      createGain() { return { gain: { value: 1 }, connect() {}, disconnect() { releases.gain++; } }; }
    };
    globalThis.AudioWorkletNode = class {
      constructor() {
        this.port = port = { postMessage: () => queueMicrotask(() => port.onmessage({ data: "flushed" })) };
      }
      connect() {}
      disconnect() { releases.worklet++; }
    };
    globalThis.Worker = class {
      constructor() { worker = this; }
      postMessage({ type, seq, at }) {
        messages.push(type);
        if (fault === "stalled-open" && seq === 1) {
          this.onmessage({ data: { type: "gate", event: { type: "speech-start", channel: "mic", at, prob: 1 } } });
        }
        if ((fault === "healthy" || (fault === "stalled-open" && seq <= 25)) && seq % 25 === 0) {
          this.onmessage({ data: { type: "processed", seq } });
        }
        if (fault === "healthy" && type === "flush") this.onmessage({ data: { type: "flushed", id: 1 } });
        if (type !== fault) return;
        if (fault === "init") throw new Error("Worker init post failed");
        queueMicrotask(() => this.onerror(new Error("Worker crashed while flushing")));
      }
      terminate() { releases.worker++; }
    };

    const setup = captureAudioV2(new MediaStream(), {
      channel: "mic", privacy: !fault.startsWith("during-"), signal: controller.signal,
      onGateEvent: e => events.push(e),
    });
    if (fault === "during-init") controller.abort();
    ready.resolve();
    if (fault === "during-init") {
      await assert.rejects(setup, { name: "AbortError" });
      assert.deepEqual(messages, [], "never post a stale non-private init to the model Worker");
      assert.equal(releases.track, 1);
      assert.equal(releases.context, 1);
      continue;
    }
    const stop = await setup;
    if (fault.startsWith("stalled") || fault === "healthy") {
      // The first phrase is over by the time the worker timeout is reached.
      // The fallback must recover it from unprocessed frames.
      for (let i = 0; i < 300; i++) {
        port.onmessage({ data: { ...frame(i, i < 50 || (i >= 160 && i < 200)), audioTimeSec: i * 0.02 } });
      }
      await tick();
      if (fault === "healthy") {
        assert.equal(releases.worker, 0);
        assert.equal(messages.filter(m => m === "frame").length, 300);
      } else {
        assert.equal(releases.worker, 1);
        const before = events.length;
        worker.onmessage({ data: { type: "gate", event: { type: "speech-start", at: 0, channel: "mic" } } });
        assert.equal(events.length, before, "ignore messages from the retired worker");
        const boundaries = events.filter(e => e.type.startsWith("speech-"));
        assert.deepEqual(boundaries.map(e => e.type), Array.from({ length: fault === "stalled" ? 2 : 3 },
          () => ["speech-start", "speech-end"]).flat());
        for (let i = 1; i < boundaries.length; i++) assert.ok(boundaries[i].at >= boundaries[i - 1].at);
      }
      await stop();
      assert.equal(releases.worker, 1);
      continue;
    }
    if (fault === "during-capture" || fault === "during-flush") {
      if (fault === "during-flush") {
        void stop();
        await tick();
      }
      controller.abort();
      assert.equal(releases.worker, 1, "privacy must terminate the Worker synchronously");
      assert.deepEqual(messages, fault === "during-flush" ? ["init", "flush"] : ["init"]);
      await stop();
      assert.deepEqual(releases, { worker: 1, track: 1, context: 1, worklet: 1, source: 1, gain: 1 });
      continue;
    }
    for (let i = 0; i < 4; i++) port.onmessage({ data: { ...frame(i), audioTimeSec: i * 0.02 } });
    await Promise.all([stop(), stop()]);
    await tick();
    assert.deepEqual(releases, { worker: 1, track: 1, context: 1, worklet: 1, source: 1, gain: 1 });
    if (fault === "init") {
      assert.deepEqual(messages, ["init"]);
      assert.deepEqual(events.filter(e => e.type.startsWith("speech-")).map(e => e.type), ["speech-start", "speech-end"]);
    } else {
      assert.equal(messages.at(-1), "flush");
      assert.deepEqual(events, [], "a closing capture must not start a fallback gate");
    }
  }
});
