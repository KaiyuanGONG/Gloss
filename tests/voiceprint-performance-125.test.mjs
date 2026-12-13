import assert from "node:assert/strict";
import test from "node:test";
import { voiceprint } from "../src/lib/voiceprint.mjs";

// Scalar reference for the cadc9b0 feature format. Recompute the weights in
// the test runtime so different engines' Math implementations don't require
// rounding the output or maintaining platform-specific reference vectors.
function reference(samples) {
  const frames = Math.floor((samples.length - 400) / 160) + 1;
  if (frames < 60) return null;
  const window = Float32Array.from({ length: 400 }, (_, i) => .54 - .46 * Math.cos(2 * Math.PI * i / 399));
  const mel = hz => 2595 * Math.log10(1 + hz / 700);
  const bins = Array.from({ length: 28 }, (_, i) => {
    const m = mel(80) + (mel(7600) - mel(80)) * i / 27;
    return Math.floor(513 * (700 * (10 ** (m / 2595) - 1)) / 16000);
  });
  const filters = Array.from({ length: 26 }, (_, m) => {
    const [a, b, c] = bins.slice(m, m + 3);
    return Float32Array.from({ length: 257 }, (_, k) =>
      k < a || k >= c ? 0 : k < b ? (k - a) / (b - a) : (c - k) / (c - b));
  });
  const all = Array.from({ length: frames }, (_, f) => {
    const start = f * 160, frame = samples.subarray(start, start + 400);
    const re = new Float32Array(512), im = new Float32Array(512);
    let power = 0, energy = 0;
    for (let i = 0; i < 400; i++) {
      const s = frame[i] - .97 * (samples[start + i - 1] ?? 0);
      power += s * s;
      energy += frame[i] * frame[i];
      re[i] = s * window[i];
    }
    let best = 0, pitch = 0;
    if (energy >= 1e-6) for (let lag = 45; lag <= 228; lag++) {
      let sum = 0;
      for (let i = 0; i + lag < 400; i++) sum += frame[i] * frame[i + lag];
      if (sum / energy > best) { best = sum / energy; pitch = 16000 / lag; }
    }
    for (let i = 1, j = 0; i < 512; i++) {
      let bit = 256;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) [re[i], re[j]] = [re[j], re[i]];
    }
    for (let len = 2; len <= 512; len *= 2) {
      for (let block = 0; block < 512; block += len) for (let k = 0; k < len / 2; k++) {
        const a = block + k, b = a + len / 2, angle = (-2 * Math.PI / len) * k;
        const x = re[b] * Math.cos(angle) - im[b] * Math.sin(angle);
        const y = re[b] * Math.sin(angle) + im[b] * Math.cos(angle);
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
    }
    const spectrum = filters.map(w => {
      let sum = 0;
      for (let k = 0; k < 257; k++) if (w[k]) sum += w[k] * (re[k] * re[k] + im[k] * im[k]);
      return Math.log(sum + 1e-10);
    });
    const ceps = Array.from({ length: 12 }, (_, i) => spectrum.reduce(
      (sum, v, m) => sum + v * Math.cos(Math.PI * (i + 1) * (m + .5) / 26), 0));
    return { level: Math.fround(10 * Math.log10(power + 1e-10)), pitch: best > .45 ? pitch : 0, ceps };
  });
  const levels = all.map(f => f.level).sort((a, b) => a - b);
  const cutoff = Math.max(levels.at(-1) - 30, levels[Math.floor(.3 * frames)]);
  const kept = all.filter(f => f.level > cutoff);
  if (kept.length < 40) return null;
  const mean = Array.from({ length: 12 }, (_, i) => kept.reduce((s, f) => s + f.ceps[i], 0) / kept.length);
  const sd = mean.map((x, i) => Math.sqrt(Math.max(0, kept.reduce((s, f) => s + f.ceps[i] ** 2, 0) / kept.length - x ** 2)));
  const hz = kept.map(f => f.pitch).filter(Boolean).sort((a, b) => a - b);
  return {
    vector: [...mean, ...sd, hz.length < 10 ? NaN : 12 * Math.log2(hz[Math.floor(hz.length / 2)] / 100)],
    seconds: kept.length * .01,
  };
}

function periodic(period, length = 13111) {
  return Float32Array.from({ length }, (_, i) => ((i % period) / period - .5) * (.5 + .25 * Math.sin(i / 1200)));
}

test("optimized voiceprints match scalar features and retained time exactly, including missing pitch", () => {
  let seed = 13;
  const noise = Float32Array.from({ length: 16811 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296 - .5;
  });
  const mixed = periodic(127, 18553);
  mixed.fill(0, 3600, 9400);
  for (const signal of [periodic(45), periodic(74), periodic(119), periodic(228), mixed, noise.subarray(19)]) {
    const expected = reference(signal);
    assert.ok(expected);
    assert.deepStrictEqual(voiceprint(signal), expected);
  }
  assert.ok(Number.isNaN(voiceprint(noise).vector[24]));
  for (const signal of [new Float32Array(16000), periodic(99, 9839), periodic(99, 9840)]) {
    assert.deepStrictEqual(voiceprint(signal), reference(signal));
  }
});

test("warm extraction performs no trigonometric table setup per frame or segment", t => {
  const signal = periodic(111);
  const initial = voiceprint(signal);
  assert.ok(initial);
  t.mock.method(Math, "cos", () => assert.fail("unexpected cosine on a warm extraction"));
  t.mock.method(Math, "sin", () => assert.fail("unexpected sine on a warm extraction"));
  assert.deepStrictEqual(voiceprint(signal), initial);
});
