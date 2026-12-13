import assert from "node:assert/strict";
import test from "node:test";
import { ChunkedEngine, concatInt16 } from "../src/lib/speech/chunked-engine.mjs";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";

const rate = 16_000, channel = "mic";
const marker = n => -(1 + n % 30000);

async function fixture(t, extractVoiceprint) {
  const live = [], batch = [];
  let clock = 0, current, onLive;
  const pipeline = createV2SpeechPipeline({
    meetingId: "coverage", startedAt: 0, channel, now: () => clock,
    config: { meetingLang: "en", sttPlan: "mai-hybrid", diarize: true },
    extractVoiceprint,
    env: { hasOpenAI: true }, translateEnabled: false,
    createEngine: (id, { role, governor }) => role === "streaming" ? {
      id, async start(config, receive) { onLive = receive; },
      gate(event) {
        if (event.type === "speech-start") current = { from: event.at, parts: [] };
        if (event.type === "speech-end") {
          if (current?.parts.length) {
            live.push({ from: current.from, to: event.at, pcm: concatInt16(current.parts) });
            onLive({ type: "usage", requests: 1, audioMsSent: live.at(-1).pcm.length / 16 });
          }
          current = null;
        }
      },
      push({ samples }) { current.parts.push(samples.slice()); },
      async stop() { if (current) this.gate({ type: "speech-end", at: clock }); },
    } : new ChunkedEngine({
      id, governor, hasStreamingPeer: true, maxRetries: 0,
      transcribe: async ({ wav, span }) => {
        batch.push({ from: span.start, to: span.end, pcm: new Int16Array(wav, 44) });
        return { text: "The current segment has been processed." };
      },
    }),
  });
  await pipeline.start();
  t.after(() => pipeline.stop());
  return {
    until(ms) {
      for (; clock < ms; clock += 20) {
        const samples = Int16Array.from({ length: 320 }, (_, i) => marker(clock * 16 + i));
        pipeline.pushFrame({ channel, at: clock, samples, sampleRate: rate });
      }
    },
    begin: at => pipeline.pushGateEvent({ channel, type: "speech-start", prob: 1, at }),
    end: (at, reason = "pause") => pipeline.pushGateEvent({ channel, type: "speech-end", at, reason }),
    async check(windows) {
      await pipeline.stop();
      const bounds = list => list.map(x => [x.from, x.to]);
      assert.deepEqual(bounds(batch), bounds(live), "both engines saw the same sample windows");
      const merged = [];
      for (const [i, clip] of live.entries()) {
        assert.ok(clip.pcm.length <= rate * 22);
        assert.equal(clip.pcm.length, (clip.to - clip.from) * 16);
        assert.equal(clip.pcm.findIndex((value, j) => value !== marker(clip.from * 16 + j)), -1);
        assert.equal(batch[i].pcm.length, clip.pcm.length);
        assert.equal(batch[i].pcm.findIndex((value, j) => value !== clip.pcm[j]), -1);
        if (merged.at(-1)?.[1] === clip.from) merged.at(-1)[1] = clip.to;
        else merged.push([clip.from, clip.to]);
      }
      assert.deepEqual(merged, windows, "no gaps or repeated samples");
    },
  };
}

test("hybrid backlogged gates slice the exact same PCM for live and refinement, even within frames", async t => {
  const mic = await fixture(t);
  mic.until(2400);
  const windows = [[8, 504], [800, 1309], [1600, 2100]];
  for (const [a, b] of windows) { mic.begin(a); mic.end(b); }
  await mic.check(windows);
});

test("a delayed hard cut cannot move already streamed audio into the next refinement", async t => {
  const mic = await fixture(t);
  mic.begin(0);
  mic.until(20000);
  mic.end(16620, "hard-max");
  mic.begin(16620);
  mic.until(26000);
  mic.end(26000);
  await mic.check([[0, 26000]]);
});

test("later pause gates wholly inside a sent interval do not re-upload or misalign the next utterance", async t => {
  const mic = await fixture(t);
  mic.begin(0);
  mic.until(2000);
  mic.end(800);
  mic.begin(1200);
  mic.end(1620);
  mic.begin(1820);
  mic.until(2580);
  mic.end(2580);
  await mic.check([[0, 2580]]);
});

test("a late end beyond the gateway cap still sends every sample exactly once to each engine", async t => {
  const mic = await fixture(t);
  mic.until(2200);
  mic.begin(0);
  mic.until(22200);
  mic.end(20000, "hard-max");
  mic.begin(20000);
  mic.until(24000);
  mic.end(24000);
  await mic.check([[0, 24000]]);
});

test("stopping directly after a delayed start flushes the buffered speech to both engines", async t => {
  const mic = await fixture(t);
  mic.until(2000);
  mic.begin(500);
  await mic.check([[500, 2000]]);
});

test("delayed VAD does not train a voice on the next speaker or lose the next onset", async t => {
  for (const delay of [0, 340, 700]) {
    const observed = [];
    const mic = await fixture(t, data => { observed.push(data); return null; });
    mic.begin(0);
    mic.until(3000 + delay);
    mic.end(3000);
    mic.begin(3000);
    mic.until(6500);
    mic.end(6500);
    await mic.check([[0, 6500]]);
    assert.deepEqual(observed.map(x => x.durationSec), [3, 3.5]);
    for (const [i, item] of observed.entries()) {
      assert.equal(item.samples.length, item.durationSec * rate);
      assert.equal(item.samples.findIndex((v, j) => v !== marker(i * 48000 + j)), -1);
    }
  }
});

test("a delayed trailing half second cannot promote a short sound to a new voice", async t => {
  const heard = [];
  const mic = await fixture(t, data => { heard.push(data.durationSec); return null; });
  mic.begin(0);
  mic.until(1200);
  mic.end(640);
  mic.begin(980);
  mic.until(3400);
  mic.end(3200);
  await mic.check([[0, 3400]]);
  assert.deepEqual(heard, [2.22]);
});

test("speaker samples are bounded by elapsed audio, not the number of capture frames", async t => {
  const heard = [];
  const mic = await fixture(t, data => { heard.push([data.samples[0], data.samples.length]); return null; });
  mic.begin(0);
  mic.until(23000);
  mic.end(23000);
  await mic.check([[0, 23000]]);
  assert.deepEqual(heard, [[marker(0), 21 * rate], [marker(21 * rate), 2 * rate]]);
});
