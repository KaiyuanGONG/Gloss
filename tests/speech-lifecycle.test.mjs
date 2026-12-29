import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { TranscriptAssembler } from "../src/lib/speech/assembler.mjs";
import { ChunkedEngine } from "../src/lib/speech/chunked-engine.mjs";
import { OpenAiLiveEngine } from "../src/lib/speech/engines/openai-live.mjs";
import { createV2SpeechPipeline, finishSpeechCapture } from "../src/lib/speech/v2-pipeline.mjs";

const frame = (channel, at) => ({ channel, at, samples: new Int16Array(320).fill(at + 1), sampleRate: 16_000 });
const final = (segmentId, text, source, rev, start = 0) => ({
  type: "final", segmentId, text, rev, source, span: { start, end: start + 1000 },
});
const config = { meetingId: "same", channel: "system", languages: ["fr"], keywords: [], credentials: { mode: "server-proxy" } };

test("Worker delay, simultaneous channels and resume preserve each first sample, caption and charge exactly once", async () => {
  const ids = new Set(), segments = new Set();
  for (const channel of ["system", "mic", "system"]) {
    for (const lag of [0, 40, 240, 1000]) {
      const uploads = [];
      const pipeline = createV2SpeechPipeline({
        meetingId: "same", channel, config: { sttPlan: "chunked" }, startedAt: 50_000, wallOrigin: 10_000,
        createEngine: (id, { governor }) => new ChunkedEngine({
          id, governor, caps: { kind: "chunked" },
          transcribe: async ({ wav }) => {
            uploads.push(new Int16Array(wav, 44));
            return { text: "Good morning everyone.", costUsd: 0.01 };
          },
        }),
      });
      await pipeline.start();
      for (let at = 0; at < 2000 + lag; at += 20) pipeline.pushFrame(frame(channel, at));
      pipeline.pushGateEvent({ type: "speech-start", channel, at: 2000 });
      for (let at = 2000 + lag; at < 3000; at += 20) pipeline.pushFrame(frame(channel, at));
      pipeline.pushGateEvent({ type: "speech-end", channel, at: 3000, reason: "flush" });
      await pipeline.stop();
      assert.equal(uploads.length, 1);
      assert.equal(uploads[0].length, 16_000);
      for (let i = 0; i < 50; i++) assert.ok(Math.abs(uploads[0][i * 320] - (2001 + i * 20)) <= 1);
      const { totalRequests, totalAudioMsSent, totalCostUsd } = pipeline.governor.snapshot();
      assert.deepEqual([totalRequests, totalAudioMsSent, totalCostUsd], [1, 1000, 0.01]);
      const [row] = pipeline.assembler.getRows();
      assert.equal(row.wall.start, 12_000);
      assert.equal(ids.has(row.id), false);
      assert.equal(segments.has(row.segmentIds[0]), false);
      ids.add(row.id);
      segments.add(row.segmentIds[0]);
    }
  }
});

test("quota interruption closes both channels before their worklets can upload tails, normal pause drains both", async () => {
  for (const interrupted of [true, false]) {
    const uploads = [];
    const atFlush = [];
    const channels = await Promise.all(["system", "mic"].map(async channel => {
      const pipeline = createV2SpeechPipeline({
        meetingId: "paired", channel, config: { sttPlan: "chunked" },
        createEngine: (id, { governor }) => new ChunkedEngine({
          id, governor, caps: { kind: "chunked" },
          transcribe: async () => { uploads.push(channel); return { text: "Last sentence." }; },
        }),
      });
      await pipeline.start();
      pipeline.pushGateEvent({ type: "speech-start", channel, at: 0 });
      for (let at = 0; at < 1000; at += 20) pipeline.pushFrame(frame(channel, at));
      const stopCapture = async () => {
        atFlush.push(pipeline.captureSignal.aborted);
        pipeline.pushGateEvent({ type: "speech-end", channel, at: 1000, reason: "flush" });
        await tick();
      };
      return () => finishSpeechCapture(pipeline, stopCapture, () => interrupted);
    }));
    assert.deepEqual(await Promise.all(channels.map(finish => finish())), [!interrupted, !interrupted]);
    assert.deepEqual(atFlush, [interrupted, interrupted]);
    assert.deepEqual(uploads.sort(), interrupted ? [] : ["mic", "system"]);
  }
});

test("Refine wins for all live/refine arrival orders and revision numbers, without retranslation storms", () => {
  for (const liveRev of [1, 2, 9]) {
    const live = final("s", "Budget is 10 dollars.", "stream", liveRev);
    const refine = final("s", "Budget is 20 dollars.", "refine", 1);
    for (const [a, b] of [[live, refine], [refine, live]]) {
      const calls = [];
      const assembler = new TranscriptAssembler({ onTranslate: (req) => calls.push(req.sentences[0]) });
      const [row] = assembler.push(a);
      for (const event of [b, live, refine, { ...live, type: "partial", rev: 99 }]) assembler.push(event);
      assert.deepEqual(assembler.getRows().map(r => [r.id, r.text, r.status]), [[row.id, refine.text, "final"]]);
      assert.deepEqual(calls, a === refine ? [refine.text] : [live.text, refine.text]);
    }
  }
});

test("Splits, merges and late translations preserve row lookups and context across the full transcript", () => {
  const a = new TranscriptAssembler();
  const ids = [];
  for (let i = 0; i < 40; i++) ids.push(a.push(final(String(i), "Original " + i + ".", "stream", 1, i * 2000))[0].id);
  for (const rev of [2, 3]) {
    for (let i = 0; i < 40; i += 3) {
      a.push(final(String(i), "Original " + i + "." + (rev === 2 ? " New sentence." : ""), "refine", rev, i * 2000));
      const rows = a.getRows();
      for (let n = 0; n < rows.length; n++) {
        assert.deepEqual(a.getRow(rows[n].id), rows[n]);
        assert.deepEqual(a.getContext(rows[n].id), rows.slice(Math.max(0, n - 2), n).map(r => r.text));
      }
    }
  }
  assert.deepEqual(a.getRows().map(r => r.id), ids);
});

test("Fresh refine IDs replace only covered segments, even in a merged sentence with late live events", () => {
  for (const order of [[0, 1], [1, 0]]) {
    const a = new TranscriptAssembler();
    const drafts = [final("s0", "We should", "stream", 1), final("s1", "eat today.", "stream", 1, 1250)];
    for (const draft of drafts) a.push(draft);
    const [original] = a.getRows();
    for (const i of order) {
      a.push(final("r" + i, ["We must", "meet today."][i], "refine", 1, i * 1250));
      a.push({ ...drafts[i], rev: 9 });
    }
    assert.deepEqual(a.getRows().map(r => [r.id, r.text, r.status]), [[original.id, "We must meet today.", "final"]]);
  }
});

test("A local stutter cannot discard a whole turn, while stand-alone loops still disappear", async () => {
  for (const [lang, opening, ending, loops] of [
    ["en", "The finance committee asked for a review of the revised forecast",
      "before our next meeting with the investors on Friday.", ["the ", "we need ", "perhaps, "]],
    ["fr", "Notre équipe a vérifié le dossier avec les responsables",
      "avant de soumettre les résultats au conseil en décembre.", ["le ", "on va ", "alors, "]],
    ["zh", "项目组已经完成本季度的成本核算，", "下周将向各部门提交核对后的完整报表。", ["等等", "所以，"]],
  ]) {
    for (const token of loops) for (const count of [4, 5, 6]) {
      const send = {};
      const pipeline = createV2SpeechPipeline({
        meetingId: "test", config: { sttPlan: "mai-hybrid", meetingLang: lang }, translateEnabled: false,
        createEngine: (id, { role }) => ({
          id, async start(cfg, emit) { send[role] = emit; }, async stop() {}, gate() {}, push() {},
        }),
      });
      await pipeline.start();
      const loop = token.repeat(count).trim();
      const sentence = [opening, loop, ending].join(" ");
      for (const [role, source] of [["streaming", "stream"], ["chunked", "refine"]]) {
        send[role](final("turn", sentence, source, 1));
        send[role](final("noise", loop, source, 1, 2000));
      }
      await pipeline.stop();
      assert.deepEqual(pipeline.getRawSegments().map(s => s.id), ["turn"], sentence);
      const text = pipeline.assembler.getRows().map(r => r.text).join(" ");
      assert.ok(text.includes(opening) && text.includes(ending), sentence);
    }
  }
});

test("Rejected or empty finals cannot resurface stale previews when capture stops", () => {
  for (const text of ["Please open", "Please open.", "Please open. Continue"]) {
    const a = new TranscriptAssembler();
    a.push({ ...final("s", text, "stream", 1), type: "partial", stableChars: text.length });
    a.discardPartial("s");
    a.flush();
    assert.deepEqual(a.getRows(), []);
  }
});

test("User stop drains missing refine and translation, error stop cancels in-flight work", async () => {
  for (const cancel of [false, true]) {
    const release = Promise.withResolvers(), began = Promise.withResolvers();
    let live;
    const pipeline = createV2SpeechPipeline({
      meetingId: "same", config: { sttPlan: "mai-hybrid" },
      createEngine: (id, { role }) => ({
        id, async start(cfg, emit) { if (role === "streaming") live = emit; },
        async stop() {}, gate() {}, push() {},
      }),
      translateTransport: async ({ signal }) => {
        began.resolve(signal);
        signal.addEventListener("abort", () => release.reject(signal.reason), { once: true });
        return release.promise;
      },
    });
    await pipeline.start();
    live(final("s", "Open the window", "stream", 3));
    let drained = false;
    const stop = pipeline.stop().then(() => { drained = true; });
    await tick();
    assert.equal(drained, false);
    const signal = await began.promise;
    if (cancel) await pipeline.stop("error");
    else release.resolve({ translations: ["请打开窗户。"] });
    await stop;
    assert.equal(signal.aborted, cancel);
    assert.equal(pipeline.captureSignal.aborted, cancel);
    const [row] = pipeline.assembler.getRows();
    assert.equal(row.status, "final");
    assert.equal(row.translation?.text, cancel ? undefined : "请打开窗户。");
  }
});

test("late batch-only rows preserve the context of multi-sentence groups in all arrival orders", () => {
  for (const order of ["012", "021", "102", "120", "201", "210"]) {
    const a = new TranscriptAssembler();
    for (const n of order) a.push(final("c" + n, ["Open now.", "First line. Second line.", "End here."][n], "refine", 1, n * 2000));
    const rows = a.getRows();
    assert.deepEqual(rows.map(r => r.text), ["Open now.", "First line.", "Second line.", "End here."]);
    assert.deepEqual(a.getContext(rows.at(-1).id), ["First line.", "Second line."]);
    for (const row of rows) assert.deepEqual(a.getRow(row.id), row);
  }
});

test("valid live sentences finish immediately on missing refine regardless of response order", async () => {
  for (const first of [true, false]) for (const failure of ["", "error"]) {
    const emit = {};
    const pipeline = createV2SpeechPipeline({
      meetingId: "paired", config: { sttPlan: "mai-hybrid" },
      createEngine: (id, { role }) => ({
        id, async start(_, callback) { emit[role] = callback; }, push() {}, gate() {}, async stop() {},
      }),
    });
    await pipeline.start();
    const live = () => emit.streaming(final("clip", "We should start now.", "stream", 1));
    const batch = () => emit.chunked(failure ? {
      type: "engine-error", segmentId: "clip", error: { kind: "server", retryable: true },
    } : final("clip", "", "refine", 1));
    for (const send of first ? [live, batch] : [batch, live]) send();
    assert.deepEqual(pipeline.assembler.getRows().map(r => [r.text, r.status, r.textSource]),
      [["We should start now.", "final", "stream"]]);
    await pipeline.stop();
  }
});

test("a stream-only capture cannot keep listening silently after its only engine stops", async () => {
  for (const trigger of ["governor", "quota"]) {
    let emit, paused = 0, stopped = 0;
    const pipeline = createV2SpeechPipeline({
      meetingId: "solo", config: { sttPlan: "openai-only" }, usageLimits: { maxUploadRatio: 1.5 },
      createEngine: id => ({ id, async start(_, send) { emit = send; }, async stop() { stopped++; } }),
      onPauseCapture() { paused++; },
    });
    await pipeline.start();
    if (trigger === "quota") emit({ type: "engine-error", error: { kind: "quota", retryable: false } });
    else {
      pipeline.governor.recordHeard(2000);
      for (let i = 0; i < 2; i++) emit({ type: "usage", audioMsSent: 6000, requests: 1 });
    }
    await tick();
    assert.equal(pipeline.getStats().active, false);
    assert.equal(paused, 1);
    assert.equal(stopped, 1);
  }
});

class Socket extends EventTarget {
  readyState = 0;
  sent = [];
  send(data) { this.sent.push(JSON.parse(data)); }
  open() { this.readyState = 1; this.dispatchEvent(new Event("open")); }
  close(code = 1000) { this.readyState = 3; this.dispatchEvent(Object.assign(new Event("close"), { code })); }
}

test("Stop during socket setup settles start; 4002 and 4402 quota close codes never reconnect", { timeout: 2000 }, async () => {
  for (const code of [null, 4002, 4402]) {
    const ws = new Socket(), errors = [];
    const engine = new OpenAiLiveEngine({ createWebSocket: () => ws });
    const ready = engine.start(config, (ev) => errors.push(ev.error));
    await tick();
    if (code) {
      ws.open();
      await ready;
      ws.close(code);
      assert.equal(errors.at(-1).kind, "quota");
      assert.equal(errors.at(-1).retryable, false);
      assert.equal(engine.reconnectCount, 0);
    }
    await engine.stop("error");
    await ready;
    assert.equal(engine.state, "closed");
    assert.equal(ws.readyState, 3);
  }
});

test("Reconnection replays each utterance before its own commit and binds fresh vendor IDs", async () => {
  for (const count of [2, 3, 5]) {
    const sockets = [], events = [];
    let reconnect;
    const engine = new OpenAiLiveEngine({
      createWebSocket: () => { const ws = new Socket(); sockets.push(ws); return ws; },
      setTimeout: (callback) => { reconnect = callback; return 1; }, preRollMs: 0, postRollMs: 0,
    });
    const start = engine.start(config, ev => events.push(ev));
    await tick();
    sockets[0].open();
    await start;
    for (let i = 0; i < count; i++) {
      engine.gate({ type: "speech-start", channel: "system", at: i * 300 });
      engine.push(frame("system", i * 300));
      engine.gate({ type: "speech-end", channel: "system", at: i * 300 + 20, reason: "flush" });
      if (!i) {
        engine.bindItemId("old", { fromCommit: true });
        sockets[0].close(1006);
      }
    }
    const reopened = reconnect();
    await tick();
    sockets[1].open();
    await reopened;
    assert.deepEqual(sockets[1].sent.slice(1).map(m => m.type),
      Array(count).fill(["input_audio_buffer.append", "input_audio_buffer.commit"]).flat());
    for (let i = 0; i < count; i++) engine.bindItemId("new" + i, { fromCommit: true });
    for (let i = count - 1; i >= 0; i--) engine.handleTranscriptionCompleted("new" + i, "Segment " + i);
    const finals = events.filter(e => e.type === "final");
    assert.equal(finals.length, count);
    for (const event of finals) assert.equal(event.segmentId, "same:system:" + (Number(event.text.split(" ")[1]) + 1));
    await engine.stop("error");
  }
});
