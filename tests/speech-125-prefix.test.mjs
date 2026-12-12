import assert from "node:assert/strict";
import test from "node:test";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";

const pairs = [
  ["Imagine what you would.", "Imagine what you would do if you had no access to the original source.", true],
  ["The main point of the.", "The main point of the lesson is to discuss why the data changed so much overnight.", true],
  ["The main point of it.", "The main point of it is still to compare this result with the one from the last lecture.", false],
  ["Our team agreed.", "Our team agreed. We will not release this change until the new tests finish.", false],
  ["I do not think the.", "I do not think the rest of the group can get there in time for dinner.", false],
  ["The first 10 of the.", "The first 10 of the people in this row will leave before the next class starts.", false],
  ["Imagine what you would?", "Imagine what you would do if you had no access to the original source.", false],
  ["The main point of the.", "The main point of the story is simple.", false],
  ["The main point of the.", "The main point in the lecture is that this model will always give us an incorrect answer.", false],
];

for (const batchFirst of [true, false]) {
  test("only a matching, unfinished opening can restore a much longer turn, refinement first " + batchFirst, async () => {
    const receive = {};
    let id;
    const pipeline = createV2SpeechPipeline({
      meetingId: "prefix", channel: "mic", startedAt: 0,
      config: { meetingLang: "en", sttPlan: "mai-hybrid" }, env: { hasOpenAI: true },
      translateEnabled: false,
      createEngine: (engineId, { role }) => ({
        id: engineId, async start(config, emit) { id = config.captureId; receive[role] = emit; },
        gate() {}, push() {}, async stop() {},
      }),
    });
    try {
      await pipeline.start();
      for (const [i, [batch, live, repair]] of pairs.entries()) {
        const common = { type: "final", segmentId: id + ":mic:" + (i + 1), rev: 1,
          span: { start: 13000 * i, end: 13000 * i + 9600 } };
        const refine = () => receive.chunked({ ...common, text: batch, source: "refine" });
        if (batchFirst) refine();
        receive.streaming({ ...common, text: live, source: "stream" });
        if (!batchFirst) refine();
        const raw = pipeline.getRawSegments().find(seg => seg.id === common.segmentId);
        assert.equal(raw.text, repair ? live : batch, batch);
        assert.equal(raw.source, repair ? "stream" : "refine");
      }
    } finally { await pipeline.stop(); }
  });
}
