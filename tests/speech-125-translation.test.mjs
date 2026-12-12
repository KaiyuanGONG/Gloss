import test from "node:test";
import assert from "node:assert/strict";
import { TranslationService } from "../src/lib/speech/translation-service.mjs";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";

const send = (service, sentence, options) => service.translate({
  rowId: "caption", sentences: [sentence], source: "en", target: "zh", ...options,
});

test("a short first reply with no translation gets exactly one targeted repair", async () => {
  for (const [source, expected] of [["No.", "不。"], ["Fourteen?", "十四？"], ["Yes.", "是的。"]]) {
    const calls = [];
    const service = new TranslationService({
      fallbackModel: "", translationRepair: true,
      transport: async msg => {
        calls.push(msg);
        return [msg.repair === "empty" ? expected : ""];
      },
    });
    const first = await send(service, source);
    assert.equal(first.status, "final");
    assert.equal(first.text, expected);
    assert.equal(first.guard?.reason, "empty");
    assert.equal(first.guard?.retried, true);
    assert.deepEqual(calls.map(x => x.repair), [undefined, "empty"]);
    assert.equal(calls[1].retriedWithoutContext, false);
    assert.equal((await send(service, source)).perSentence[0].cached, true);
    assert.equal(calls.length, 2);
  }
});

test("empty, runaway and truncated answers stay distinct, capped and uncached on repeated failure", async () => {
  for (const [reason, source, broken] of [
    ["empty", "Then.", ""],
    ["runaway", "Thank you.", "谢谢".repeat(75)],
    ["truncated", "We need to finish the entire review well before this coming Friday.", "周五。"],
  ]) {
    const calls = [];
    const service = new TranslationService({
      fallbackModel: "", translationRepair: true,
      transport: async msg => { calls.push(msg); return [broken]; },
    });
    const result = await send(service, source, { context: ["A line."] });
    assert.equal(result.status, "incomplete");
    assert.equal(result.guard?.reason, reason);
    assert.equal(result.text, reason === "truncated" ? broken : "");
    assert.equal(service.cacheSize, 0);
    assert.deepEqual(calls.map(x => x.repair), [undefined, reason]);
    assert.deepEqual(calls[1].payload, { sentences: [source] });
    assert.equal(calls[1].retriedWithoutContext, true);
  }
});

test("the product pipeline opts into changed repair requests and a rate limit is not a quality retry", async () => {
  const calls = [];
  let receive;
  const pipeline = createV2SpeechPipeline({
    channel: "mic", meetingId: "repair", startedAt: 0,
    config: { meetingLang: "en", targetLang: "zh", sttPlan: "chunked" },
    env: { hasOpenAI: true }, translationRepair: true,
    translateTransport: async msg => {
      calls.push(msg);
      if (msg.payload.sentences[0] === "Next question.") throw Object.assign(new Error("Wait"), { status: 429 });
      return [msg.repair === "empty" ? "不。" : ""];
    },
    createEngine: id => ({
      id, async start(_, emit) { receive = emit; }, gate() {}, push() {}, async stop() {},
    }),
  });
  await pipeline.start();
  try {
    for (const [i, text] of ["No.", "Next question."].entries()) {
      receive({ type: "final", segmentId: "mic:" + i, span: { start: 2000 * i, end: 2000 * i + 1200 }, rev: 1, source: "chunk", text });
      await pipeline.assembler.drainTranslations();
    }
    const rows = pipeline.assembler.getRows();
    assert.deepEqual(rows.map(x => x.translation?.status), ["final", "error"]);
    assert.equal(rows[0].translation.text, "不。");
    assert.deepEqual(calls.map(x => x.repair), [undefined, "empty", undefined]);
  } finally { await pipeline.stop(); }
});

test("a stale repair cannot write its result, and concurrent subscribers share the retry", async () => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  let calls = 0;
  const service = new TranslationService({
    fallbackModel: "", translationRepair: true,
    transport: async msg => {
      calls++;
      if (!msg.repair) return [""];
      started.resolve();
      return gate.promise;
    },
  });
  const a = new AbortController();
  const first = send(service, "Wait.", { signal: a.signal });
  const next = send(service, "Wait.", { rowId: "second" });
  await started.promise;
  a.abort();
  gate.resolve(["稍等。"]);
  await assert.rejects(first, /abort/i);
  assert.equal((await next).text, "稍等。");
  assert.equal(calls, 2);
});
