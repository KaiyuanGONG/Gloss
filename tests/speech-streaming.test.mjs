import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { listenSafe } from "./fixtures/loopback.mjs";
import {
  AudioRingBuffer,
  StreamingEngine,
  STREAMING_STATES,
  trimTranscriptOverlap,
} from "../src/lib/speech/streaming-base.mjs";
import {
  OPENAI_LIVE_CAPS,
  OPENAI_LIVE_ENGINE_ID,
  OpenAiLiveEngine,
  buildSessionUpdate,
  registerOpenAiLiveEngine,
  sanitizeTranscriptionKeywords,
  sanitizeTranscriptionLanguages,
  upsample16kTo24k,
} from "../src/lib/speech/engines/openai-live.mjs";
import {
  ASSEMBLYAI_STREAMING_CAPS,
  ASSEMBLYAI_STREAMING_ENGINE_ID,
  SONIOX_STREAMING_CAPS,
  SONIOX_STREAMING_ENGINE_ID,
  createAssemblyAiStreamingEngine,
  createSonioxStreamingEngine,
  registerStreamingPlaceholders,
} from "../src/lib/speech/engines/streaming-placeholder.mjs";
import {
  clearSpeechEngines,
  hasSpeechEngine,
  listSpeechEngines,
} from "../src/lib/speech/registry.mjs";
import { replayAudio } from "../scripts/bench/replay.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = mkdtempSync(path.join(tmpdir(), "gloss-speech-streaming-test-"));
process.env.GLOSS_DATA_DIR = tempDir;
process.env.GLOSS_LIBRARY_DIR = path.join(tempDir, "library");

// The proxy imports config at module load. Never let this test write to the real data directory.
const configMod = await import("../server/config.mjs");
assert.equal(configMod.dataDir, tempDir);
const { acceptWebSocket } = await import("../server/speech-realtime-proxy.mjs");
const appMod = await import("../server/app.mjs");

test.after(() => {
  if (path.resolve(tempDir).startsWith(path.resolve(tmpdir()) + path.sep)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 3000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await sleep(10);
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

function makeFrame(at, value = 0, sampleRate = 16_000, length = 320, channel = "system") {
  const samples = new Int16Array(length);
  samples.fill(value);
  return { channel, at, sampleRate, samples };
}

function makeMarkerFrame(at, marker, channel = "system") {
  const samples = new Int16Array(320);
  samples.fill(marker);
  return { channel, at, sampleRate: 16_000, samples };
}

function decodePcm16Base64(b64) {
  const buf = Buffer.from(b64, "base64");
  const out = new Int16Array(buf.byteLength / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

async function createMockWsServer(onConnection) {
  const connections = new Set();
  const server = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  server.on("upgrade", (req, socket, head) => {
    const ws = acceptWebSocket(req, socket, head, {
      selectProtocol: (offered) => offered[0] ?? null,
    });
    if (!ws) return;
    connections.add(ws);
    ws.on("close", () => connections.delete(ws));
    onConnection(ws, req);
  });
  await listenSafe(server);
  const addr = server.address();
  return {
    url: `ws://127.0.0.1:${addr.port}/v1/realtime?intent=transcription`,
    port: addr.port,
    close: async () => {
      for (const ws of [...connections]) ws.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

class FakeControllableWs {
  constructor() {
    this.readyState = 0;
    this.bufferedAmount = 0;
    this.sent = [];
    this._listeners = new Map();
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }
  _emit(type, event = {}) {
    for (const fn of [...(this._listeners.get(type) ?? [])]) fn(event);
  }
  open() {
    this.readyState = 1;
    this._emit("open", {});
  }
  send(data) {
    this.sent.push(data);
  }
  message(payload) {
    this._emit("message", { data: typeof payload === "string" ? payload : JSON.stringify(payload) });
  }
  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this._emit("close", { code, reason });
  }
}

test("streaming modules stay pure JS with zero node: imports", () => {
  const files = [
    "src/lib/speech/streaming-base.mjs",
    "src/lib/speech/engines/openai-live.mjs",
    "src/lib/speech/engines/streaming-placeholder.mjs",
  ];
  for (const rel of files) {
    const src = readFileSync(path.join(rootDir, rel), "utf8");
    assert.doesNotMatch(src, /["']node:/, `${rel} must not import node: modules`);
  }
  assert.deepEqual(STREAMING_STATES, ["connecting", "open", "draining", "closed"]);
});

test("session.update config preserves ordered languages, sanitizes keywords without names, and disables turn detection", async () => {
  assert.deepEqual(sanitizeTranscriptionLanguages(["fr", "en", "fr", "auto", "en-fr", "zh_CN"]), [
    "fr",
    "en",
    "zh-cn",
  ]);
  assert.deepEqual(
    sanitizeTranscriptionKeywords(["Gloss", "Marc", "ONNX\nruntime", "foo<bar>", "gloss"], {
      excludeNames: ["marc"],
    }),
    ["Gloss", "ONNX runtime", "foobar"],
  );

  const received = [];
  const server = await createMockWsServer((ws) => {
    ws.on("message", (raw) => received.push(JSON.parse(raw)));
  });

  try {
    const engine = new OpenAiLiveEngine({
      proxyUrl: server.url,
      excludeNames: ["Marc"],
    });
    assert.equal(engine.state, "closed");
    await engine.start(
      {
        meetingId: "mtg_cfg",
        channel: "system",
        languages: ["fr", "en", "auto", "fr"],
        keywords: ["Gloss", "Marc", "ONNX\nruntime", "x<y>z", "gloss"],
        context: "Quarterly French architecture review.",
        credentials: { mode: "server-proxy" },
      },
      () => {},
    );
    assert.equal(engine.state, "open");
    await waitFor(() => received.length >= 1, 1500, "session.update");

    const update = received[0];
    assert.equal(update.type, "session.update");
    assert.equal(update.session.type, "transcription");
    assert.deepEqual(update.session.audio.input.format, { type: "audio/pcm", rate: 24000 });
    assert.equal(update.session.audio.input.turn_detection, null);
    assert.deepEqual(update.session.audio.input.transcription, {
      model: "gpt-live-transcribe",
      languages: ["fr", "en"],
      keywords: ["Gloss", "ONNX runtime", "xyz"],
      prompt: "Quarterly French architecture review.",
      delay: "low",
    });

    const directUpdate = buildSessionUpdate(
      { languages: ["fr", "en"], keywords: ["API"], context: "x".repeat(500) },
      { excludeNames: [] },
    );
    assert.equal(directUpdate.session.audio.input.transcription.prompt.length, 400);

    await engine.stop("user");
    assert.equal(engine.state, "closed");
  } finally {
    await server.close();
  }
});

test("16 kHz -> 24 kHz upsampler is click-free and engine only sends speech spans with +-200 ms roll", async () => {
  // Unit assertions on upsampler: 320 -> 480, DC invariance, chunk continuity.
  const dc = new Int16Array(320).fill(1234);
  const dcUp = upsample16kTo24k(dc);
  assert.equal(dcUp.length, 480);
  assert.ok(dcUp.every((s) => s === 1234));

  const sineFull = new Int16Array(1600);
  for (let i = 0; i < sineFull.length; i++) {
    sineFull[i] = Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / 16_000));
  }
  const fullUp = upsample16kTo24k(sineFull);
  assert.equal(fullUp.length, 2400);

  const chunked = new Int16Array(2400);
  let prev = null;
  for (let i = 0; i < 5; i++) {
    const slice = sineFull.subarray(i * 320, (i + 1) * 320);
    const up = upsample16kTo24k(slice, prev);
    chunked.set(up, i * 480);
    prev = slice[slice.length - 1];
  }
  assert.deepEqual(chunked, fullUp);

  // Streaming gate span test: 1000 ms outside + 400 ms speech + 600 ms outside -> sends [800..1600 ms].
  const events = [];
  const server = await createMockWsServer((ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw);
      events.push(msg);
      if (msg.type === "input_audio_buffer.commit") {
        ws.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "item_span_1" }));
        ws.send(
          JSON.stringify({
            type: "conversation.item.input_audio_transcription.completed",
            item_id: "item_span_1",
            transcript: "Speech span verified.",
          }),
        );
      }
    });
  });

  try {
    const emitted = [];
    const engine = new OpenAiLiveEngine({ proxyUrl: server.url });
    await engine.start(
      {
        meetingId: "mtg_span",
        channel: "system",
        languages: ["en"],
        keywords: [],
        credentials: { mode: "server-proxy" },
      },
      (e) => emitted.push(e),
    );

    // 0..1000 ms silence; mark frames outside [800, 1600) with -9999 so any leak fails.
    for (let at = 0; at < 1000; at += 20) {
      const val = at >= 800 ? 77 : -9999;
      engine.push(makeFrame(at, val));
    }
    engine.gate({ type: "speech-start", channel: "system", at: 1000, prob: 0.9 });
    for (let at = 1000; at < 1400; at += 20) {
      engine.push(makeFrame(at, 500));
    }
    engine.gate({ type: "speech-end", channel: "system", at: 1400, reason: "pause" });
    for (let at = 1400; at < 2000; at += 20) {
      const val = at < 1600 ? 88 : -9999;
      engine.push(makeFrame(at, val));
    }

    await waitFor(() => emitted.some((e) => e.type === "final"), 2000, "final");
    await engine.stop("user");

    const appends = events.filter((e) => e.type === "input_audio_buffer.append");
    const commits = events.filter((e) => e.type === "input_audio_buffer.commit");
    assert.equal(commits.length, 1);
    assert.equal(appends.length, 40); // 800 ms / 20 ms = 40 frames (200ms pre + 400ms speech + 200ms post)

    let totalSamples = 0;
    for (const msg of appends) {
      const pcm24k = decodePcm16Base64(msg.audio);
      totalSamples += pcm24k.length;
      assert.ok(!pcm24k.some((s) => s < -100), "silence outside +-200ms roll must never be sent");
    }
    assert.equal(totalSamples, 19_200); // 800 ms @ 24 kHz
  } finally {
    await server.close();
  }
});

test("deltas append with stableChars === text.length, final uses source: 'stream' and increments rev on revision", async () => {
  let itemCounter = 0;
  const server = await createMockWsServer((ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === "input_audio_buffer.commit") {
        const idx = ++itemCounter;
        const itemId = `item_${idx}`;
        ws.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id: itemId }));
        if (idx === 1) {
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", item_id: itemId, delta: "Bonjour " }));
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", item_id: itemId, delta: "le monde" }));
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript: "Bonjour le monde", usage: { seconds: 0.8 } }));
        } else {
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", item_id: itemId, delta: "Test " }));
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", item_id: itemId, delta: "un" }));
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript: "Test un.", usage: { seconds: 0.6 } }));
        }
      }
    });
  });

  try {
    const emitted = [];
    const engine = new OpenAiLiveEngine({ proxyUrl: server.url, postRollMs: 0 });
    await engine.start(
      {
        meetingId: "mtg_delta",
        channel: "system",
        languages: ["fr"],
        keywords: [],
        credentials: { mode: "server-proxy" },
      },
      (e) => emitted.push(e),
    );

    // Segment 1
    engine.gate({ type: "speech-start", channel: "system", at: 100, prob: 0.9 });
    engine.push(makeFrame(100, 100));
    engine.gate({ type: "speech-end", channel: "system", at: 120, reason: "pause" });

    // Segment 2
    engine.gate({ type: "speech-start", channel: "system", at: 300, prob: 0.9 });
    engine.push(makeFrame(300, 200));
    engine.gate({ type: "speech-end", channel: "system", at: 320, reason: "pause" });

    await waitFor(() => emitted.filter((e) => e.type === "final").length === 2, 2000, "2 finals");
    await engine.stop("user");

    const partials = emitted.filter((e) => e.type === "partial");
    assert.equal(partials.length, 4);
    for (const p of partials) {
      assert.equal(p.stableChars, p.text.length);
    }
    assert.deepEqual(
      partials.map((p) => [p.segmentId, p.text, p.rev]),
      [
        ["mtg_delta:system:1", "Bonjour ", 1],
        ["mtg_delta:system:1", "Bonjour le monde", 2],
        ["mtg_delta:system:2", "Test ", 1],
        ["mtg_delta:system:2", "Test un", 2],
      ],
    );

    const finals = emitted.filter((e) => e.type === "final");
    assert.equal(finals[0].source, "stream");
    assert.equal(finals[0].rev, 2); // exact match with concatenated deltas -> rev stays 2
    assert.equal(finals[0].text, "Bonjour le monde");
    assert.equal(finals[1].source, "stream");
    assert.equal(finals[1].rev, 3); // revised punctuation -> rev incremented from 2 to 3
    assert.equal(finals[1].text, "Test un.");
    assert.ok(finals.every((f) => f.source !== "refine"));
  } finally {
    await server.close();
  }
});

test("out-of-order item_id completed alignment and duplicate suppression", async () => {
  let commits = 0;
  const server = await createMockWsServer((ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === "input_audio_buffer.commit") {
        commits++;
        if (commits === 2) {
          ws.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "item_first" }));
          ws.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "item_second" }));
          // Out-of-order completion: item_second arrives before item_first, plus duplicate item_second
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_second", transcript: "Second utterance" }));
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_second", transcript: "Duplicate ignored" }));
          ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_first", transcript: "First utterance" }));
        }
      }
    });
  });

  try {
    const emitted = [];
    const engine = new OpenAiLiveEngine({ proxyUrl: server.url, postRollMs: 0 });
    await engine.start(
      {
        meetingId: "mtg_ooo",
        channel: "system",
        languages: ["en"],
        keywords: [],
        credentials: { mode: "server-proxy" },
      },
      (e) => emitted.push(e),
    );

    engine.gate({ type: "speech-start", channel: "system", at: 1000, prob: 0.9 });
    engine.push(makeFrame(1000, 10));
    engine.push(makeFrame(1020, 10));
    engine.gate({ type: "speech-end", channel: "system", at: 1040, reason: "pause" });

    engine.gate({ type: "speech-start", channel: "system", at: 2000, prob: 0.9 });
    engine.push(makeFrame(2000, 20));
    engine.push(makeFrame(2020, 20));
    engine.gate({ type: "speech-end", channel: "system", at: 2040, reason: "pause" });

    await waitFor(() => emitted.filter((e) => e.type === "final").length === 2, 2000, "2 ooo finals");
    await engine.stop("user");

    const finals = emitted.filter((e) => e.type === "final");
    assert.equal(finals.length, 2);
    assert.equal(finals[0].segmentId, "mtg_ooo:system:2");
    assert.deepEqual(finals[0].span, { start: 2000, end: 2040 });
    assert.equal(finals[0].text, "Second utterance");
    assert.equal(finals[1].segmentId, "mtg_ooo:system:1");
    assert.deepEqual(finals[1].span, { start: 1000, end: 1040 });
    assert.equal(finals[1].text, "First utterance");
  } finally {
    await server.close();
  }
});

test("vendorTimeToMono maps stream timestamps across silence gaps onto MonoMs", async () => {
  let created = false;
  const ws = new FakeControllableWs();
  const engine = new OpenAiLiveEngine({
    createWebSocket: () => {
      created = true;
      return ws;
    },
    postRollMs: 0,
    preRollMs: 0,
  });

  const startPromise = engine.start(
    { meetingId: "mtg_time", channel: "system", languages: ["fr"], keywords: [], credentials: { mode: "server-proxy" } },
    () => {},
  );
  await waitFor(() => created, 1000, "ws created");
  ws.open();
  await startPromise;

  // Segment 1: [1000..1400 ms] -> stream offset [0..400 ms]
  engine.gate({ type: "speech-start", channel: "system", at: 1000, prob: 0.9 });
  for (let at = 1000; at < 1400; at += 20) engine.push(makeFrame(at, 50));
  engine.gate({ type: "speech-end", channel: "system", at: 1400, reason: "pause" });

  // 5000 ms silence skipped (not pushed to stream)
  // Segment 2: [6400..6800 ms] -> stream offset [400..800 ms]
  engine.gate({ type: "speech-start", channel: "system", at: 6400, prob: 0.9 });
  for (let at = 6400; at < 6800; at += 20) engine.push(makeFrame(at, 60));
  engine.gate({ type: "speech-end", channel: "system", at: 6800, reason: "pause" });

  assert.equal(engine.vendorTimeToMono(200), 1200);
  assert.equal(engine.vendorTimeToMono(600), 6600);
  assert.deepEqual(
    engine.mapVendorWords([{ word: "bonjour", start: 0.1, end: 0.35 }], { unit: "seconds" }),
    [{ w: "bonjour", start: 1100, end: 1350 }],
  );

  await engine.stop("error");
});

test("bufferedAmount backpressure pauses live sends and flushes buffered frames on drain", async () => {
  let created = false;
  const ws = new FakeControllableWs();
  const emitted = [];
  const engine = new OpenAiLiveEngine({
    createWebSocket: () => {
      created = true;
      return ws;
    },
    backpressureHighWaterBytes: 1000,
    backpressureLowWaterBytes: 200,
    preRollMs: 0,
    postRollMs: 0,
  });

  const startPromise = engine.start(
    { meetingId: "mtg_bp", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => emitted.push(e),
  );
  await waitFor(() => created, 1000, "bp ws created");
  ws.open();
  await startPromise;
  ws.sent.length = 0;

  engine.gate({ type: "speech-start", channel: "system", at: 0, prob: 0.9 });
  engine.push(makeMarkerFrame(0, 1));
  assert.equal(ws.sent.length, 1);

  ws.bufferedAmount = 1500;
  engine.push(makeMarkerFrame(20, 2));
  engine.push(makeMarkerFrame(40, 3));
  assert.equal(engine.backpressured, true);
  assert.equal(engine.backpressureCount, 1);
  assert.equal(ws.sent.length, 1, "frames paused while bufferedAmount >= highWater");
  const bpErrors = emitted.filter((e) => e.type === "engine-error");
  assert.equal(bpErrors.length, 1);
  assert.equal(bpErrors[0].error.retryable, true);
  assert.equal(bpErrors[0].error.kind, "network");

  // Drain below low-water and push next frame -> flushes queued frames 2, 3, 4 in order
  ws.bufferedAmount = 100;
  engine.push(makeMarkerFrame(60, 4));
  assert.equal(engine.backpressured, false);
  assert.equal(ws.sent.length, 4);
  const markers = ws.sent.map((raw) => decodePcm16Base64(JSON.parse(raw).audio)[2]);
  assert.deepEqual(markers, [1, 2, 3, 4]);

  await engine.stop("error");
});

test("5 s disconnect replays at most 3 s from ring buffer without duplicating completed or transcribed audio", async () => {
  const connEvents = [];
  let connIdx = 0;
  const sockets = [];
  const server = await createMockWsServer((ws) => {
    const id = ++connIdx;
    sockets.push(ws);
    const msgs = [];
    connEvents.push({ id, msgs });
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw);
      msgs.push(msg);
      if (msg.type === "input_audio_buffer.commit") {
        const itemId = `item_c${id}_${msgs.length}`;
        ws.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id: itemId }));
        ws.send(
          JSON.stringify({
            type: "conversation.item.input_audio_transcription.completed",
            item_id: itemId,
            transcript: id === 1 ? "Done before drop" : "Recovered segment two",
          }),
        );
      }
    });
  });

  try {
    const emitted = [];
    const engine = new OpenAiLiveEngine({
      proxyUrl: server.url,
      preRollMs: 0,
      postRollMs: 0,
      baseReconnectDelayMs: 25,
    });
    await engine.start(
      { meetingId: "mtg_recon", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
      (e) => emitted.push(e),
    );

    // Segment 1 completed on connection #1 (0..500 ms)
    engine.gate({ type: "speech-start", channel: "system", at: 0, prob: 0.9 });
    for (let at = 0; at < 500; at += 20) engine.push(makeMarkerFrame(at, 100 + at / 20));
    engine.gate({ type: "speech-end", channel: "system", at: 500, reason: "pause" });
    await waitFor(() => emitted.some((e) => e.type === "final"), 1500, "seg1 final");

    // Start segment 2 at 1000 ms, send 1000..1200 ms on connection #1
    engine.gate({ type: "speech-start", channel: "system", at: 1000, prob: 0.9 });
    for (let at = 1000; at < 1200; at += 20) engine.push(makeMarkerFrame(at, 1000 + at / 20));
    await waitFor(() => connEvents[0].msgs.filter((m) => m.type === "input_audio_buffer.append").length === 35, 1500, "conn1 seg2 frames");

    // Drop connection #1
    sockets[0].terminate();
    await waitFor(() => engine.state === "connecting", 1500, "connecting");

    // Push 5 seconds of 20 ms frames (1200..6200 ms, 250 frames) while disconnected
    for (let i = 0; i < 250; i++) {
      const at = 1200 + i * 20;
      engine.push(makeMarkerFrame(at, 2000 + i));
    }

    // Wait for reconnect #2 to open and replay the 3 s ring buffer
    await waitFor(() => engine.state === "open" && connEvents.length === 2, 2000, "reconnect open");
    await waitFor(
      () => connEvents[1].msgs.filter((m) => m.type === "input_audio_buffer.append").length === 150,
      2000,
      "3s ring replay",
    );

    // Push live frames 6200..6400 ms + end
    for (let at = 6200; at < 6400; at += 20) {
      engine.push(makeMarkerFrame(at, 5000 + (at - 6200) / 20));
    }
    engine.gate({ type: "speech-end", channel: "system", at: 6400, reason: "pause" });
    await waitFor(() => emitted.filter((e) => e.type === "final").length === 2, 2000, "seg2 final");
    await engine.stop("user");

    assert.equal(connEvents[1].msgs[0].type, "session.update");
    const conn2Appends = connEvents[1].msgs.filter((m) => m.type === "input_audio_buffer.append");
    assert.equal(conn2Appends.length, 160); // 150 replayed (3000 ms: [3200..6200]) + 10 live (200 ms: [6200..6400])
    const conn2Markers = conn2Appends.map((m) => decodePcm16Base64(m.audio)[2]);
    assert.equal(conn2Markers[0], 2100); // frame index 100 => 1200 + 100*20 = 3200 ms
    assert.equal(conn2Markers[149], 2249); // frame index 249 => 6180 ms
    assert.equal(conn2Markers[150], 5000); // first live frame at 6200 ms
    assert.equal(new Set(conn2Markers).size, conn2Markers.length, "zero duplicate markers on reconnect");

    // Verify trimTranscriptOverlap + short-disconnect dedupe for already-transcribed prefix
    assert.equal(trimTranscriptOverlap("Bonjour tout", "tout le monde"), " le monde");
    assert.equal(trimTranscriptOverlap("Bonjour ", "bonjour le monde"), "le monde");
    assert.equal(trimTranscriptOverlap("Hello", "open"), "open");

    const fakeSockets = [];
    const overlapEvents = [];
    const engine2 = new OpenAiLiveEngine({
      createWebSocket: () => {
        const s = new FakeControllableWs();
        fakeSockets.push(s);
        return s;
      },
      preRollMs: 0,
      postRollMs: 0,
      baseReconnectDelayMs: 5,
    });
    const p2 = engine2.start(
      { meetingId: "mtg_dedupe", channel: "system", languages: ["fr"], keywords: [], credentials: { mode: "server-proxy" } },
      (e) => overlapEvents.push(e),
    );
    await waitFor(() => fakeSockets.length === 1, 1000, "first fake socket");
    fakeSockets[0].open();
    await p2;

    engine2.gate({ type: "speech-start", channel: "system", at: 0, prob: 0.9 });
    engine2.push(makeMarkerFrame(0, 11));
    engine2.push(makeMarkerFrame(20, 12));
    fakeSockets[0].message({ type: "input_audio_buffer.committed", item_id: "item_short" });
    fakeSockets[0].message({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "item_short",
      delta: "Bonjour ",
    });

    // Short 500 ms drop while frames 11, 12 are still inside 3s ring buffer
    fakeSockets[0].close(1006, "drop");
    engine2.push(makeMarkerFrame(40, 13));
    await waitFor(() => fakeSockets.length === 2, 1000, "second fake socket");
    fakeSockets[1].open();
    await waitFor(() => engine2.state === "open", 1000, "reopened");

    const replayedShort = fakeSockets[1].sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.type === "input_audio_buffer.append")
      .map((m) => decodePcm16Base64(m.audio)[0]);
    // Markers 11 and 12 were already sent & transcribed ("Bonjour "), so only marker 13 replays!
    assert.deepEqual(replayedShort, [13]);
    fakeSockets[1].message({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "item_short",
      delta: "bonjour tout",
    });
    const partials = overlapEvents.filter((e) => e.type === "partial");
    assert.equal(partials.at(-1).text, "Bonjour tout");
    assert.equal(partials.at(-1).rev, 2);

    fakeSockets[1].message({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_short",
      transcript: "tout.",
    });
    const finalShort = overlapEvents.filter((e) => e.type === "final").at(-1);
    assert.equal(finalShort.text, "Bonjour tout.");
    assert.equal(finalShort.rev, 3);
    assert.equal(finalShort.source, "stream");
    await engine2.stop("error");
  } finally {
    await server.close();
  }
});

test("reconnect limit caps at 5 per 10 minutes and emits non-retryable engine-error on 6th failure", async () => {
  let fakeNow = 100_000;
  const sockets = [];
  const emitted = [];
  const engine = new StreamingEngine(
    "test:streaming",
    {
      kind: "streaming",
      partials: true,
      wordTimes: false,
      diarization: false,
      languageHints: "none",
      keywords: 0,
      billing: "audio-seconds-sent",
    },
    {
      vendor: "test",
      now: () => fakeNow,
      baseReconnectDelayMs: 5,
      maxReconnectDelayMs: 5,
      maxReconnectsPer10Min: 5,
      createWebSocket: () => {
        const s = new FakeControllableWs();
        sockets.push(s);
        return s;
      },
    },
  );
  // Provide minimal subclass hooks on instance
  engine.resolveConnection = () => ({ url: "ws://127.0.0.1:9999" });
  engine.sendAudioFrame = () => {};

  const startPromise = engine.start(
    { meetingId: "mtg_limit", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => emitted.push(e),
  );
  await waitFor(() => sockets.length === 1, 1000, "first limit socket");
  sockets[0].open();
  await startPromise;

  // Disconnects 1..5 within 10 minutes should reconnect
  for (let i = 0; i < 5; i++) {
    fakeNow += 1000;
    const prevLen = sockets.length;
    sockets[prevLen - 1].close(1006, `drop ${i + 1}`);
    await waitFor(() => sockets.length === prevLen + 1, 1000, `reconnect #${i + 1}`);
    sockets[prevLen].open();
    await waitFor(() => engine.state === "open", 1000, `open #${i + 1}`);
  }
  assert.equal(engine.reconnectCount, 5);

  // 6th disconnect inside the same 10-minute window must fail non-retryably and stop
  fakeNow += 1000;
  sockets[sockets.length - 1].close(1006, "drop 6");
  assert.equal(engine.state, "closed");
  assert.equal(sockets.length, 6, "no 6th reconnect socket created");
  const lastErr = emitted.filter((e) => e.type === "engine-error").at(-1);
  assert.equal(lastErr.error.retryable, false);
  assert.equal(lastErr.error.kind, "network");
  assert.match(lastErr.error.message, /Reconnect limit exceeded/i);
});

test("three credential modes: server-proxy (local Node proxy + privacy), byok-browser, and ephemeral", async t => {
  // 1) server-proxy via real createApp() HTTP server + local WS proxy + mock upstream WS
  let upstreamAuthHeader = "";
  let upstreamCount = 0;
  const upstreamServer = createServer((_req, res) => res.writeHead(404).end());
  upstreamServer.on("upgrade", (req, socket, head) => {
    upstreamCount++;
    upstreamAuthHeader = req.headers.authorization || "";
    const ws = acceptWebSocket(req, socket, head);
    ws?.on("message", (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === "session.update") {
        ws.send(JSON.stringify({ type: "session.updated", session: { id: "sess_proxy_1" } }));
      } else if (msg.type === "echo_key_error") {
        ws.send(JSON.stringify({ type: "error", error: { type: "server_error", message: `bad ${upstreamAuthHeader}` } }));
      } else if (msg.type === "input_audio_buffer.commit") {
        ws.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "item_proxy_1" }));
        ws.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_proxy_1", transcript: "Proxy ok" }));
      }
    });
  });
  await listenSafe(upstreamServer);
  t.after(() => new Promise(resolve => upstreamServer.close(resolve)));
  const upstreamPort = upstreamServer.address().port;

  configMod.saveProviders([
    {
      id: "openai",
      name: "OpenAI",
      kind: "openai",
      baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
      defaults: { chat: "gpt-4.1-mini" },
    },
  ]);
  configMod.saveProviderKey("openai", "sk-test-openai-proxy-key");
  configMod.updateSettings({ privacy: false });

  const app = appMod.createApp();
  const appServer = await listenSafe(app);
  const appPort = appServer.address().port;

  try {
    // Reject cross-origin upgrade with HTTP 403
    const evilStatus = await new Promise((resolve, reject) => {
      import("node:http").then(({ request }) => {
        const req = request({
          host: "127.0.0.1",
          port: appPort,
          path: "/api/speech/realtime?provider=openai",
          headers: {
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Key": Buffer.from("1234567890123456").toString("base64"),
            "Sec-WebSocket-Version": "13",
            Origin: "https://evil.example",
          },
        });
        req.on("response", (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("error", reject);
        req.end();
      });
    });
    assert.equal(evilStatus, 403);

    // Valid server-proxy run injects key only on local proxy -> upstream
    const proxyEmitted = [];
    const proxyEngine = new OpenAiLiveEngine({
      proxyUrl: `ws://127.0.0.1:${appPort}/api/speech/realtime?provider=openai`,
      postRollMs: 0,
      preRollMs: 0,
    });
    await proxyEngine.start(
      { meetingId: "mtg_proxy", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
      (e) => proxyEmitted.push(e),
    );
    proxyEngine.gate({ type: "speech-start", channel: "system", at: 0, prob: 0.9 });
    proxyEngine.push(makeFrame(0, 123));
    proxyEngine.gate({ type: "speech-end", channel: "system", at: 20, reason: "pause" });
    await waitFor(() => proxyEmitted.some((e) => e.type === "final"), 2000, "proxy final");
    await proxyEngine.stop("user");

    assert.equal(upstreamAuthHeader, "Bearer sk-test-openai-proxy-key");
    assert.equal(proxyEmitted.find((e) => e.type === "final").text, "Proxy ok");

    // Upstream error echoing secret key is redacted before reaching client
    const redactedMsg = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${appPort}/api/speech/realtime?provider=openai`);
      ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "echo_key_error" })));
      ws.addEventListener("message", (ev) => {
        ws.close();
        resolve(JSON.parse(String(ev.data)));
      });
      ws.addEventListener("error", reject);
    });
    assert.equal(redactedMsg.type, "error");
    assert.doesNotMatch(redactedMsg.error.message, /sk-test-openai-proxy-key/);
    assert.match(redactedMsg.error.message, /\*\*\*/);

    // Privacy mode blocks non-local OpenAI upstream (even if user asks for openai provider)
    configMod.saveProviders([
      {
        id: "openai",
        name: "OpenAI",
        kind: "openai",
        baseUrl: "https://api.openai.com/v1",
        defaults: { chat: "gpt-4.1-mini" },
      },
    ]);
    configMod.updateSettings({ privacy: true });
    const countBeforePrivacy = upstreamCount;
    const privEmitted = [];
    const privEngine = new OpenAiLiveEngine({
      proxyUrl: `ws://127.0.0.1:${appPort}/api/speech/realtime?provider=openai`,
    });
    await privEngine.start(
      { meetingId: "mtg_priv", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
      (e) => privEmitted.push(e),
    );
    await waitFor(() => privEngine.state === "closed", 2000, "privacy close");
    assert.equal(upstreamCount, countBeforePrivacy, "privacy mode must never dial cloud upstream");
    const privErr = privEmitted.find((e) => e.type === "engine-error");
    assert.equal(privErr.error.kind, "auth");
    assert.equal(privErr.error.retryable, false);
    assert.equal(privErr.error.status, 403);

    const privacyWsResult = await new Promise((resolve) => {
      const msgs = [];
      const ws = new WebSocket(`ws://127.0.0.1:${appPort}/api/speech/realtime?provider=openai`);
      ws.addEventListener("message", (ev) => msgs.push(JSON.parse(String(ev.data))));
      ws.addEventListener("close", (ev) => resolve({ code: ev.code, msgs }));
    });
    assert.equal(privacyWsResult.code, 4403);
    assert.equal(privacyWsResult.msgs[0].error.code, "privacy_mode");

    configMod.updateSettings({ privacy: false });
    configMod.saveProviderKey("openai", "");
    const origEnvKey = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const missingKeyWsResult = await new Promise((resolve) => {
        const msgs = [];
        const ws = new WebSocket(`ws://127.0.0.1:${appPort}/api/speech/realtime?provider=openai`);
        ws.addEventListener("message", (ev) => msgs.push(JSON.parse(String(ev.data))));
        ws.addEventListener("close", (ev) => resolve({ code: ev.code, msgs }));
      });
      assert.equal(missingKeyWsResult.code, 4401);
      assert.equal(missingKeyWsResult.msgs[0].error.code, "missing_api_key");
    } finally {
      if (origEnvKey !== undefined) process.env.OPENAI_API_KEY = origEnvKey;
    }
  } finally {
    appServer.closeAllConnections();
    await new Promise((resolve) => appServer.close(resolve));
  }

  // 2) byok-browser: mints client secret and connects with openai-insecure-api-key subprotocol
  const mockRt = await createMockWsServer((ws) => {
    ws.on("message", () => {});
  });
  try {
    const fetchCalls = [];
    const wsConns = [];
    const byokEngine = new OpenAiLiveEngine({
      realtimeUrl: mockRt.url,
      clientSecretsUrl: "https://mock.openai.test/v1/realtime/client_secrets",
      fetch: async (url, init) => {
        fetchCalls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
        return new Response(
          JSON.stringify({ value: "ek_browser_secret_123", expires_at: Math.floor(Date.now() / 1000) + 60 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      createWebSocket: (url, conn) => {
        wsConns.push({ url, conn });
        return new WebSocket(url, conn.protocols);
      },
    });
    await byokEngine.start(
      {
        meetingId: "mtg_byok",
        channel: "system",
        languages: ["fr", "en"],
        keywords: ["Gloss"],
        credentials: { mode: "byok-browser", key: "sk-byok-user-key" },
      },
      () => {},
    );
    assert.equal(fetchCalls[0].headers.Authorization, "Bearer sk-byok-user-key");
    assert.equal(fetchCalls[0].body.session.type, "transcription");
    assert.deepEqual(wsConns[0].conn.protocols, ["realtime", "openai-insecure-api-key.ek_browser_secret_123"]);
    await byokEngine.stop("user");

    // 3a) ephemeral gateway returning mode: "ephemeral"
    const ephConns = [];
    const ephEngine = new OpenAiLiveEngine({
      realtimeUrl: mockRt.url,
      gatewayUrl: "https://try.meetgloss.com/v1",
      fetch: async (url, init) => {
        assert.equal(String(url), "https://try.meetgloss.com/v1/realtime/session");
        assert.equal(init.headers.Authorization, "Bearer inv_trial_code");
        return new Response(
          JSON.stringify({
            mode: "ephemeral",
            token: "ek_trial_1",
            expiresAt: Date.now() + 60_000,
            maxDurationSec: 60,
            maxCostUsd: 0.25,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      createWebSocket: (url, conn) => {
        ephConns.push({ url, conn });
        return new WebSocket(url, conn.protocols);
      },
    });
    await ephEngine.start(
      {
        meetingId: "mtg_eph",
        channel: "system",
        languages: ["en"],
        keywords: [],
        credentials: { mode: "ephemeral", token: "inv_trial_code", expiresAt: Date.now() + 60_000 },
      },
      () => {},
    );
    assert.deepEqual(ephConns[0].conn.protocols, ["realtime", "openai-insecure-api-key.ek_trial_1"]);
    assert.equal(ephEngine.sessionLimits.maxDurationSec, 60);
    assert.equal(ephEngine.sessionLimits.maxCostUsd, 0.25);
    await ephEngine.stop("user");

    // 3b) ephemeral gateway returning mode: "proxy"
    const proxyGatewayConns = [];
    const gwProxyEngine = new OpenAiLiveEngine({
      gatewayUrl: "https://try.meetgloss.com",
      fetch: async (url) => {
        assert.equal(String(url), "https://try.meetgloss.com/v1/realtime/session");
        return new Response(
          JSON.stringify({
            mode: "proxy",
            token: "ptok_1",
            expiresAt: Date.now() + 60_000,
            url: mockRt.url,
            maxDurationSec: 60,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      createWebSocket: (url, conn) => {
        proxyGatewayConns.push({ url, conn });
        return new WebSocket(url, conn.protocols);
      },
    });
    await gwProxyEngine.start(
      {
        meetingId: "mtg_eph_proxy",
        channel: "system",
        languages: ["en"],
        keywords: [],
        credentials: { mode: "ephemeral", token: "inv_trial_code", expiresAt: Date.now() + 60_000 },
      },
      () => {},
    );
    assert.equal(proxyGatewayConns[0].url, mockRt.url);
    assert.deepEqual(proxyGatewayConns[0].conn.protocols, ["realtime", "gloss-session.ptok_1"]);
    await gwProxyEngine.stop("user");

    // 3c) expired direct ephemeral token fails non-retryably with auth error
    const expiredEvents = [];
    const expiredEngine = new OpenAiLiveEngine({ realtimeUrl: mockRt.url });
    await assert.rejects(() =>
      expiredEngine.start(
        {
          meetingId: "mtg_exp",
          channel: "system",
          languages: ["en"],
          keywords: [],
          credentials: { mode: "ephemeral", token: "ek_old", expiresAt: Date.now() - 1000 },
        },
        (e) => expiredEvents.push(e),
      ),
    );
    assert.equal(expiredEvents[0].type, "engine-error");
    assert.equal(expiredEvents[0].error.kind, "auth");
    assert.equal(expiredEvents[0].error.retryable, false);

    // 3d) ephemeral gateway maxDurationSec timer closes session non-retryably with quota error
    const timedEvents = [];
    const timedEngine = new OpenAiLiveEngine({
      realtimeUrl: mockRt.url,
      gatewayUrl: "https://try.meetgloss.com/v1",
      fetch: async () =>
        new Response(
          JSON.stringify({
            mode: "ephemeral",
            token: "ek_timed_1",
            expiresAt: Date.now() + 60_000,
            maxDurationSec: 0.05,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      createWebSocket: (url, conn) => new WebSocket(url, conn.protocols),
    });
    await timedEngine.start(
      {
        meetingId: "mtg_eph_timed",
        channel: "system",
        languages: ["en"],
        keywords: [],
        credentials: { mode: "ephemeral", token: "inv_trial_code", expiresAt: Date.now() + 60_000 },
      },
      (e) => timedEvents.push(e),
    );
    await waitFor(() => timedEngine.state === "closed", 1500, "maxDurationSec close");
    const quotaErr = timedEvents.find((e) => e.type === "engine-error");
    assert.equal(quotaErr.error.kind, "quota");
    assert.equal(quotaErr.error.retryable, false);
  } finally {
    await mockRt.close();
  }
});

test("secondary streaming placeholder declares EngineCaps and fails cleanly until implemented", async () => {
  const soniox = createSonioxStreamingEngine();
  const assembly = createAssemblyAiStreamingEngine();
  assert.equal(soniox.id, SONIOX_STREAMING_ENGINE_ID);
  assert.equal(soniox.caps, SONIOX_STREAMING_CAPS);
  assert.equal(soniox.caps.kind, "streaming");
  assert.equal(soniox.caps.diarization, true);
  assert.equal(assembly.id, ASSEMBLYAI_STREAMING_ENGINE_ID);
  assert.equal(assembly.caps, ASSEMBLYAI_STREAMING_CAPS);

  const errors = [];
  await assert.rejects(() =>
    soniox.start(
      { meetingId: "mtg_ph", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
      (e) => errors.push(e),
    ),
  );
  assert.equal(errors[0].type, "engine-error");
  assert.equal(errors[0].error.kind, "unsupported-param");
  assert.equal(errors[0].error.retryable, false);

  clearSpeechEngines();
  registerStreamingPlaceholders();
  assert.equal(hasSpeechEngine(SONIOX_STREAMING_ENGINE_ID), true);
  assert.equal(hasSpeechEngine(ASSEMBLYAI_STREAMING_ENGINE_ID), true);
  clearSpeechEngines();
  registerOpenAiLiveEngine();
  assert.deepEqual(listSpeechEngines(), [OPENAI_LIVE_ENGINE_ID]);
});

test("replayAudio drives openai:gpt-live-transcribe and produces format 3 meeting output", async () => {
  const server = await createMockWsServer((ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === "input_audio_buffer.commit") {
        ws.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "item_replay_1" }));
        ws.send(
          JSON.stringify({
            type: "conversation.item.input_audio_transcription.delta",
            item_id: "item_replay_1",
            delta: "Bonjour ",
          }),
        );
        ws.send(
          JSON.stringify({
            type: "conversation.item.input_audio_transcription.completed",
            item_id: "item_replay_1",
            transcript: "Bonjour Gloss",
            language: "fr",
            usage: { seconds: 1.4 },
          }),
        );
      }
    });
  });

  clearSpeechEngines();
  registerOpenAiLiveEngine({ proxyUrl: server.url });

  try {
    const rate = 16_000;
    const samples = new Float32Array(rate * 2); // 0.3s silence + 1.0s speech + 0.7s silence
    for (let i = Math.floor(rate * 0.3); i < Math.floor(rate * 1.3); i++) {
      samples[i] = 0.3 * Math.sin((2 * Math.PI * 240 * i) / rate);
    }

    const { meeting, summary } = await replayAudio({
      samples,
      engine: OPENAI_LIVE_ENGINE_ID,
      languages: ["fr", "en"],
      keywords: ["Gloss"],
      lang: "fr",
      targetLang: "zh",
      meetingId: "mtg_t2_replay",
    });

    assert.equal(meeting.format, 3);
    assert.equal(summary.engine, OPENAI_LIVE_ENGINE_ID);
    assert.equal(summary.drafts >= 1, true);
    assert.equal(summary.finals, 1);
    assert.equal(summary.errors, 0);
    assert.equal(summary.usageRequests, 1);
    assert.equal(summary.usageAudioMs, 1400);
    assert.equal(meeting.utterances.length, 1);
    assert.equal(meeting.utterances[0].en, "Bonjour Gloss");
    assert.equal(meeting.utterances[0].lang, "fr");
    assert.deepEqual(meeting.utterances[0].segmentIds, ["mtg_t2_replay:system:1"]);
    assert.equal(OPENAI_LIVE_CAPS.kind, "streaming");
  } finally {
    clearSpeechEngines();
    registerOpenAiLiveEngine();
    await server.close();
  }
});
