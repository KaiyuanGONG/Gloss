import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePipeline } from "../scripts/bench/eval-pipeline.mjs";

const source = "This is the actual complete transcript that should survive a failed refinement.";
const span = { start: 0, end: 5000 };

async function evaluate(events) {
  function emitter(id, packets) {
    let output;
    return {
      id, caps: { kind: id }, async start(_, emit) { output = emit; },
      push() {}, async stop() {},
      gate(event) {
        if (event.type === "speech-end") for (const packet of packets) {
          output({ type: "final", span, segmentId: "test:system:1", rev: 1, ...packet });
        }
      },
    };
  }
  return evaluatePipeline({
    samples: new Float32Array(16_000 * 5), ref: { turns: [{ startSec: 0, endSec: 5, text: source }] },
    mode: "dual", profile: "1B", dryRun: true, live: false,
    gateEvents: [
      { type: "speech-start", at: 0, channel: "system", prob: 1 },
      { type: "speech-end", at: 5000, channel: "system", reason: "pause" },
    ],
    translationTransport: async () => ["这是实际的完整转录内容，校正失败时也应保留。"],
    engine: emitter("streaming", events), refineEngine: emitter("chunked", []),
  });
}

for (const batchFirst of [true, false]) {
  test("the offline evaluator retains live speech when the refine response is empty, batch first " + batchFirst, async () => {
    const packets = [{ source: "stream", text: source }, { source: "refine", text: " " }];
    const run = await evaluate(batchFirst ? packets.reverse() : packets);
    assert.deepEqual(run.captionRows.map(row => [row.status, row.text]), [["final", source]]);
    assert.equal(run.report.metrics.wer, 0);
  });
}

test("the offline evaluator does not turn a rejected live draft into a final", async () => {
  const run = await evaluate([
    { type: "partial", text: "Unconfirmed", stableChars: 0 },
    { source: "stream", text: "", rev: 2 },
    { source: "refine", text: " " },
  ]);
  assert.equal(run.meeting.utterances.length, 0);
});

test("the offline evaluator drains the last deferred short caption before scoring", async () => {
  const run = await evaluate([{ source: "refine", text: "Then." }]);
  assert.equal(run.meeting.utterances[0]?.translationStatus, "final");
  assert.equal(run.report.metrics.translationTruncationRate, 0);
});
