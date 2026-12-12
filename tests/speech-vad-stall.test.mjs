import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { createSpeechGate } from "../src/lib/speech/gate-policy.mjs";
import { createEnergyVad, createVadGate, rmsOfFloat, SILERO_STATE_SIZE } from "../src/lib/speech/silero-vad.mjs";

function fixture(run, release = async () => {}) {
  const events = [];
  const ort = {
    Tensor: class { dispose() {} },
    InferenceSession: { async create() { return { run, release }; } },
  };
  const gate = createVadGate({
    channel: "mic", bus: null, privacy: true, modelBytes: new Uint8Array([1]), ort,
    onEvent: event => events.push(event),
  });
  return { gate, events };
}

const output = prob => ({ output: { data: [prob] }, stateN: { data: new Float32Array(SILERO_STATE_SIZE) } });
const windowAt = (i, loud) => ({ at: i * 32, samples: new Int16Array(512).fill(loud ? 9000 : 0) });

test("a delayed positive decision includes the measured weak onset, without reopening steady background", async () => {
  for (const [firstPositive, expected] of [[37, 448], [70, 2040]]) {
    let i = 0;
    const { gate, events } = fixture(async () => output(i++ >= firstPositive ? 0.95 : 0));
    await gate.init();
    for (let k = 0; k <= firstPositive + 2; k++) {
      await gate.pushFrame({ at: k * 32, samples: new Int16Array(512).fill(k < 16 ? 0 : 65) });
    }
    await gate.flush();
    assert.deepEqual(events.filter(e => e.type === "speech-start").map(e => e.at), [expected]);
    await gate.dispose();
  }
});

test("a hung Silero window falls back in place, drains queued PCM and ignores a late result", { timeout: 3000 }, async () => {
  const late = Promise.withResolvers();
  let runs = 0, releases = 0;
  const { gate, events } = fixture(async () => {
    if (++runs === 41) return late.promise;
    return output(runs <= 18 ? 0.9 : 0);
  }, async () => { releases++; });
  await gate.init();
  // The stalled window contains the only loud PCM in the second phrase.
  // Then another loud phrase is queued before the inference finishes.
  const frames = Array.from({ length: 100 }, (_, i) =>
    gate.pushFrame(windowAt(i, i < 18 || i === 40 || i >= 70)));
  const flushed = gate.flush(3200);
  await Promise.all([...frames, flushed]);
  assert.equal(gate.status().vad, "energy");
  assert.match(gate.status().fallbackReason, /timed out/i);
  assert.equal(runs, 41);
  assert.deepEqual(events.filter(e => e.type.startsWith("speech-")).map(e => [e.type, e.at]), [
    ["speech-start", 0], ["speech-end", 776],
    ["speech-start", 1080], ["speech-end", 1512],
    ["speech-start", 2040], ["speech-end", 3200],
  ]);
  assert.ok(events.some(e => e.type === "gate-health" && e.vad === "energy" && e.level > 0));
  await gate.dispose();
  const count = events.length;
  late.resolve(output(0.9));
  await tick();
  assert.equal(releases, 1);
  assert.equal(events.length, count);
});

test("a hung ONNX release cannot block fallback or gate disposal", { timeout: 3000 }, async () => {
  for (const fail of [true, false]) {
    let releases = 0;
    const { gate, events } = fixture(async () => {
      if (fail) throw new Error("model failed");
      return output(0.9);
    }, () => { releases++; return new Promise(() => {}); });
    await gate.init();
    await gate.pushFrame(windowAt(0, true));
    await gate.flush(32);
    assert.deepEqual(events.filter(e => e.type.startsWith("speech-")).map(e => e.type), ["speech-start", "speech-end"]);
    assert.equal(gate.status().vad, fail ? "energy" : "silero");
    await gate.dispose();
    assert.equal(releases, 1);
  }
});

test("disposing a gate waiting for inference retires queued frames without publishing late events", { timeout: 3000 }, async () => {
  const late = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { gate, events } = fixture(() => { started.resolve(); return late.promise; });
  await gate.init();
  const first = gate.pushFrame(windowAt(0, true));
  const second = gate.pushFrame(windowAt(1, true));
  await started.promise;
  const count = events.length;
  await gate.dispose();
  assert.deepEqual(await Promise.all([first, second]), [[], []]);
  late.reject(new Error("late inference failure"));
  await tick();
  assert.equal(events.length, count);
});

// Deterministic, synthetic backgrounds. No recordings or downloaded models.
function background(kind, length) {
  let seed = 1234567, low = 0;
  const pcm = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const white = seed / 2 ** 31 - 1;
    low = 0.1 * white + 0.9 * low;
    const phase = i * 2 * Math.PI / 16_000;
    if (kind === "white") pcm[i] = white;
    if (kind === "hum") pcm[i] = Math.sin(85 * phase);
    if (kind === "fan") pcm[i] = (0.75 * Math.sin(92 * phase) + 0.24 * Math.sin(184 * phase) +
      0.05 * Math.sin(368 * phase) + 2.5 * low + 0.35 * white) * (1 + 0.12 * Math.sin(2 * phase));
    if (kind === "air") pcm[i] = 0.6 * Math.sin(60 * phase) + 2.6 * low + 0.15 * white + 0.16 * Math.sin(125 * phase);
    if (kind === "rpm") pcm[i] = (0.4 * Math.sin(110 * phase) + 4 * low) * (1 + 0.36 * Math.sin(0.25 * phase));
  }
  const scale = 0.0065 / (rmsOfFloat(pcm) || 1);
  for (let i = 0; i < length; i++) pcm[i] *= scale;
  return pcm;
}

function speechSpans(samples) {
  const energy = createEnergyVad(), gate = createSpeechGate();
  const spans = [];
  let start;
  for (let i = 0; i + 512 <= samples.length; i += 512) {
    const { prob } = energy.score(samples.subarray(i, i + 512));
    for (const event of gate.push("mic", i / 16, prob, 32)) {
      if (event.type === "speech-start") start = event.at;
      else { spans.push([start, event.at]); start = undefined; }
    }
  }
  if (start !== undefined) spans.push([start, samples.length / 16]);
  return spans;
}

test("a quieter, modulated voice can reopen the energy gate after a loud first phrase", () => {
  const samples = background("air", 16_000 * 12);
  for (let i = 0; i < samples.length; i++) {
    const t = i / 16_000;
    if (t > 0.8 && (t < 2 || t % 3 > 1.65)) continue;
    const phase = 2 * Math.PI * (142 * t + 0.8 * Math.sin(11 * t));
    const envelope = t < 0.8 ? 0.09 : 0.015 * (0.55 + 0.45 * Math.sin(27 * t));
    samples[i] += envelope * (Math.sin(phase) + 0.6 * Math.sin(2 * phase) + 0.35 * Math.sin(3 * phase));
  }
  const spans = speechSpans(samples);
  assert.ok(spans.some(([start]) => start < 800));
  for (const onset of [3000, 6000, 9000]) {
    assert.ok(spans.some(([a, b]) => a < onset + 1000 && b > onset), JSON.stringify(spans));
  }
});

test("faint voiced syllables reopen after a loud first word and close between phrases", () => {
  const samples = new Float32Array(16_000 * 12);
  for (let i = 0; i < samples.length; i++) {
    const t = i / 16_000;
    if (t > 0.8 && (t < 2 || t % 3 > 1.8)) continue;
    const phase = 2 * Math.PI * (142 * t + 0.8 * Math.sin(11 * t));
    const envelope = t < 0.8 ? 0.08 : 0.0027 * (0.55 + 0.45 * Math.sin(27 * t));
    for (let n = 1; n <= 8; n++) samples[i] += envelope * Math.sin(n * phase) / Math.sqrt(n);
  }
  const rms = rmsOfFloat(samples.subarray(48_000, 76_800));
  assert.ok(rms > 0.0019 && rms < 0.0021);
  const spans = speechSpans(samples);
  assert.equal(spans.length, 4, JSON.stringify(spans));
  for (const onset of [3000, 6000, 9000]) {
    assert.ok(spans.some(([a, b]) => a < onset + 200 && b > onset + 1600), JSON.stringify(spans));
  }
});

test("low constant, sudden and pulsing room noise, clicks and short decays do not open the gate", () => {
  for (const kind of ["silence", "hum", "fan", "air", "white", "rpm"]) {
    const base = background(kind, 6 * 16_000);
    for (const rms of [0.0005, 0.001, 0.002, 0.003]) {
      const noise = base.map(v => v * rms / 0.0065);
      const check = (samples, name) => assert.deepEqual(speechSpans(samples), [], kind + " " + rms + " " + name);
      check(noise, "constant");
      check(noise.map((v, i) => i < 32_000 ? 0 : v), "sudden");
      check(noise.map((v, i) => i % 8192 === 0 ? 0.08 : v), "click");
      check(noise.map((v, i) => {
        const t = (i % 8000) / 16_000;
        return t < 0.1 ? v + 0.008 * Math.exp(-42 * t) * Math.sin(2 * Math.PI * 880 * t) : v;
      }), "decay");
      if (rms <= 0.002) {
        check(noise.map((v, i) => v * (1 + 0.55 * Math.sin(8 * Math.PI * i / 16_000))), "pulsing");
      }
    }
  }
});

test("46 seconds of modeled room noise stay quiet, with no increase over baseline for abrupt starts or clicks", () => {
  for (const kind of ["silence", "hum", "fan", "air", "white", "rpm"]) {
    const pcm = background(kind, 46 * 16_000);
    for (const gain of [0.5, 1, 2]) {
      assert.deepEqual(speechSpans(pcm.map(x => x * gain)), [], kind);
    }
    const switchedOn = speechSpans(pcm.map((x, i) => i < 12_800 ? 0 : x));
    assert.ok(switchedOn.length <= 1 && switchedOn.every(([, end]) => end < 6000), kind);
    for (let i = 0; i < pcm.length; i++) {
      if (i < 12_800) pcm[i] *= 8;
      else if (i % 32_768 < 512) pcm[i] *= 2;
    }
    const clicks = speechSpans(pcm).filter(([a]) => a > 0);
    // The original detector already fired on four loud clicks coinciding
    // with an RPM peak. No new or prolonged activations are allowed.
    assert.ok(clicks.length <= (kind === "rpm" ? 4 : 0), kind);
    assert.ok(clicks.every(([a, b]) => b - a <= 432), kind);
  }
});

// Optional local benchmark: GLOSS_TEST_FLITE=1 node --test tests/speech-vad-stall.test.mjs
test("offline English speech over synthetic backgrounds retains voiced windows", {
  skip: process.env.GLOSS_TEST_FLITE !== "1" && "requires FFmpeg with libflite",
}, t => {
  const text = "We received your request. The report is ready and we can send it to the whole team tomorrow morning. Please check the latest numbers before you leave for the day.";
  const results = new Map();
  for (const voice of ["slt", "awb", "kal", "rms", "kal16"]) {
    const bytes = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
      "flite=text=" + text + ":voice=" + voice, "-ar", "16000", "-f", "f32le", "-"]);
    const speech = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const rms = rmsOfFloat(speech);
    const voiced = [];
    for (let i = 0; i + 512 <= speech.length; i += 512) {
      if (rmsOfFloat(speech.subarray(i, i + 512)) > 0.24 * rms) voiced.push(2000 + i / 16);
    }
    // At 0.002 RMS the previous energy floor suppressed entire quiet lectures.
    for (const kind of ["silence", "fan", "air", "white"]) {
      const quiet = background(kind, speech.length + 64_000).map(v => v * 0.0005 / 0.0065);
      for (let i = 0; i < speech.length; i++) quiet[32_000 + i] += speech[i] * 0.002 / rms;
      const spans = speechSpans(quiet);
      const covered = voiced.filter(at => spans.some(([a, b]) => a <= at && at < b)).length / voiced.length;
      assert.ok(covered > 0.6, voice + " " + kind + " faint coverage " + covered);
    }
    for (const kind of ["fan", "air", "white", "silence"]) {
      const noise = background(kind, speech.length + 64_000);
      for (const db of [-6, -3, 0, 3, 6, 9, 12]) {
        const samples = noise.slice();
        const gain = 0.0065 * 10 ** (db / 20) / rms;
        for (let i = 0; i < speech.length; i++) samples[32_000 + i] += speech[i] * gain;
        const spans = speechSpans(samples);
        const ratio = voiced.filter(at => spans.some(([a, b]) => a <= at && at < b)).length / voiced.length;
        if (!results.has(db)) results.set(db, []);
        results.get(db).push(ratio);
      }
    }
  }
  for (const [db, ratios] of results) {
    const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    const missed = ratios.filter(ratio => !ratio).length;
    t.diagnostic(db + " dB relative to nominal background, mean coverage " + (100 * mean).toFixed(1) + "%, completely missed " + missed + "/20");
    if (db === 0) assert.ok(missed <= 2 && mean > 0.35);
    if (db >= 9) assert.ok(missed === 0 && mean > 0.9);
  }
});
