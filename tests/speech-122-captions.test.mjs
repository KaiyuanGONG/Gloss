import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { TranscriptAssembler } from "../src/lib/speech/assembler.mjs";
import { createSpeechBus } from "../src/lib/speech/bus.mjs";
import { TranslationService } from "../src/lib/speech/translation-service.mjs";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";

function event(text, rev, source) {
  return {
    segmentId: "test:mic:1", text, rev,
    span: { start: 100, end: source ? 20100 : 100 + rev * 300 },
    ...(source ? { type: "final", source } : { type: "partial", stableChars: text.length }),
  };
}

test("later live words cannot restart a closed fragment's 750 ms wait", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const a = new TranscriptAssembler({ bus: null, onTranslate: req => requests.push(req.sentences[0]) });
  a.push(event("Then.", 1));
  t.mock.timers.tick(300);
  a.push(event("Then. Apples", 2));
  t.mock.timers.tick(300);
  a.push(event("Then. Apples taste", 3));
  t.mock.timers.tick(149);
  assert.deepEqual(requests, []);
  t.mock.timers.tick(1);
  assert.deepEqual(requests, ["Then."]);
  a.push(event("Then. Apples taste great.", 4, "refine"));
  t.mock.timers.tick(1000);
  assert.deepEqual(requests, ["Then.", "Apples taste great."]);
});

test("correcting a waiting fragment cancels its original translation", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const a = new TranscriptAssembler({ bus: null, onTranslate: req => requests.push(req.sentences[0]) });
  a.push(event("This.", 1));
  t.mock.timers.tick(700);
  a.push(event("This is an example.", 2, "refine"));
  t.mock.timers.tick(1000);
  assert.deepEqual(requests, ["This is an example."]);
});

test("a punctuation-only split keeps the first visible ID even when its suffix is much longer", () => {
  const calls = [];
  const a = new TranscriptAssembler({ bus: null, onTranslate: req => calls.push(req.sentences[0]) });
  const tail = "Today we compare the results from two separate trials with independent data from our field experiment.";
  const [draft] = a.push(event("Good morning", 1));
  const original = "Good morning " + tail;
  a.push(event(original, 2, "stream"));
  const stale = { status: "final", text: "整句译文", sourceText: original, perSentence: [] };
  a.applyTranslation(draft.id, stale);
  a.push(event("Good morning. " + tail, 3, "refine"));
  const [first, second] = a.getRows();
  assert.equal(first.id, draft.id);
  assert.equal(first.text, "Good morning.");
  assert.notEqual(second.id, draft.id);
  assert.equal(second.text, tail);
  assert.ok(!first.translation && !second.translation);
  assert.equal(a.applyTranslation(draft.id, stale), null);
  assert.deepEqual(calls, [original, first.text, second.text]);
});

test("a small split suffix never inherits a whole translation or shifts unchanged neighbors", () => {
  const calls = [];
  const a = new TranscriptAssembler({ bus: null, onTranslate: req => calls.push(req.sentences[0]) });
  const body = "The results in our second experiment agree with all the predictions from the original field study";
  a.push(event("Hello. " + body + " thanks. Goodbye.", 1, "stream"));
  const old = a.getRows();
  for (const row of old) a.applyTranslation(row.id, {
    status: "final", sourceText: row.text, text: "译文" + row.id, perSentence: [],
  });
  a.push(event("Hello. " + body + ". Thanks. Goodbye.", 2, "refine"));
  const next = a.getRows();
  assert.equal(next.length, 4);
  assert.deepEqual([next[0].id, next[1].id, next[3].id], old.map(r => r.id));
  assert.ok(!old.some(r => r.id === next[2].id));
  assert.equal(next[0].translation.text, "译文" + old[0].id);
  assert.equal(next[3].translation.text, "译文" + old[2].id);
  assert.ok(!next[1].translation && !next[2].translation);
  assert.deepEqual(calls.slice(3), [body + ".", "Thanks."]);
});

test("an inserted sentence with new words still aligns by content", () => {
  const a = new TranscriptAssembler({ bus: null });
  const text = "These results agree with the predictions.";
  const [original] = a.push(event(text, 1, "stream"));
  a.push(event("Welcome back. " + text, 2, "refine"));
  const rows = a.getRows();
  assert.equal(rows[1].id, original.id);
});

function controlledService(fallbackModel = "") {
  const calls = [];
  const service = new TranslationService({
    fallbackModel,
    transport: params => {
      const { promise, resolve, reject } = Promise.withResolvers();
      calls.push({ ...params, resolve, reject });
      return promise;
    },
  });
  return { calls, service };
}

test("live translations use UI metadata only, never the canonical caption, cache, bus or downstream", async () => {
  const { calls, service } = controlledService();
  const bus = createSpeechBus();
  const drafts = [], published = [], downstream = [];
  bus.on("caption", row => published.push(row));
  const pipeline = createV2SpeechPipeline({
    meetingId: "test", channel: "mic", bus, translationService: service,
    config: { sttPlan: "chunked", meetingLang: "en", targetLang: "zh" },
    onCaption: (row, meta) => {
      if (meta.translationDraft !== undefined) drafts.push([row.id, meta.translationDraft]);
    },
    onDownstreamRow: row => downstream.push(row),
  });
  const [row] = pipeline.assembler.push(event("Good morning.", 1, "chunk"));
  const initial = [published.length, downstream.length];
  calls[0].onProgress("早");
  calls[0].onProgress("早上");
  calls[0].onProgress("早上");
  await tick();
  assert.deepEqual(drafts, [[row.id, "早"], [row.id, "早上"]]);
  assert.equal(pipeline.assembler.getRow(row.id).translation, undefined);
  assert.deepEqual([published.length, downstream.length], initial);
  assert.equal(service.cacheSize, 0);
  calls[0].resolve(["早上好。"]);
  await pipeline.assembler.drainTranslations();
  assert.deepEqual(drafts.at(-1), [row.id, ""]);
  assert.equal(service.cacheSize, 1);
  assert.equal(downstream.at(-1).translation.text, "早上好。");
  assert.equal(published.at(-1).translation.status, "final");
  calls[0].onProgress("晚到");
  await tick();
  assert.equal(drafts.length, 3);
});

test("shared progress replays to new subscribers and respects cancellation, context and resets", async () => {
  const { calls, service } = controlledService();
  const controller = new AbortController();
  const a = [], b = [], c = [];
  const request = { sentences: ["Bank."], context: ["Loan."] };
  const first = service.translate({ ...request, signal: controller.signal, onProgress: t => a.push(t) });
  calls[0].onProgress("银");
  const second = service.translate({ ...request, onProgress: t => b.push(t) });
  const third = service.translate({ ...request, context: ["River."], onProgress: t => c.push(t) });
  assert.equal(calls.length, 2);
  assert.deepEqual(b, ["银"]);
  controller.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(calls[0].signal.aborted, false);
  calls[0].onProgress("");
  calls[0].onProgress("银行");
  calls[1].onProgress("河");
  calls[1].resolve(["河岸"]);
  calls[0].resolve(["银行"]);
  await Promise.all([second, third]);
  assert.deepEqual(a, ["银", ""]);
  assert.deepEqual(b, ["银", "", "银行", ""]);
  assert.deepEqual(c, ["河", ""]);
});

test("fallback, runaway text, truncation retry and errors clear drafts without stale callbacks or cache", async () => {
  const { calls, service } = controlledService("fallback");
  const source = "We study the signals from two sensors to estimate the local field.";
  const drafts = [];
  const result = service.translate({ sentences: [source], context: ["Earlier speech."], onProgress: text => drafts.push(text) });
  calls[0].onProgress("最初");
  calls[0].reject(new Error("unavailable"));
  await tick();
  calls[0].onProgress("太晚");
  calls[1].onProgress("重试");
  calls[1].onProgress("我".repeat(500));
  calls[1].onProgress("短");
  calls[1].resolve(["短"]);
  await tick();
  assert.equal(calls[2].retriedWithoutContext, true);
  calls[1].onProgress("晚到");
  calls[2].onProgress("二次");
  calls[2].reject(new Error("offline"));
  assert.equal((await result).status, "incomplete");
  assert.deepEqual(drafts, ["最初", "", "重试", "", "短", "", "二次", ""]);
  assert.equal(service.cacheSize, 0);
});

test("a small source correction and cancellation clear only their original draft and reject late results", async () => {
  const { calls, service } = controlledService();
  const drafts = [];
  const a = new TranscriptAssembler({
    bus: null, translationService: service,
    onCaption: (row, meta) => {
      if (meta.translationDraft !== undefined) drafts.push([row.text, meta.translationDraft]);
    },
  });
  const original = "We received ample support from the entire staff in January.";
  const revised = original.replace("January", "February");
  const [row] = a.push(event(original, 1, "stream"));
  calls[0].onProgress("一月");
  await tick();
  a.push(event(revised, 2, "refine"));
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve(["一月旧结果"]);
  calls[0].onProgress("过期");
  calls[1].onProgress("二月");
  await tick();
  a.cancelTranslations();
  calls[1].onProgress("取消后");
  calls[1].resolve(["取消后的回复"]);
  await tick();
  assert.deepEqual(drafts, [[original, "一月"], [original, ""], [revised, "二月"], [revised, ""]]);
  assert.equal(a.getRow(row.id).translation, undefined);
  assert.equal(service.cacheSize, 0);
});

test("a multi-sentence request never displays one uncached sentence as the entire translation", async () => {
  const { calls, service } = controlledService();
  const drafts = [];
  const result = service.translate({ sentences: ["Bank.", "bank"], onProgress: text => drafts.push(text) });
  calls[0].onProgress?.("银");
  calls[0].resolve(["银行"]);
  assert.equal((await result).text, "银行银行");
  assert.deepEqual(drafts, []);
});

test("synchronous progress follows row creation and an error clears the draft", async () => {
  const changes = [];
  const a = new TranscriptAssembler({
    bus: null,
    translationService: new TranslationService({
      fallbackModel: "",
      transport: async ({ onProgress }) => {
        onProgress("草稿");
        throw new Error("offline");
      },
    }),
    onCaption: (row, meta) => changes.push(meta.translationDraft ?? row.translation?.status ?? meta.action),
  });
  a.push(event("Good morning.", 1, "chunk"));
  await a.drainTranslations();
  assert.deepEqual(changes, ["created", "草稿", "", "error"]);
  assert.equal(a.getRows()[0].translation.text, "");
});

test("late speaker embeddings preserve confidence and cannot replace a manual assignment", () => {
  const a = new TranscriptAssembler({ bus: null });
  const clip = event("Good morning.", 1, "stream");
  const [row] = a.push(clip);
  const ref = { id: "S1", confirmed: false, source: "embedding", score: 0.42 };
  const change = { from: "S1", to: "S1", reason: "merge", segmentIds: [clip.segmentId], speakerRef: ref };
  a.relabelSpeaker(change);
  assert.deepEqual(a.getRow(row.id).speakerRef, ref);
  a.push({ ...clip, source: "refine", rev: 2 });
  assert.deepEqual(a.getRow(row.id).speakerRef, ref);
  a.relabelSpeaker({ ...change, to: "S2", reason: "user", speakerRef: undefined });
  a.relabelSpeaker({ ...change, from: "S2" });
  a.push({ ...clip, source: "refine", rev: 3 }, ref);
  const chosen = a.getRow(row.id).speakerRef;
  assert.deepEqual([chosen.id, chosen.confirmed, chosen.source], ["S2", true, "user"]);
});
