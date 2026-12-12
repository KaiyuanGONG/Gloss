import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";
import { OpenAiLiveEngine } from "../src/lib/speech/engines/openai-live.mjs";

class Socket extends EventTarget {
  readyState = 0;
  send() {}
  open() { this.readyState = 1; this.dispatchEvent(new Event("open")); }
  close(code = 1000) { this.readyState = 3; this.dispatchEvent(Object.assign(new Event("close"), { code })); }
  receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
}

async function interrupted(t, { dual = false, missing = 5000 } = {}) {
  const events = [], sockets = [], notices = [];
  let connect, batch, captureId;
  const pipeline = createV2SpeechPipeline({
    channel: "mic", meetingId: "recover", startedAt: 0, translateEnabled: false,
    config: { meetingLang: "en", sttPlan: dual ? "mai-hybrid" : "openai-only" },
    env: { hasOpenAI: true },
    createEngine: (id, { role }) => role === "streaming" ? new OpenAiLiveEngine({
      preRollMs: 0, postRollMs: 0, ringBufferMs: 3000,
      createWebSocket() { const socket = new Socket(); sockets.push(socket); return socket; },
      setTimeout(fn) { connect = fn; return 1; }, clearTimeout() {},
    }) : {
      id, async start(config, receive) { captureId = config.captureId; batch = receive; },
      gate() {}, push() {}, async stop() {},
    },
    onSpeechStatus: notice => notices.push(notice),
  });
  t.after(() => pipeline.stop("error"));
  pipeline.bus.on("engine", event => events.push(event));
  const ready = pipeline.start();
  await tick();
  sockets[0].open();
  await ready;
  assert.equal(pipeline.getStats().mode, dual ? "dual" : "stream");
  pipeline.pushGateEvent({ type: "speech-start", channel: "mic", at: 0, prob: 1 });
  const frame = at => pipeline.pushFrame({ channel: "mic", at, sampleRate: 16_000, samples: new Int16Array(320).fill(100) });
  for (let t = 0; t < 1000; t += 20) frame(t);
  sockets[0].close(1006);
  for (let t = 1000; t < 1000 + missing; t += 20) frame(t);
  const resumed = connect();
  await tick();
  sockets[1].open();
  await resumed;
  pipeline.pushGateEvent({ type: "speech-end", channel: "mic", at: 1000 + missing, reason: "pause" });
  sockets[1].receive({ type: "input_audio_buffer.committed", item_id: "one" });
  sockets[1].receive({ type: "conversation.item.input_audio_transcription.completed", item_id: "one",
    transcript: "This detail was only heard at the very end of this sentence." });
  return {
    pipeline,
    gaps: () => notices.filter(n => n.type === "gap"),
    events,
    refine(text) {
      batch({ type: "final", source: "refine", rev: 1, segmentId: captureId + ":mic:1",
        span: { start: 0, end: 1000 + missing }, text });
    },
  };
}

test("only unsent samples evicted during a disconnect are definite gaps in a live-only meeting", async t => {
  const app = await interrupted(t);
  assert.deepEqual(app.events.filter(e => e.type === "engine-gap").map(e => e.span), [{ start: 1000, end: 3000 }]);
  assert.deepEqual(app.gaps(), [{ type: "gap", reason: "connection", startMs: 1000, endMs: 3000 }]);
});

test("replaying a complete interruption emits no lost-audio notice", async t => {
  const app = await interrupted(t, { missing: 900 });
  assert.equal(app.events.filter(e => e.type === "engine-gap").length, 0);
  assert.equal(app.gaps().length, 0);
});

test("complete dual refinement covers the gap and a replayed tail cannot veto it", async t => {
  const app = await interrupted(t, { dual: true });
  assert.equal(app.gaps().length, 0);
  app.refine("This.");
  assert.equal(app.pipeline.getRawSegments()[0].source, "refine");
  assert.equal(app.gaps().length, 0);
});

test("failed dual refinement exposes the actual omitted interval once", async t => {
  const app = await interrupted(t, { dual: true });
  assert.equal(app.gaps().length, 0);
  app.refine("");
  assert.deepEqual(app.gaps(), [{ type: "gap", reason: "connection", startMs: 1000, endMs: 3000 }]);
});
