// Who is speaking: a voiceprint for each speech segment (the average shape of
// the voice's spectrum, its variation and its pitch), and an online grouping
// that labels speakers A, B, C… as they first speak. Plain JavaScript, so the
// browser runs it on every segment and the tests run it in Node.

const RATE = 16000;
const FRAME = 400; // 25 ms
const HOP = 160; // 10 ms
const NFFT = 512;
const MELS = 26;
const CEPS = 12; // c1..c12; c0 (loudness) is left out

/** PCM samples of a 16-bit WAV file, mixed to mono. */
export function wavSamples(buffer) {
  const view = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer, buffer.byteOffset ?? 0, buffer.byteLength);
  const tag = (at) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
  if (view.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let rate = RATE,
    channels = 1,
    bits = 16,
    data = null;
  for (let at = 12; at + 8 <= view.byteLength; ) {
    const id = tag(at),
      size = view.getUint32(at + 4, true);
    if (id === "fmt ") {
      channels = view.getUint16(at + 10, true);
      rate = view.getUint32(at + 12, true);
      bits = view.getUint16(at + 22, true);
    } else if (id === "data") {
      data = { at: at + 8, size: Math.min(size, view.byteLength - at - 8) };
      break;
    }
    at += 8 + size + (size % 2);
  }
  if (!data || bits !== 16) return null;
  const frames = Math.floor(data.size / (2 * channels));
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++)
      sum += view.getInt16(data.at + (i * channels + c) * 2, true);
    samples[i] = sum / channels / 32768;
  }
  return { samples, rate };
}

/** Linear resampling to 16 kHz. */
export function to16k(samples, rate) {
  if (rate === RATE) return samples;
  const out = new Float32Array(Math.floor((samples.length * RATE) / rate));
  const step = rate / RATE;
  for (let i = 0; i < out.length; i++) {
    const x = i * step,
      j = Math.floor(x),
      f = x - j;
    out[i] = samples[j] * (1 - f) + (samples[j + 1] ?? samples[j]) * f;
  }
  return out;
}

// In-place radix-2 FFT of (re, im).
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(angle * k),
          wi = Math.sin(angle * k);
        const a = i + k,
          b = a + len / 2;
        const tr = re[b] * wr - im[b] * wi,
          ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
  }
}

const hz2mel = (f) => 2595 * Math.log10(1 + f / 700);
const mel2hz = (m) => 700 * (10 ** (m / 2595) - 1);
let bank = null;
function melBank() {
  if (bank) return bank;
  const lo = hz2mel(80),
    hi = hz2mel(7600);
  const points = Array.from({ length: MELS + 2 }, (_, i) =>
    Math.floor(((NFFT + 1) * mel2hz(lo + ((hi - lo) * i) / (MELS + 1))) / RATE),
  );
  bank = Array.from({ length: MELS }, (_, m) => {
    const w = new Float32Array(NFFT / 2 + 1);
    for (let k = points[m]; k < points[m + 1]; k++)
      w[k] = (k - points[m]) / Math.max(1, points[m + 1] - points[m]);
    for (let k = points[m + 1]; k < points[m + 2]; k++)
      w[k] = (points[m + 2] - k) / Math.max(1, points[m + 2] - points[m + 1]);
    return w;
  });
  return bank;
}
const WINDOW = Float32Array.from({ length: FRAME }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));

/** Pitch of one frame by autocorrelation, or 0 when it is not voiced. */
function pitchOf(frame) {
  let energy = 0;
  for (let i = 0; i < frame.length; i++) energy += frame[i] * frame[i];
  if (energy < 1e-6) return 0;
  let best = 0,
    bestLag = 0;
  for (let lag = 45; lag <= 228; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < frame.length; i++) sum += frame[i] * frame[i + lag];
    const r = sum / energy;
    if (r > best) {
      best = r;
      bestLag = lag;
    }
  }
  return best > 0.45 ? RATE / bestLag : 0;
}

/**
 * Voiceprint of one speech segment, or null when it is too short to tell
 * (under ~0.8 s of voice).
 * @param {Float32Array} samples mono, 16 kHz
 * @returns {{ vector: number[], seconds: number } | null}
 */
export function voiceprint(samples) {
  const frames = Math.floor((samples.length - FRAME) / HOP) + 1;
  if (frames < 60) return null;
  const filters = melBank();
  const energies = new Float32Array(frames);
  const ceps = [];
  const pitches = [];
  const re = new Float32Array(NFFT),
    im = new Float32Array(NFFT);
  for (let f = 0; f < frames; f++) {
    const start = f * HOP;
    re.fill(0);
    im.fill(0);
    let energy = 0;
    for (let i = 0; i < FRAME; i++) {
      const s = samples[start + i] - 0.97 * (samples[start + i - 1] ?? 0);
      re[i] = s * WINDOW[i];
      energy += s * s;
    }
    energies[f] = 10 * Math.log10(energy + 1e-10);
    fft(re, im);
    const logMel = filters.map((w) => {
      let sum = 0;
      for (let k = 0; k <= NFFT / 2; k++) if (w[k]) sum += w[k] * (re[k] * re[k] + im[k] * im[k]);
      return Math.log(sum + 1e-10);
    });
    const c = [];
    for (let n = 1; n <= CEPS; n++) {
      let sum = 0;
      for (let m = 0; m < MELS; m++) sum += logMel[m] * Math.cos((Math.PI * n * (m + 0.5)) / MELS);
      c.push(sum);
    }
    ceps.push(c);
    pitches.push(pitchOf(samples.subarray(start, start + FRAME)));
  }
  // Voice frames only: within 30 dB of the loudest, above the quiet third.
  const sorted = [...energies].sort((a, b) => a - b);
  const floor = Math.max(sorted[frames - 1] - 30, sorted[Math.floor(frames * 0.3)]);
  const keep = [];
  for (let f = 0; f < frames; f++) if (energies[f] > floor) keep.push(f);
  if (keep.length < 40) return null;
  const mean = new Array(CEPS).fill(0),
    sq = new Array(CEPS).fill(0);
  for (const f of keep)
    for (let n = 0; n < CEPS; n++) {
      mean[n] += ceps[f][n];
      sq[n] += ceps[f][n] ** 2;
    }
  for (let n = 0; n < CEPS; n++) {
    mean[n] /= keep.length;
    sq[n] = Math.sqrt(Math.max(0, sq[n] / keep.length - mean[n] ** 2));
  }
  const voiced = keep.map((f) => pitches[f]).filter(Boolean).sort((a, b) => a - b);
  const f0 = voiced.length >= 10 ? voiced[Math.floor(voiced.length / 2)] : 0;
  return {
    vector: [...mean, ...sq, f0 ? 12 * Math.log2(f0 / 100) : NaN],
    seconds: keep.length * (HOP / RATE),
  };
}

// Typical spread of each number between different speakers, so that no one
// coefficient dominates: c1..c12 means, their deviations, pitch (semitones).
const SCALE = [
  ...[6, 4, 3.5, 3, 2.5, 2.5, 2, 2, 2, 1.8, 1.6, 1.5],
  ...[2, 1.6, 1.4, 1.2, 1.1, 1, 1, 0.9, 0.9, 0.8, 0.8, 0.8],
  3,
];

/**
 * How far apart two voiceprints are: about 1 between segments of the same
 * voice (different words), 1.5-2.3 between different voices (measured on
 * the six Windows voices).
 */
export function voiceDistance(a, b) {
  let sum = 0,
    n = 0;
  for (let i = 0; i < SCALE.length; i++) {
    if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) continue;
    // Pitch counts double: it separates voices that the spectrum alone does not.
    const weight = i === SCALE.length - 1 ? 2 : 1;
    sum += weight * ((a[i] - b[i]) / SCALE[i]) ** 2;
    n += weight;
  }
  return n ? Math.sqrt(sum / n) : Infinity;
}

const LETTERS = "ABCDEFGH";

/** Thresholds for "fewer", "normal" and "more" speakers. */
export const SEPARATION = { fewer: 1.35, normal: 1.18, more: 1.05 };

/**
 * Groups voiceprints into speakers as they come: a segment joins the closest
 * known speaker when it is close enough, otherwise it is a new speaker. The
 * threshold leans towards splitting one voice in two (easy to merge by hand)
 * rather than mixing two people.
 */
export class SpeakerTracker {
  /** @param {{ threshold?: number, max?: number }} [options] */
  constructor({ threshold = SEPARATION.normal, max = LETTERS.length } = {}) {
    this.threshold = threshold;
    this.max = max;
    /** @type {{ id: string, sum: number[], count: number, centroid: number[] }[]} */
    this.speakers = [];
  }

  /** Speakers already known (from a saved meeting), with their centroids. */
  restore(list) {
    this.speakers = list
      .filter((s) => Array.isArray(s.centroid) && LETTERS.includes(s.id))
      .map((s) => ({ id: s.id, centroid: s.centroid, sum: s.centroid.map((v) => v * Math.min(s.count, 5)), count: Math.min(s.count, 5) }));
  }

  /**
   * @param {number[] | null} vector
   * @param {string} [previous] the speaker of the segment before, if any
   * @returns {{ id: string, distance: number, fresh: boolean } | null}
   */
  assign(vector, previous) {
    if (!vector) return null;
    let best = null,
      bestDistance = Infinity;
    for (const s of this.speakers) {
      // A little benefit of the doubt for whoever was speaking just before.
      const d = voiceDistance(vector, s.centroid) * (s.id === previous ? 0.92 : 1);
      if (d < bestDistance) {
        bestDistance = d;
        best = s;
      }
    }
    if (best && (bestDistance < this.threshold || this.speakers.length >= this.max)) {
      this.add(best, vector);
      return { id: best.id, distance: bestDistance, fresh: false };
    }
    // The first letter not in use (merged voices free theirs).
    const id = [...LETTERS].find((l) => !this.speakers.some((s) => s.id === l));
    const speaker = { id, sum: vector.map(() => 0), count: 0, centroid: vector };
    this.speakers.push(speaker);
    this.add(speaker, vector);
    return { id, distance: bestDistance, fresh: true };
  }

  add(speaker, vector) {
    // Pitch can be missing in a segment; keep the speaker's known value.
    vector.forEach((v, i) => {
      speaker.sum[i] += Number.isFinite(v) ? v : (speaker.centroid[i] ?? 0);
    });
    speaker.count++;
    speaker.centroid = speaker.sum.map((v) => v / speaker.count);
  }

  /** One voice heard as two: `from`'s segments count for `into` from now on. */
  merge(from, into) {
    const a = this.speakers.find((s) => s.id === from),
      b = this.speakers.find((s) => s.id === into);
    if (!a || !b || a === b) return;
    b.sum = b.sum.map((v, i) => v + a.sum[i]);
    b.count += a.count;
    b.centroid = b.sum.map((v) => v / b.count);
    this.speakers = this.speakers.filter((s) => s !== a);
  }

  /** For saving with the meeting. */
  snapshot() {
    return this.speakers.map(({ id, centroid, count }) => ({ id, centroid, count }));
  }
}
