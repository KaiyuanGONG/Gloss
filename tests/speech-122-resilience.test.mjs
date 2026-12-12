import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import { api } from "../src/lib/ai.ts";
import { classifySpeechError, ChunkedEngine } from "../src/lib/speech/chunked-engine.mjs";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";
import { OpenAiLiveEngine } from "../src/lib/speech/engines/openai-live.mjs";
import { outbound } from "../src/web-runtime/provider-transport.ts";
import { errorBody, json } from "../src/web-runtime/http.ts";

test("PWA keeps the speech status, public quota code and delay through the browser API", async t => {
  for (const [status, code, kind, retryable] of [
    [429, "INVITE_RATE_LIMITED", "rate", true],
    [429, "INVITE_SPEECH_QUOTA_EXHAUSTED", "quota", false],
    [503, "internal-provider-diagnostic", "server", true],
    [401, "", "auth", false],
  ]) {
    const fetcher = outbound(async () => Response.json({ error: { code, message: "do-not-export" } },
      { status, headers: { "Retry-After": "30" } }));
    const stub = t.mock.method(globalThis, "fetch", async () => {
      try { return await fetcher("https://mock.invalid/v1/audio/transcriptions", { method: "POST" }, "zh"); }
      catch (error) {
        const { status, ...failure } = errorBody(error);
        assert.doesNotMatch(JSON.stringify(failure), /do-not-export|internal-provider-diagnostic/);
        return json(failure, status);
      }
    });
    await assert.rejects(api("/api/transcribe", { method: "POST" }), error => {
      const classified = classifySpeechError({ error });
      assert.deepEqual([classified.status, classified.kind, classified.retryable], [status, kind, retryable]);
      if (retryable) assert.equal(classified.retryAfterMs, 30_000);
      return true;
    });
    stub.mock.restore();
  }
});

function practice(transcribe, sleep, options = {}) {
  let t = 0, engine, paused = 0;
  const messages = [];
  const pipeline = createV2SpeechPipeline({
    meetingId: "test", channel: "system", startedAt: 0, now: () => t,
    config: { meetingLang: "en", sttPlan: "chunked" },
    env: { hasOpenAI: true },
    onSpeechStatus: message => messages.push(message),
    onPauseCapture: () => paused++,
    createEngine: (id, { governor }) => {
      engine = new ChunkedEngine({ id, governor, allowPreviews: false, transcribe, sleep });
      return engine;
    },
    ...options,
  });
  const talk = async () => {
    pipeline.pushGateEvent({ type: "speech-start", at: t, channel: "system" });
    for (let i = 0; i < 150; i++) {
      pipeline.pushFrame({ channel: "system", at: t, samples: new Int16Array(320).fill(6800), sampleRate: 16_000 });
      t += 20;
    }
    pipeline.pushGateEvent({ type: "speech-end", channel: "system", at: t, reason: "pause" });
    t += 600;
    await tick();
  };
  return { pipeline, talk, messages, stats: () => engine.getStats(), pauses: () => paused };
}

test("a single cooldown holds five finals, reports overflow, counts rejected calls and clears the interruption on recovery", async () => {
  const { promise, resolve } = Promise.withResolvers();
  let calls = 0;
  const state = practice(async ({ span }) => {
    if (!calls++) throw Object.assign(new Error("wait"), { status: 429, retryAfterMs: 30000 });
    return { text: "Our meeting resumes at time " + span.start + "." };
  }, ms => { assert.equal(ms, 30000); return promise; });
  await state.pipeline.start();
  for (let i = 0; i < 7; i++) await state.talk();
  assert.equal(calls, 1);
  assert.equal(state.stats().queued, 4);
  assert.equal(state.pipeline.governor.snapshot().totalRequests, 1);
  assert.equal(state.pipeline.governor.snapshot().totalAudioMsSent, 0);
  assert.deepEqual(state.messages.map(m => m.type), ["waiting", "gap", "gap"]);
  assert.deepEqual(state.messages.slice(1).map(m => m.startMs), [3600, 7200]);
  resolve();
  await tick();
  assert.equal(state.messages.at(-1).type, "recovered");
  assert.equal(calls, 6);
  assert.equal(state.pipeline.governor.snapshot().totalRequests, calls);
  assert.equal(state.pipeline.assembler.getRows().length, 5);
  assert.equal(state.pauses(), 0);
  await state.pipeline.stop();
});

test("stopping during a cooldown cancels the timer and prevents buffered PCM leaving after the stop", { timeout: 1000 }, async () => {
  for (const reason of ["user", "error"]) {
    let calls = 0;
    const state = practice(async () => {
      calls++;
      throw Object.assign(new Error("busy"), { status: 429, retryAfterMs: 45000 });
    });
    await state.pipeline.start();
    await state.talk();
    await state.talk();
    await state.pipeline.stop(reason);
    await tick();
    assert.equal(calls, 1);
    assert.equal(state.stats().queued, 0);
    assert.equal(state.stats().active, 0);
  }
});

test("a recovered service keeps the segment and removes a stale error; repeated failures stop instead of recording forever", async () => {
  let calls = 0, healthy = true;
  const errors = [];
  const state = practice(async () => {
    calls++;
    if (!healthy || calls === 1) throw Object.assign(new Error("busy"), { status: 503 });
    return { text: "The meeting will take place on Wednesday." };
  }, async () => {}, { onEngineError: error => errors.push(error) });
  await state.pipeline.start();
  await state.talk();
  assert.equal(state.pipeline.assembler.getRows().length, 1);
  assert.deepEqual(state.messages.map(m => m.type), ["waiting", "recovered"]);
  healthy = false;
  for (let i = 0; i < 4; i++) await state.talk();
  assert.equal(state.pauses(), 1);
  assert.equal(errors.at(-1).paused, true);
  assert.equal(errors.at(-1).retryable, false);
  assert.equal(state.pipeline.getStats().active, false);
  assert.equal(calls, 8);
  assert.equal(state.pipeline.governor.snapshot().totalRequests, calls);
  assert.equal(state.messages.filter(m => m.type === "gap").length, 3);
  await state.pipeline.stop();
});

test("understood English keeps the source in auto mode without whole-sentence translation; French still translates", async () => {
  const text = ["Can you explain the difference between training and validation?", "Nous avons une réunion avec les collègues demain."];
  const sent = [];
  const state = practice(async () => ({ text: text.shift() }), undefined, {
    config: { meetingLang: "auto", sttPlan: "chunked", targetLang: "zh", understood: ["en"] },
    translateTransport: async ({payload}) => { sent.push(payload.sentences[0]); return {translations:["明天开会。"]}; },
  });
  await state.pipeline.start();
  await state.talk();
  await state.talk();
  await state.pipeline.stop();
  const rows = state.pipeline.assembler.getRows();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].translation, undefined);
  assert.deepEqual(sent, [rows[1].text]);
});

class MockSocket extends EventTarget {
  readyState = 0;
  sent = [];
  open() { this.readyState = 1; this.dispatchEvent(new Event("open")); }
  close(code = 1000) { this.readyState = 3; this.dispatchEvent(Object.assign(new Event("close"), { code })); }
  send(data) { this.sent.push(JSON.parse(data)); }
  message(data) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })); }
}

test("live deltas before commit, fresh stream and dual tickets at deadlines, stop on a real quota refusal", { timeout: 5000 }, async () => {
  for (const [meetingLang, sttPlan] of [["en", "openai-only"], ["fr", "auto"], ["en-fr", "auto"]]) {
    const sockets = [], rows = [], notices = [];
    let mints = 0, paused = 0;
    const p = createV2SpeechPipeline({
      meetingId: "trial", channel: "system", translateEnabled: false,
      config: { meetingLang, sttPlan }, env: { hasOpenAI: true },
      credentials: { mode: "ephemeral", token: "session", expiresAt: Date.now() + 60000 },
      onPauseCapture: () => paused++, onCaption: row => rows.push(row),
      onSpeechStatus: m => notices.push(m.type),
      createEngine: (id, { role }) => role === "chunked" ? new ChunkedEngine({ id, transcribe: async () => ({ text: "" }) }) : new OpenAiLiveEngine({
        sessionEndpoint: "/api/speech/realtime-session", baseReconnectDelayMs: 1,
        fetch: async () => Response.json({ mode: "proxy", url: "wss://mock.invalid",
          token: "ticket-" + (++mints), maxDurationSec: 60, expiresAt: Date.now() + 60_000 }),
        createWebSocket(_, spec) {
          assert.ok(spec.protocols.includes("gloss-session.ticket-" + (sockets.length + 1)));
          const ws = new MockSocket();
          sockets.push(ws);
          queueMicrotask(() => ws.open());
          return ws;
        },
      }),
    });
    try {
      await p.start();
      p.pushGateEvent({ type: "speech-start", channel: "system", at: 0 });
      p.pushFrame({ at: 0, channel: "system", samples: new Int16Array(320), sampleRate: 16000 });
      const part = delta => sockets[0].message({ type: "conversation.item.input_audio_transcription.delta", item_id: "one", delta });
      part("Today");
      assert.equal(rows.at(-1)?.text, "Today");
      part(" we will discuss");
      assert.equal(rows.at(-1)?.text, "Today we will discuss");
      assert.equal(rows[0].id, rows.at(-1).id);
      assert.ok(!sockets[0].sent.some(x => x.type === "input_audio_buffer.commit"));
      sockets[0].close(4002);
      for (let i = 0; i < 100 && sockets.length < 2; i++) await delay(5);
      assert.equal(sockets.length, 2);
      assert.equal(mints, 2);
      assert.equal(p.governor.snapshot().totalRequests, 2);
      assert.equal(paused, 0);
      assert.equal(notices.includes("waiting"), meetingLang !== "en-fr");
      sockets[1].close(4402);
      await tick();
      assert.equal(paused, 1);
      assert.equal(p.getStats().active, false);
      assert.equal(mints, 2);
    } finally { await p.stop("error"); }
  }
});
