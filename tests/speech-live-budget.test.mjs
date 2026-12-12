import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { ChunkedEngine } from "../src/lib/speech/chunked-engine.mjs";
import { OpenAiLiveEngine } from "../src/lib/speech/engines/openai-live.mjs";
import { UsageGovernor } from "../src/lib/speech/usage-governor.mjs";
import { createV2SpeechPipeline, v2SpeechRoutes } from "../src/lib/speech/v2-pipeline.mjs";

const direct = {
  inviteService: "trial", meetingLang: "en", sttPlan: "auto",
  providers: [{ id: "trial", name: "Trial", usable: true, inviteExpiresAt: "2099-01-01",
    defaults: { stt: "gpt-transcribe" }, invite: { profile: "direct", sources: { stt: "OpenAI" } } }],
  resolved: { stt: { provider: "trial", model: "gpt-transcribe" } },
};

test("the actual gateway display label selects live English with batch refinement", () => {
  const { plan, primary, refine } = v2SpeechRoutes(direct);
  assert.equal(plan.mode, "dual");
  assert.equal(primary.model, "gpt-live-transcribe");
  assert.equal(refine.model, "gpt-transcribe");
  assert.equal(v2SpeechRoutes({ ...direct, privacy: true }).plan.mode, "local");
  assert.equal(v2SpeechRoutes({ ...direct, sttPlan: "chunked" }).plan.mode, "chunked");
  const other = { ...direct.providers[0], invite: { profile: "direct", sources: { stt: "OpenRouter" } } };
  assert.equal(v2SpeechRoutes({ ...direct, providers: [other] }).plan.streamingEngine, null);
});

function fixture({ mode = "dual", failStart = false, batch, ...options } = {}) {
  let now = 0, send;
  const actions = [], calls = [];
  const pipeline = createV2SpeechPipeline({
    meetingId: "test", startedAt: 0, now: () => now,
    config: { meetingLang: "en", sttPlan: mode === "dual" ? "mai-hybrid" : "chunked" },
    env: { hasOpenAI: true }, translateEnabled: false,
    onGovernorAction: (action) => actions.push(action),
    createEngine: (id, { role, governor, hasStreamingPeer }) => {
      if (role === "streaming") return {
        id,
        async start(_, emit) {
          send = emit;
          if (failStart) throw new Error("Handshake failed");
        },
        gate() {}, push() {}, async stop() {},
      };
      return new ChunkedEngine({ id, governor, hasStreamingPeer, maxRetries: 0,
        transcribe: async job => {
          calls.push([job.isPreview, job.durationMs]);
          return batch ? batch(job) : { text: "The meeting begins at ten." };
        } });
    },
    ...options,
  });
  const frames = ms => {
    for (let i = 0; i < ms; i += 20) {
      pipeline.pushFrame({ channel: "system", at: now, samples: new Int16Array(320), sampleRate: 16_000 });
      now += 20;
    }
  };
  async function talk(ms, reported = ms) {
    pipeline.pushGateEvent({ type: "speech-start", at: now, channel: "system" });
    frames(ms);
    await tick();
    pipeline.pushGateEvent({ type: "speech-end", at: now, channel: "system", reason: "pause" });
    if (send && !failStart) send({ type: "usage", requests: 1, audioMsSent: reported, wireAudioMsSent: ms });
    await tick();
  }
  return { pipeline, calls, actions, talk, frames, emit: event => send(event) };
}

test("11 seconds of uninterrupted English never spends the final upload on a preview", async () => {
  const { pipeline, calls, actions, talk, frames } = fixture({ mode: "chunked" });
  await pipeline.start();
  await talk(11_000);
  frames(1200);
  assert.deepEqual(actions, []);
  assert.deepEqual(calls, [[false, 11000]]);
  assert.equal(pipeline.captureSignal.aborted, false);
  frames(20_000);
  await talk(11000);
  assert.deepEqual(calls.slice(1).map(([isPreview]) => isPreview), [true, false]);
  assert.ok(pipeline.getStats().uploadRatio <= 1.3);
  await pipeline.stop();
});

test("the full first 1.8 seconds count before comparing single and dual uploads", async () => {
  for (const mode of ["dual", "chunked"]) {
    const { pipeline, talk, actions } = fixture({ mode });
    await pipeline.start();
    await talk(1800);
    assert.deepEqual(actions, []);
    assert.equal(pipeline.getStats().uploadRatio, mode === "dual" ? 2 : 1);
    await pipeline.stop();
  }
});

test("one socket and 31 short turns count 32 requests, even if billable seconds round up", async () => {
  const { pipeline, calls, actions, talk, frames } = fixture({
    batch: ({ durationMs }) => ({ text: "We can start.", audioMsSent: Math.ceil(durationMs / 1000) * 1000 }),
  });
  await pipeline.start();
  for (let i = 0; i < 31; i++) {
    await talk(1200, 2000);
    frames(600);
  }
  assert.deepEqual(actions, []);
  assert.equal(calls.length, 31);
  const snap = pipeline.governor.snapshot();
  assert.equal(snap.requests1Min, 32);
  assert.equal(snap.audioMsSent5Min, 31 * 2400);
  assert.equal(snap.totalAudioMsSent, 31 * 4000);
  assert.equal(pipeline.getStats().active, true);
  await pipeline.stop();
});

test("one breach never escalates on bookkeeping alone, but real pressure and cost do", () => {
  const g = new UsageGovernor({ startedAt: 0, now: () => 10_000, limits: { maxMeetingCostUsd: 1 } });
  g.recordHeard(10_000);
  assert.equal(g.recordUsage({ audioMsSent: 16_000 }), "drop-previews");
  for (let i = 0; i < 10; i++) {
    g.setBacklog(0);
    g.evaluate();
    assert.equal(g.recordHeard(20), "drop-previews");
  }
  assert.equal(g.recordHeard(3000), "ok");
  assert.equal(g.recordUsage({ costUsd: 1 }), "pause-capture");
});

test("status reflects the active engine instead of claiming nonexistent previews were stopped", async () => {
  for (const mode of ["dual", "chunked"]) {
    const { pipeline } = fixture({ mode });
    await pipeline.start();
    pipeline.governor.setBacklog(6);
    assert.equal(pipeline.getStats().governorAction, mode === "dual" ? "ok" : "drop-previews");
    pipeline.governor.setBacklog(8);
    assert.equal(pipeline.getStats().governorAction, mode === "dual" ? "degrade-engine" : "drop-previews");
    pipeline.governor.setBacklog(10);
    assert.equal(pipeline.getStats().governorAction, "pause-capture");
    assert.deepEqual(pipeline.getStats().breaches, ["backlog"]);
    await pipeline.stop();
  }
});

test("a failed realtime handshake leaves the configured batch route working", async () => {
  const { pipeline, talk, calls } = fixture({ failStart: true });
  await pipeline.start();
  assert.equal(pipeline.getStats().mode, "chunked");
  await talk(11_000);
  assert.deepEqual(calls, [[false, 11000]]);
  assert.equal(pipeline.assembler.getRows()[0].status, "final");
  assert.equal(pipeline.captureSignal.aborted, false);
  await pipeline.stop();
});

test("batch timeouts are not WebSocket reconnects and a dead socket is removed from live stats", async () => {
  const { pipeline, emit, talk } = fixture({ batch: () => { throw Object.assign(new Error("Timeout"), { status: 504 }); } });
  await pipeline.start();
  for (let i = 0; i < 6; i++) await talk(1200);
  assert.equal(pipeline.governor.snapshot().reconnects10Min, 0);
  emit({ type: "engine-error", error: { kind: "network", retryable: false, message: "Socket closed." } });
  await tick();
  assert.equal(pipeline.getStats().mode, "chunked");
  assert.ok(pipeline.getStats().active);
  await pipeline.stop();
});

test("send buffer congestion does not count as a new connection", async () => {
  const { pipeline, emit } = fixture();
  await pipeline.start();
  const event = { type: "engine-error", error: { kind: "network", message: "Backpressure", retryable: true } };
  for (let i = 0; i < 8; i++) emit(event);
  assert.equal(pipeline.governor.snapshot().reconnects10Min, 0);
  assert.equal(pipeline.governor.snapshot().requests1Min, 1);
  emit({ ...event, reconnecting: true });
  assert.equal(pipeline.governor.snapshot().reconnects10Min, 1);
  assert.equal(pipeline.governor.snapshot().requests1Min, 2);
  await pipeline.stop();
});

test("a stalled websocket upgrade times out and releases the socket", async () => {
  const ws = Object.assign(new EventTarget(), { readyState: 0, close() { this.readyState = 3; } });
  let deadline;
  const engine = new OpenAiLiveEngine({
    proxyUrl: "ws://localhost/test", createWebSocket: () => ws,
    setTimeout: (callback, ms) => { deadline = { callback, ms }; return 1; }, clearTimeout() {},
  });
  const events = [];
  const started = engine.start({ credentials: { mode: "server-proxy" } }, ev => events.push(ev));
  await tick();
  assert.ok(deadline.ms > 0 && deadline.ms <= 10000);
  deadline.callback();
  await assert.rejects(started, { kind: "timeout" });
  assert.equal(events.at(-1).error.kind, "timeout");
  assert.equal(ws.readyState, 3);
  assert.equal(engine.state, "closed");
});

test("a hard speech refusal stops capture, while one live session expiring allows batch", async () => {
  for (const err of [{ status: 429, code: "INVITE_SPEECH_QUOTA_EXHAUSTED" }, { kind: "config" }]) {
    let pauses = 0;
    const { pipeline, talk, calls } = fixture({
      batch: () => { throw Object.assign(new Error("Speech unavailable"), err); },
      onPauseCapture: () => pauses++,
    });
    await pipeline.start();
    await talk(2000);
    await talk(2000);
    assert.equal(pauses, 1);
    assert.equal(pipeline.getStats().active, false);
    assert.equal(calls.length, 1);
    await pipeline.stop();
  }
  const { pipeline, emit } = fixture();
  await pipeline.start();
  emit({ type: "engine-error", error: { kind: "quota", sessionLimit: true, retryable: false, message: "Session ended" } });
  assert.equal(pipeline.getStats().mode, "chunked");
  assert.equal(pipeline.getStats().active, true);
  await pipeline.stop();
});

test("the app transport does not issue the identical translation twice on a quota error", async () => {
  let calls = 0;
  const { pipeline } = fixture({ translateEnabled: true, translateTransport: async () => {
    calls++;
    throw Object.assign(new Error("Trial exhausted"), { kind: "config" });
  } });
  const result = await pipeline.translationService.translate({ rowId: "one", sentences: ["Hello there."] });
  assert.equal(result.status, "error");
  assert.equal(calls, 1);
});
