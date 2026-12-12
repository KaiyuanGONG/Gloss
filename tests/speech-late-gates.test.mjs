import assert from "node:assert/strict";
import test from "node:test";
import { ChunkedEngine } from "../src/lib/speech/chunked-engine.mjs";
import { createSpeechGate } from "../src/lib/speech/gate-policy.mjs";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";

const channel = "mic";
const frameMs = 20;
const sampleRate = 16_000;
const frameSamples = sampleRate * frameMs / 1000;
// Negative PCM16 values survive the float-to-WAV round trip exactly.
const marker = at => -(1 + at / frameMs);

async function recording() {
  let now = 0;
  const uploads = [];
  const pipeline = createV2SpeechPipeline({
    meetingId: "late-gates", channel, startedAt: 0, now: () => now,
    config: { meetingLang: "en", sttPlan: "chunked" },
    env: { hasOpenAI: true }, translateEnabled: false,
    createEngine: (id, { governor }) => new ChunkedEngine({
      id, governor, allowPreviews: false, maxRetries: 0,
      transcribe: async ({ wav, span }) => {
        uploads.push({ wav, span });
        return { text: "The meeting has started." };
      },
    }),
  });
  await pipeline.start();
  return {
    captureUntil(end) {
      for (; now < end; now += frameMs) {
        const samples = new Int16Array(frameSamples).fill(marker(now));
        pipeline.pushFrame({ channel, at: now, sampleRate, samples });
      }
    },
    start(at) { pipeline.pushGateEvent({ channel, type: "speech-start", at, prob: 0.9 }); },
    end(at, reason = "pause") { pipeline.pushGateEvent({ channel, type: "speech-end", at, reason }); },
    apply(events) { for (const event of events) pipeline.pushGateEvent(event); },
    async check(windows) {
      await pipeline.stop("user");
      assert.equal(uploads.length, windows.length, "each speech interval gets one WAV");
      windows.forEach(([start, end], index) => {
        const { wav, span } = uploads[index];
        const header = new DataView(wav);
        assert.equal(header.getUint32(24, true), sampleRate);
        assert.equal(header.getUint32(40, true), wav.byteLength - 44);
        const pcm = new Int16Array(wav, 44);
        assert.ok(pcm.length <= 22 * sampleRate, "the invitation gateway rejects WAVs longer than 22 s");
        assert.equal(pcm.length, (end - start) * sampleRate / 1000);
        assert.deepEqual(span, { start, end });
        const mismatch = pcm.findIndex((value, i) => value !== marker(Math.floor((start * sampleRate / 1000 + i) / frameSamples) * frameMs));
        assert.equal(mismatch, -1, "wrong PCM in speech interval " + index);
      });
    },
  };
}

test("three gate pairs delivered after 2.4 s each upload only their own audio", async () => {
  const mic = await recording();
  mic.captureUntil(2400);
  const windows = [[0, 500], [800, 1300], [1600, 2100]];
  for (const [start, end] of windows) {
    mic.start(start);
    mic.end(end);
  }
  await mic.check(windows);
});

test("a 2.2 s late hard cut leaves all later PCM for the next turn and stays below the gateway cap", async () => {
  const mic = await recording();
  mic.captureUntil(2200);
  mic.start(0);
  mic.captureUntil(22_200);
  mic.end(20_000, "hard-max");
  mic.start(20_000);
  mic.captureUntil(24_000);
  mic.end(24_000);
  await mic.check([[0, 20_000], [20_000, 24_000]]);
});

test("on-time gates retain consecutive speech and omit intervening silence", async () => {
  const mic = await recording();
  mic.captureUntil(200);
  mic.start(200);
  mic.captureUntil(1000);
  mic.end(1000);
  mic.captureUntil(1600);
  mic.start(1600);
  mic.captureUntil(2400);
  mic.end(2400);
  await mic.check([[200, 1000], [1600, 2400]]);
});

test("the gate's four-second lookback can select a cut more than three seconds in the past", async () => {
  const mic = await recording();
  const gate = createSpeechGate();
  for (let at = 0; at < 21_000; at += frameMs) {
    mic.captureUntil(at + frameMs);
    // Keep speaking at the dip. The gate chooses its end at the 20 s hard limit.
    mic.apply(gate.push(channel, at, at === 16_600 ? 0.6 : 0.9, frameMs));
  }
  mic.apply(gate.flush(21_000, channel));
  await mic.check([[0, 16_620], [16_620, 21_000]]);
});

test("32 ms decisions may split 20 ms frames without losing or repeating samples", async () => {
  const mic = await recording();
  mic.captureUntil(2500);
  mic.start(8);
  mic.end(1012);
  mic.start(1012);
  mic.end(2424);
  await mic.check([[8, 1012], [1012, 2424]]);
});
