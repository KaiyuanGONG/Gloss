import assert from "node:assert/strict";
import test from "node:test";
import { createSpeechBus, speechBus } from "../src/lib/speech/bus.mjs";
import { isDownstreamReady } from "../src/lib/speech/defaults.mjs";
import {
  TranscriptAssembler,
  canReuseRowTranslation,
  endsWithContinuation,
  extractNumbers,
  splitSentences,
  wordEditRatio,
} from "../src/lib/speech/assembler.mjs";
import {
  evaluateTranslationGuard,
  isRunawayTranslation,
  isTruncatedTranslation,
} from "../src/lib/speech/translation-guard-v2.mjs";
import {
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  TranslationService,
  modelConfigFor,
  normalizeCacheSentence,
} from "../src/lib/speech/translation-service.mjs";

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

test.after(() => {
  speechBus.clear();
});

test("splitSentences protects abbreviations, decimals, semver, and CJK punctuation", () => {
  const abbr = splitSentences(
    "Dr. Smith and Mr. Chen tested v1.2.0 at 3.14 p.m. today. Everything ran on Node.js, e.g. faster!",
    { isFinal: true },
  );
  assert.deepEqual(
    abbr.sentences.map((s) => s.text),
    [
      "Dr. Smith and Mr. Chen tested v1.2.0 at 3.14 p.m. today.",
      "Everything ran on Node.js, e.g. faster!",
    ],
  );
  assert.equal(abbr.tail, null);

  const initials = splitSentences("J. K. Rowling spoke with John F. Kennedy. Next topic?", {
    isFinal: true,
  });
  assert.deepEqual(
    initials.sentences.map((s) => s.text),
    ["J. K. Rowling spoke with John F. Kennedy.", "Next topic?"],
  );

  const cjk = splitSentences("大家准备好了吗？我们开始吧！进度是 99.5%。还差一点", {
    isFinal: true,
  });
  assert.deepEqual(
    cjk.sentences.map((s) => s.text),
    ["大家准备好了吗？", "我们开始吧！", "进度是 99.5%。"],
  );
  assert.equal(cjk.tail?.text, "还差一点");

  // Streaming lookahead waits at trailing `3.` so `3.14` never mis-splits mid-stream.
  const partialNum = splitSentences("Pi is 3.", { stableChars: 8, isFinal: false });
  assert.equal(partialNum.sentences.length, 0);
  assert.equal(partialNum.tail?.text, "Pi is 3.");

  const partialDone = splitSentences("Pi is 3.14. Next", { stableChars: 11, isFinal: false });
  assert.deepEqual(
    partialDone.sentences.map((s) => s.text),
    ["Pi is 3.14."],
  );
  assert.equal(partialDone.tail?.text, "Next");
});

test("TranscriptAssembler closes streaming sentences inside stableChars early while keeping unclosed tail partial", () => {
  const bus = createSpeechBus();
  const busSeen = [];
  bus.on("caption", (row) => busSeen.push(row));

  const translateRequests = [];
  const assembler = new TranscriptAssembler({
    bus,
    onTranslate: (req) => translateRequests.push(req),
  });

  // Period of sentence 1 is OUTSIDE stableChars (11 < 12) -> stays partial, no translation.
  assembler.push(
    {
      type: "partial",
      segmentId: "m1:system:1",
      text: "Hello world.",
      span: { start: 100, end: 900 },
      rev: 1,
      stableChars: 11,
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  assert.equal(assembler.getRows().length, 1);
  assert.equal(assembler.getRows()[0].status, "partial");
  assert.equal(isDownstreamReady(assembler.getRows()[0]), false);
  assert.equal(translateRequests.length, 0);

  // Sentence 1 enters stableChars; sentence 2 is still partial.
  assembler.push(
    {
      type: "partial",
      segmentId: "m1:system:1",
      text: "Hello world. How are",
      span: { start: 100, end: 1800 },
      rev: 2,
      stableChars: 16,
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  const rowsMid = assembler.getRows();
  assert.equal(rowsMid.length, 2);
  assert.equal(rowsMid[0].text, "Hello world.");
  assert.equal(rowsMid[0].status, "closed");
  assert.equal(isDownstreamReady(rowsMid[0]), false);
  assert.equal(rowsMid[1].text, "How are");
  assert.equal(rowsMid[1].status, "partial");
  assert.equal(translateRequests.length, 1);
  assert.deepEqual(translateRequests[0].sentences, ["Hello world."]);

  // Sentence 2 completes in stableChars; sentence 1 must NOT re-translate.
  assembler.push(
    {
      type: "partial",
      segmentId: "m1:system:1",
      text: "Hello world. How are you?",
      span: { start: 100, end: 2500 },
      rev: 3,
      stableChars: 25,
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  const rowsClosed = assembler.getRows();
  assert.equal(rowsClosed.length, 2);
  assert.equal(rowsClosed[1].status, "closed");
  assert.equal(rowsClosed[1].id, rowsMid[1].id);
  assert.equal(translateRequests.length, 2);
  assert.deepEqual(translateRequests[1].sentences, ["How are you?"]);
  assert.deepEqual(translateRequests[1].context, ["Hello world."]);
  assert.ok(busSeen.some((r) => r.id === rowsClosed[0].id && r.status === "closed"));
});

test("Non-streaming chunk/local final events close directly to final and are downstream ready", () => {
  const requests = [];
  const assembler = new TranscriptAssembler({
    bus: null,
    onTranslate: (req) => requests.push(req),
  });

  assembler.push(
    {
      type: "final",
      segmentId: "m2:mic:1",
      text: "Please check the numbers.",
      span: { start: 0, end: 1400 },
      rev: 1,
      source: "chunk",
    },
    { id: "me", confirmed: true, source: "channel" },
  );

  const rows = assembler.getRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "final");
  assert.equal(rows[0].textSource, "chunk");
  assert.equal(isDownstreamReady(rows[0]), true);
  assert.equal(requests.length, 1);
});

test("Cross-segment merge combines <= 1200 ms continuation segments for same speaker and separates others", () => {
  const assembler = new TranscriptAssembler({ bus: null });

  // 1. Exact 1200 ms gap with no terminal punctuation -> merge
  assembler.push(
    {
      type: "final",
      segmentId: "m3:system:1",
      text: "We should ship",
      span: { start: 0, end: 1000 },
      rev: 1,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  assembler.push(
    {
      type: "final",
      segmentId: "m3:system:2",
      text: "the build because.",
      span: { start: 2200, end: 3100 }, // 2200 - 1000 = 1200 ms
      rev: 1,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  // 2. Spurious period after conjunction ("because.") + 800 ms gap -> strip stray period and merge
  assert.equal(endsWithContinuation("the build because."), true);
  assembler.push(
    {
      type: "final",
      segmentId: "m3:system:3",
      text: "customers are waiting.",
      span: { start: 3900, end: 5000 }, // 3900 - 3100 = 800 ms
      rev: 1,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );

  let rows = assembler.getRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, "We should ship the build because customers are waiting.");
  assert.deepEqual(rows[0].segmentIds, ["m3:system:1", "m3:system:2", "m3:system:3"]);

  // 3. Gap 1201 ms even without punctuation -> separate row
  assembler.push(
    {
      type: "final",
      segmentId: "m3:system:4",
      text: "First unfinished part",
      span: { start: 6000, end: 7000 },
      rev: 1,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  assembler.push(
    {
      type: "final",
      segmentId: "m3:system:5",
      text: "after a long pause.",
      span: { start: 8201, end: 9200 }, // 1201 ms gap
      rev: 1,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  rows = assembler.getRows();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1].segmentIds, ["m3:system:4"]);
  assert.deepEqual(rows[2].segmentIds, ["m3:system:5"]);

  // 4. Different SpeakerRef.id within 500 ms -> separate row
  assembler.push(
    {
      type: "final",
      segmentId: "m3:system:6",
      text: "Wait until",
      span: { start: 10_000, end: 10_600 },
      rev: 1,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  assembler.push(
    {
      type: "final",
      segmentId: "m3:system:7",
      text: "tomorrow morning.",
      span: { start: 11_000, end: 11_800 }, // 400 ms gap, different speaker S2
      rev: 1,
      source: "stream",
    },
    { id: "S2", confirmed: true, source: "embedding" },
  );
  rows = assembler.getRows();
  assert.equal(rows.length, 5);
  assert.equal(rows[3].speakerRef.id, "S1");
  assert.equal(rows[4].speakerRef.id, "S2");
});

test("Refine alignment reuses translations when <= 15% edit with consistent numbers/terms, and re-translates in place when numbers or terms change", () => {
  const glossary = [{ term: "Kubernetes", translation: "Kubernetes" }];
  assert.equal(
    wordEditRatio(
      "Uh, we reviewed the Q4 product roadmap yesterday.",
      "We reviewed the Q4 product roadmap yesterday!",
    ),
    0,
  );
  assert.deepEqual(extractNumbers("We saw 15,000 users and twenty five orders in v1.2.0."), [
    "15000",
    "25",
    "1.2.0",
  ]);
  assert.equal(
    canReuseRowTranslation(
      "We will deploy 15 Kubernetes nodes to production on Friday morning.",
      "Uh, we will deploy 15 Kubernetes nodes in production on Friday morning.",
      { glossary },
    ),
    true,
  );
  assert.equal(
    canReuseRowTranslation(
      "We will deploy 15 Kubernetes nodes to production on Friday morning.",
      "We will deploy 50 Kubernetes nodes to production on Friday morning.",
      { glossary },
    ),
    false,
  );

  const translateRequests = [];
  const assembler = new TranscriptAssembler({
    bus: null,
    glossary,
    onTranslate: (req) => translateRequests.push(req),
  });

  // Stream 2 sentences in one segment.
  assembler.push(
    {
      type: "final",
      segmentId: "m4:system:1",
      text: "Uh, we will deploy 15 Kubernetes nodes on Friday morning. Budget is 10% higher.",
      span: { start: 0, end: 5000 },
      rev: 1,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );

  const closedRows = assembler.getRows();
  assert.equal(closedRows.length, 2);
  assert.equal(translateRequests.length, 2);
  const row1Id = closedRows[0].id;
  const row2Id = closedRows[1].id;

  assembler.applyTranslation(row1Id, {
    status: "final",
    sourceText: closedRows[0].text,
    text: "我们将在周五上午部署 15 个 Kubernetes 节点。",
    perSentence: [{ source: closedRows[0].text, target: "我们将在周五上午部署 15 个 Kubernetes 节点。", cached: false }],
  });
  assembler.applyTranslation(row2Id, {
    status: "final",
    sourceText: closedRows[1].text,
    text: "预算高出 10%。",
    perSentence: [{ source: closedRows[1].text, target: "预算高出 10%。", cached: false }],
  });

  // Refine: row 1 removes filler and swaps preposition (1/11 < 15%, same number 15 and term Kubernetes) -> REUSE;
  // row 2 changes number 10% -> 20% -> MUST RE-TRANSLATE in place!
  assembler.push(
    {
      type: "final",
      segmentId: "m4:system:1",
      text: "We will deploy 15 Kubernetes nodes this Friday morning. Budget is 20% higher.",
      span: { start: 0, end: 5000 },
      rev: 2,
      source: "refine",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );

  const refinedRows = assembler.getRows();
  assert.equal(refinedRows.length, 2);
  assert.equal(refinedRows[0].id, row1Id);
  assert.equal(refinedRows[1].id, row2Id);
  assert.equal(refinedRows[0].status, "final");
  assert.equal(refinedRows[1].status, "final");
  assert.equal(isDownstreamReady(refinedRows[0]), true);
  // Row 1 kept its existing translation without firing a new request.
  assert.equal(
    refinedRows[0].translation?.text,
    "我们将在周五上午部署 15 个 Kubernetes 节点。",
  );
  // Row 2 cleared stale translation and fired exactly 1 in-place re-translation.
  assert.equal(refinedRows[1].translation, undefined);
  assert.equal(translateRequests.length, 3);
  assert.equal(translateRequests[2].rowId, row2Id);
  assert.deepEqual(translateRequests[2].sentences, ["Budget is 20% higher."]);
});

test("Refine merge/split never leaves duplicate translations across rows", () => {
  const translateRequests = [];
  const assembler = new TranscriptAssembler({
    bus: null,
    onTranslate: (req) => translateRequests.push(req),
  });

  // Stream mistakenly split into two sentences; refine merges them into one.
  assembler.push({
    type: "final",
    segmentId: "m5:system:1",
    text: "We met Alex. At the summit.",
    span: { start: 0, end: 2000 },
    rev: 1,
    source: "stream",
  });
  const initialRows = assembler.getRows();
  assert.equal(initialRows.length, 2);
  assembler.applyTranslation(initialRows[0].id, {
    status: "final",
    sourceText: initialRows[0].text,
    text: "我们见了 Alex。",
    perSentence: [{ source: initialRows[0].text, target: "我们见了 Alex。", cached: false }],
  });
  assembler.applyTranslation(initialRows[1].id, {
    status: "final",
    sourceText: initialRows[1].text,
    text: "在峰会上。",
    perSentence: [{ source: initialRows[1].text, target: "在峰会上。", cached: false }],
  });

  assembler.push({
    type: "final",
    segmentId: "m5:system:1",
    text: "We met Alex at the summit.",
    span: { start: 0, end: 2000 },
    rev: 2,
    source: "refine",
  });

  const mergedRows = assembler.getRows();
  assert.equal(mergedRows.length, 1);
  assert.equal(mergedRows[0].text, "We met Alex at the summit.");
  assert.equal(mergedRows[0].translation, undefined);
  assert.equal(translateRequests.at(-1)?.sentences[0], "We met Alex at the summit.");

  // Refine splits one overly-long stream row into two -> both clear stale merged translation and re-translate cleanly.
  assembler.push({
    type: "final",
    segmentId: "m5:system:2",
    text: "First we check logs then we deploy.",
    span: { start: 4000, end: 6500 },
    rev: 1,
    source: "stream",
  });
  const splitBefore = assembler.getRows()[1];
  assembler.applyTranslation(splitBefore.id, {
    status: "final",
    sourceText: splitBefore.text,
    text: "首先我们检查日志，然后部署。",
    perSentence: [{ source: splitBefore.text, target: "首先我们检查日志，然后部署。", cached: false }],
  });

  assembler.push({
    type: "final",
    segmentId: "m5:system:2",
    text: "First we check logs. Then we deploy.",
    span: { start: 4000, end: 6500 },
    rev: 2,
    source: "refine",
  });

  const afterSplit = assembler.getRows();
  assert.equal(afterSplit.length, 3);
  assert.equal(afterSplit[1].translation, undefined);
  assert.equal(afterSplit[2].translation, undefined);
  const nonEmptyTranslations = afterSplit.map((r) => r.translation?.text).filter(Boolean);
  assert.equal(new Set(nonEmptyTranslations).size, nonEmptyTranslations.length);
});

test("relabelSpeaker updates matching segmentIds rows", () => {
  const assembler = new TranscriptAssembler({ bus: null });
  assembler.push(
    {
      type: "final",
      segmentId: "m6:system:1",
      text: "Let's start.",
      span: { start: 0, end: 800 },
      rev: 1,
      source: "chunk",
    },
    { id: "S1", confirmed: false, source: "embedding" },
  );
  const updated = assembler.relabelSpeaker({
    from: "S1",
    to: "S3",
    segmentIds: ["m6:system:1"],
    reason: "merge",
  });
  assert.equal(updated.length, 1);
  assert.equal(assembler.getRows()[0].speakerRef.id, "S3");
  assert.equal(assembler.getRows()[0].speakerRef.confirmed, true);
});

test("TranslationService uses default models, strips draft fields, caps context to 2, and falls back to gpt-5.4-mini", async () => {
  assert.equal(DEFAULT_PRIMARY_MODEL, "gemini-3.5-flash-lite");
  assert.equal(DEFAULT_FALLBACK_MODEL, "gpt-5.4-mini");
  assert.deepEqual(modelConfigFor(DEFAULT_PRIMARY_MODEL), {
    model: "gemini-3.5-flash-lite",
    reasoning_effort: "minimal",
    temperature: 0,
  });
  assert.deepEqual(modelConfigFor(DEFAULT_FALLBACK_MODEL), {
    model: "gpt-5.4-mini",
    reasoning_effort: "none",
    temperature: 0,
  });

  const calls = [];
  const service = new TranslationService({
    transport: async (params) => {
      calls.push(params);
      if (params.model === DEFAULT_PRIMARY_MODEL) {
        throw new Error("primary unavailable");
      }
      return JSON.stringify(["现在开始发布。"]);
    },
  });

  const requestWithForbiddenDraft = {
    rowId: "row_1",
    sentences: ["Start the release now."],
    source: "en",
    target: "zh",
    context: ["Context one.", "Context two.", "Context three."],
    glossary: [{ term: "release", translation: "发布" }],
    previousTranslation: "旧草稿",
    previous_translation: "old draft",
  };

  const result = await service.translate(requestWithForbiddenDraft);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, "gemini-3.5-flash-lite");
  assert.equal(calls[0].reasoning_effort, "minimal");
  assert.equal(calls[0].temperature, 0);
  assert.equal(calls[1].model, "gpt-5.4-mini");
  assert.equal(calls[1].reasoning_effort, "none");
  assert.equal(calls[1].temperature, 0);

  for (const call of calls) {
    assert.deepEqual(call.payload.context, ["Context two.", "Context three."]);
    assert.deepEqual(call.payload.glossary, [{ term: "release", translation: "发布" }]);
    assert.equal(Object.hasOwn(call.payload, "previousTranslation"), false);
    assert.equal(Object.hasOwn(call.payload, "previous_translation"), false);
    const serialized = `${call.system}\n${call.user}`;
    assert.equal(/previous_translation|previousTranslation/i.test(serialized), false);
    assert.equal(serialized.includes("旧草稿"), false);
    assert.equal(serialized.includes("old draft"), false);
  }

  assert.equal(result.status, "final");
  assert.equal(result.model, "gpt-5.4-mini");
  assert.equal(result.text, "现在开始发布。");
});

test("Translation guard detects en->zh truncation, retries once without context, and marks incomplete when still truncated or runaway", async () => {
  const tenWordSource = "We need to finalize the entire production deployment plan before Friday.";
  assert.equal(isTruncatedTranslation(tenWordSource, "周五前完成部署", "zh"), true); // 7 / 11 = 0.636 < 0.9
  assert.equal(isTruncatedTranslation(tenWordSource, "我们需要在周五前敲定整个生产部署计划。", "zh"), false);
  assert.equal(isTruncatedTranslation("Short sentence here.", "简短。", "zh"), false); // < 10 words
  assert.equal(isTruncatedTranslation(tenWordSource, "", "zh"), true);
  assert.equal(isRunawayTranslation("Hello", "你好".repeat(50), "zh"), true);
  assert.equal(evaluateTranslationGuard(tenWordSource, "周五前完成", "zh").truncated, true);

  // Case 1: Truncated with context -> retry without context succeeds -> final
  const calls1 = [];
  const svcPass = new TranslationService({
    transport: async (params) => {
      calls1.push(params);
      return calls1.length === 1
        ? JSON.stringify(["周五前部署。"]) // 5 / 11 < 0.9 -> truncated
        : JSON.stringify(["我们需要在周五之前敲定完整的生产部署计划。"]);
    },
  });
  const res1 = await svcPass.translate({
    rowId: "r_trunc_pass",
    sentences: [tenWordSource],
    source: "en",
    target: "zh",
    context: ["Earlier line."],
    glossary: [],
  });
  assert.equal(calls1.length, 2);
  assert.deepEqual(calls1[0].payload.context, ["Earlier line."]);
  assert.equal(calls1[1].payload.context, undefined);
  assert.equal(calls1[1].retriedWithoutContext, true);
  assert.equal(res1.status, "final");
  assert.equal(res1.guard?.retried, true);
  assert.ok((res1.guard?.ratio ?? 0) >= 0.9);
  assert.equal(svcPass.cacheSize, 1);

  // Case 2: Retry STILL truncated -> incomplete, NOT cached
  let calls2 = 0;
  const svcFail = new TranslationService({
    transport: async () => {
      calls2++;
      return JSON.stringify(["周五前完成"]); // 5 / 11 = 0.454 < 0.9
    },
  });
  const res2 = await svcFail.translate({
    rowId: "r_trunc_fail",
    sentences: [tenWordSource],
    source: "en",
    target: "zh",
    context: ["Earlier line."],
    glossary: [],
  });
  assert.equal(calls2, 2);
  assert.equal(res2.status, "incomplete");
  assert.equal(res2.guard?.retried, true);
  assert.ok((res2.guard?.ratio ?? 1) < 0.9);
  assert.equal(svcFail.cacheSize, 0);

  // Case 3: Runaway output -> retries without context, clears bogus text if still runaway
  let calls3 = 0;
  const svcRunaway = new TranslationService({
    transport: async () => {
      calls3++;
      return JSON.stringify(["重复输出废话。".repeat(30)]);
    },
  });
  const res3 = await svcRunaway.translate({
    rowId: "r_runaway",
    sentences: ["Hello everyone."],
    source: "en",
    target: "zh",
    context: ["Prior."],
    glossary: [],
  });
  assert.equal(calls3, 2);
  assert.equal(res3.status, "incomplete");
  assert.equal(res3.text, "");
  assert.equal(svcRunaway.cacheSize, 0);
});

test("TranslationService skips transport on normalized cache hits and only requests uncached sentences", async () => {
  assert.equal(normalizeCacheSentence("  Hello,   World! "), "hello world!");
  assert.equal(normalizeCacheSentence("Release v1.2.0."), "release v1.2.0");

  const calls = [];
  const service = new TranslationService({
    transport: async (params) => {
      calls.push(params.payload.sentences);
      return JSON.stringify(
        params.payload.sentences.map((s) => (s.includes("first") ? "第一句。" : "第二句。")),
      );
    },
  });

  const firstRes = await service.translate({
    rowId: "r1",
    sentences: ["This is the first line."],
    source: "en",
    target: "zh",
    context: [],
    glossary: [],
  });
  assert.equal(calls.length, 1);
  assert.equal(firstRes.perSentence[0].cached, false);

  // Case/punctuation-only variant hits cache with ZERO transport calls.
  const hitRes = await service.translate({
    rowId: "r2",
    sentences: ["  this is the first line "],
    source: "en",
    target: "zh",
    context: [],
    glossary: [],
  });
  assert.equal(calls.length, 1);
  assert.equal(hitRes.status, "final");
  assert.equal(hitRes.perSentence[0].cached, true);
  assert.equal(hitRes.text, "第一句。");

  // Mixed batch sends ONLY the uncached sentence as an aligned array.
  const mixedRes = await service.translate({
    rowId: "r3",
    sentences: ["This is the first line.", "Here is the second line."],
    source: "en",
    target: "zh",
    context: [],
    glossary: [],
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], ["Here is the second line."]);
  assert.deepEqual(mixedRes.perSentence, [
    { source: "This is the first line.", target: "第一句。", cached: true },
    { source: "Here is the second line.", target: "第二句。", cached: false },
  ]);
  assert.equal(mixedRes.text, "第一句。第二句。");

  // Changing glossary translation for a term in the sentence invalidates cache.
  await service.translate({
    rowId: "r4",
    sentences: ["Check the pipeline."],
    source: "en",
    target: "zh",
    context: [],
    glossary: [{ term: "pipeline", translation: "流水线" }],
  });
  assert.equal(calls.length, 3);
  await service.translate({
    rowId: "r5",
    sentences: ["Check the pipeline."],
    source: "en",
    target: "zh",
    context: [],
    glossary: [{ term: "pipeline", translation: "管道" }],
  });
  assert.equal(calls.length, 4);
});

test("Translation cache follows the last two context lines while preserving each source spelling", async () => {
  const calls = [];
  const service = new TranslationService({
    transport: async ({ payload }) => {
      calls.push(payload);
      return { translations: payload.sentences.map(() =>
        payload.context?.includes("We need a loan.") ? "银行" : payload.context ? "河岸" : "岸") };
    },
  });
  const translate = (context, sentences = ["Bank."]) => service.translate({ sentences, context });
  const loan = await translate(["We need a loan."], ["Bank.", "bank", "BANK"]);
  assert.deepEqual(loan.perSentence.map(x => x.source), ["Bank.", "bank", "BANK"]);
  assert.deepEqual(calls[0].sentences, ["Bank."]);
  assert.equal((await translate(["Walk along the river."])).text, "河岸");
  assert.equal((await translate(["We need a loan."])).text, "银行");
  assert.equal((await translate(["ignored", "Look here.", "Walk along the river."])).text, "河岸");
  assert.equal((await translate(["new", " Look here. ", "Walk along the river."])).perSentence[0].cached, true);
  assert.equal((await translate()).text, "岸");
  assert.equal((await translate([" ", ""])).perSentence[0].cached, true);
  assert.equal(calls.length, 4);
});

test("Identical pending captions share work without sharing cancellation or crossing contexts", async () => {
  const calls = [];
  const service = new TranslationService({
    transport: ({ payload, signal }) => {
      const { promise, resolve } = Promise.withResolvers();
      calls.push({ payload, signal, resolve });
      return promise;
    },
  });
  const a = new AbortController(), b = new AbortController();
  const translate = (text, context, signal) => service.translate({ sentences: [text], context: [context], signal });
  const first = translate("Bank.", "A loan.", a.signal);
  const second = translate("bank", "A loan.", b.signal);
  const other = translate("Bank.", "A river.");
  assert.equal(calls.length, 2);
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(calls[0].signal.aborted, false, "another row still needs this translation");
  calls[1].resolve(["河岸"]);
  assert.equal((await other).text, "河岸");
  calls[0].resolve(["银行"]);
  const result = await second;
  assert.equal(result.sourceText, "bank");
  assert.equal(result.text, "银行");
  assert.equal((await translate("Bank.", "A river.")).text, "河岸");
  assert.equal(calls.length, 2);
});

test("Canceling the last translation subscriber stops the transport and a late reply cannot poison a retry", async () => {
  const calls = [];
  const service = new TranslationService({
    transport: ({ signal }) => {
      const { promise, resolve } = Promise.withResolvers();
      calls.push({ signal, resolve });
      return promise;
    },
  });
  const controller = new AbortController();
  const request = { sentences: ["The bank is closed."] };
  const canceled = service.translate(request, { signal: controller.signal });
  controller.abort();
  assert.ok(calls[0].signal.aborted);
  const retry = service.translate(request);
  assert.equal(calls.length, 2);
  calls[1].resolve(["银行关门了。"]);
  assert.equal((await retry).status, "final");
  calls[0].resolve(["旧译文"]);
  await assert.rejects(canceled, { name: "AbortError" });
  await flushMicrotasks();
  assert.equal((await service.translate(request)).text, "银行关门了。");
});

test("A failed translation is released and a synchronous retry keeps the original source variants", async () => {
  let sends = 0;
  const service = new TranslationService({
    fallbackModel: "",
    transport: () => ++sends === 1 ? Promise.reject(new Error("unavailable")) : ["我们出发。"],
  });
  const request = { sentences: ["Let's go.", "let's go"] };
  const failed = await service.translate(request);
  assert.equal(failed.status, "error");
  assert.deepEqual(failed.perSentence.map(x => x.source), request.sentences);
  assert.equal(service.cacheSize, 0);
  const retry = await service.translate(request);
  assert.equal(retry.status, "final");
  assert.deepEqual(retry.perSentence.map(x => x.source), request.sentences);
  assert.equal(sends, 2);
});

test("End-to-end TranscriptAssembler + TranslationService pipeline handles early close, merge, and refine cleanly", async () => {
  const transportCalls = [];
  const translationService = new TranslationService({
    transport: async (params) => {
      transportCalls.push(params);
      const src = params.payload.sentences[0];
      if (src.includes("dr. lin") || src.includes("Dr. Lin")) {
        return JSON.stringify(["林博士批准了发布。"]);
      }
      if (src.includes("50")) {
        return JSON.stringify(["我们在 50 个节点上完成了测试。"]);
      }
      return JSON.stringify(["我们在 15 个节点上完成了测试。"]);
    },
  });

  const assembler = new TranscriptAssembler({
    bus: null,
    translationService,
    sourceLang: "en",
    targetLang: "zh",
  });

  // Stream sentence 1 closed early + tail of sentence 2
  assembler.push(
    {
      type: "partial",
      segmentId: "m7:system:1",
      text: "Dr. Lin approved the release. We ran tests",
      span: { start: 0, end: 2500 },
      rev: 1,
      stableChars: 35,
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  await flushMicrotasks();

  let rows = assembler.getRows();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, "closed");
  assert.equal(rows[0].translation?.text, "林博士批准了发布。");
  assert.equal(rows[1].status, "partial");
  assert.equal(rows[1].translation, undefined);
  assert.equal(transportCalls.length, 1);

  // Stream segment 1 finishes without closing sentence 2; segment 2 arrives within 900 ms and closes it.
  assembler.push(
    {
      type: "final",
      segmentId: "m7:system:1",
      text: "Dr. Lin approved the release. We ran tests",
      span: { start: 0, end: 2600 },
      rev: 2,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  assembler.push(
    {
      type: "final",
      segmentId: "m7:system:2",
      text: "on 15 nodes.",
      span: { start: 3500, end: 4300 },
      rev: 1,
      source: "stream",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  await flushMicrotasks();

  rows = assembler.getRows();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1].segmentIds, ["m7:system:1", "m7:system:2"]);
  assert.equal(rows[1].status, "closed");
  assert.equal(rows[1].translation?.text, "我们在 15 个节点上完成了测试。");
  assert.equal(transportCalls.length, 2);

  // Refine seg 1 (case/filler change only -> reuse) and seg 2 (15 -> 50 -> re-translate in place).
  assembler.push(
    {
      type: "final",
      segmentId: "m7:system:1",
      text: "Um, Dr. Lin approved the release. We ran tests",
      span: { start: 0, end: 2600 },
      rev: 3,
      source: "refine",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  assembler.push(
    {
      type: "final",
      segmentId: "m7:system:2",
      text: "on 50 nodes.",
      span: { start: 3500, end: 4300 },
      rev: 2,
      source: "refine",
    },
    { id: "S1", confirmed: true, source: "embedding" },
  );
  await flushMicrotasks();

  rows = assembler.getRows();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, "final");
  assert.equal(rows[1].status, "final");
  assert.equal(isDownstreamReady(rows[0]), true);
  assert.equal(isDownstreamReady(rows[1]), true);
  assert.equal(rows[0].translation?.text, "林博士批准了发布。");
  assert.equal(rows[1].translation?.text, "我们在 50 个节点上完成了测试。");
  assert.equal(transportCalls.length, 3);
});

test("TranslationService does not retry fallbackModel on permanent config or quota exhaustion errors", async () => {
  for (const extra of [{ kind: "config" }, { code: "INVITE_QUOTA_EXHAUSTED", status: 429 }]) {
    const models = [];
    const service = new TranslationService({
      primaryModel: "primary-model",
      fallbackModel: "fallback-model",
      transport: async ({ model }) => {
        models.push(model);
        throw Object.assign(new Error("This invitation's trial quota has been used up."), extra);
      },
    });
    const result = await service.translate({ sentences: ["Quota is exhausted."] });
    assert.equal(result.status, "error");
    assert.deepEqual(models, ["primary-model"]);
  }
});
