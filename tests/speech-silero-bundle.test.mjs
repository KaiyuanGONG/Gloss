import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { SILERO_VAD_V5, createVadGate, loadSileroModelBytes, rmsOfFloat } from "../src/lib/speech/silero-vad.mjs";

const bundled = new URL("../public/vad/silero-v5.1.2.onnx", import.meta.url);

test("the built-in speech detector is verified, same-origin and reusable offline", async () => {
  const cached = new Map();
  const cache = { get: async k => cached.get(k), set: async (k, bytes) => cached.set(k, bytes) };
  let downloads = 0;
  const fetcher = async url => {
    downloads++;
    assert.equal(url, "https://gloss.local/vad/silero-v5.1.2.onnx");
    return new Response(await readFile(bundled));
  };
  await assert.rejects(loadSileroModelBytes({ cache, fetcher, privacy: true }), /privacy mode/);
  assert.equal(downloads, 0);
  const bytes = await loadSileroModelBytes({ cache, fetcher });
  assert.equal(bytes.length, SILERO_VAD_V5.size);
  assert.deepEqual(await loadSileroModelBytes({ cache, fetcher, privacy: true }), bytes);
  assert.equal(downloads, 1);
});

test("the real WASM detector retains a quiet sentence after a much louder opening word", {
  skip: process.env.GLOSS_TEST_FLITE !== "1" && "requires FFmpeg with libflite",
}, async t => {
  const gate = createVadGate({ channel: "mic", bus: null, privacy: true, modelBytes: await readFile(bundled) });
  t.after(() => gate.dispose());
  assert.equal((await gate.init()).vad, "silero");
  function phrase(text, rms) {
    const data = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
      "flite=text=" + text + ":voice=slt", "-ar", "16000", "-f", "f32le", "-"]);
    const samples = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
    const gain = rms / rmsOfFloat(samples);
    return samples.map(x => x * gain);
  }
  const opening = phrase("This.", 0.04);
  const quiet = phrase("Each row contains the temperature and the number of people in the building.", 0.002);
  const pcm = new Float32Array(48000 + quiet.length);
  pcm.set(opening, 4800);
  pcm.set(quiet, 32000);
  const events = [];
  for (let i = 0; i < pcm.length; i += 320) {
    events.push(...await gate.pushFrame({ at: i / 16, samples: pcm.subarray(i, i + 320) }));
  }
  events.push(...await gate.flush(pcm.length / 16));
  assert.equal(gate.status().vad, "silero");
  const starts = events.filter(e => e.type === "speech-start");
  const ends = events.filter(e => e.type === "speech-end");
  assert.ok(starts.some(e => e.at < 1000));
  const heard = ends.reduce((ms, end, i) => ms + Math.max(0, end.at - Math.max(2000, starts[i].at)), 0);
  assert.ok(heard > quiet.length / 16 * 0.8, JSON.stringify(events));
});
