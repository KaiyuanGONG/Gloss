import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { ChunkedEngine } from "../src/lib/speech/chunked-engine.mjs";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";

test("empty speech responses warn once per sustained run without fake captions, stopping, or retries", async () => {
  let at = 0, calls = 0, warnings = 0, answer = "";
  const pipeline = createV2SpeechPipeline({
    meetingId: "empty", channel: "mic", startedAt: 0, now: () => at, translateEnabled: false,
    config: { meetingLang: "en", sttPlan: "chunked" }, env: { hasOpenAI: true },
    onUnclearSpeech: () => warnings++,
    createEngine: (id, { governor }) => new ChunkedEngine({
      id, governor, allowPreviews: false, transcribe: async () => { calls++; return { text: answer }; },
    }),
  });
  await pipeline.start();
  async function turn(ms) {
    pipeline.pushGateEvent({ channel: "mic", at, type: "speech-start", prob: 1 });
    const end = at + ms;
    for (; at < end; at += 20) {
      pipeline.pushFrame({ channel: "mic", at, sampleRate: 16000, samples: new Int16Array(320).fill(6600) });
    }
    pipeline.pushGateEvent({ channel: "mic", at, type: "speech-end", reason: "pause" });
    at += 600;
    await tick();
  }
  for (let n = 0; n < 4; n++) await turn(400);
  assert.equal(warnings, 0);
  for (let n = 0; n < 10; n++) await turn(3900);
  assert.equal(warnings, 1);
  assert.equal(calls, 14);
  assert.deepEqual(pipeline.assembler.getRows(), []);
  answer = "The talk has resumed.";
  await turn(1800);
  assert.deepEqual(pipeline.assembler.getRows().map(r => r.text), [answer]);
  answer = "";
  for (let i = 0; i < 3; i++) await turn(2000);
  assert.equal(warnings, 2);
  await pipeline.stop();
  assert.equal(calls, 18);
});
