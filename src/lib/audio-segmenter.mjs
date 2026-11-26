// PCM packets have their own WAV header, unlike MediaRecorder timeslice fragments.
export function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2),
    view = new DataView(buffer);
  const str = (at, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  str(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) =>
    view.setInt16(
      44 + i * 2,
      Math.max(-1, Math.min(1, v)) * (v < 0 ? 32768 : 32767),
      true,
    ),
  );
  return buffer;
}
// Speech segments for recognition, cut from a stream of PCM frames.
//
// An energy detector over 20 ms windows, whatever size the frames arrive in:
// - the speech threshold follows the room. A noise floor is tracked while no
//   one speaks, so a fan or an air conditioner does not count as a voice,
//   while a quiet room keeps the original sensitivity (0.006 RMS);
// - bursts shorter than about 180 ms (a key, a click, a cough) are dropped;
// - a segment ends at a pause. Between 3.5 s and 6 s a short pause (140 ms)
//   is enough; at 6 s it is cut at the quietest moment of its last second,
//   usually between two words. Only when even that moment is voiced (the cut
//   falls inside a word) does the next segment start with the last 180 ms
//   again, and says so, so the repeated words can be removed from its text.
// Zero-crossing rate is deliberately not used: it says little at this
// resolution and would reject steady test tones.

const HOP = 0.02; // analysis window, s
const BASE_THRESHOLD = 0.006; // RMS; the threshold in a quiet room
const MULTIPLIER = 3; // speech is at least ~10 dB above the noise
const FLOOR_MIN = 0.0003; // noise floor bounds, RMS: the cap keeps the
const FLOOR_MAX = 0.012; //   threshold at or below 0.036 whatever happens
const WARMUP = 0.3; // s: the first moments of audio seed the floor
const FLOOR_RISE = 1.5; // s: EMA time constants while no one speaks
const FLOOR_FALL = 0.3;
const STEADY = 2.5; // s: a sound that never dips this long is the room…
const STEADY_RISE = 2.0; // …and the floor follows it at this pace
const MIN_VOICE = 0.18; // s of speech: shorter bursts are not words
const BURST_GAP = 0.3; // s of quiet after which a short burst is dropped
const MIN_SEGMENT = 0.65; // s: a segment ends at an ordinary pause…
const END_PAUSE = 0.4; //   …of this length
const SOFT_START = 3.5; // s: from here a short pause is enough…
const SOFT_PAUSE = 0.14; //   …of this length
const HARD_MAX = 6.0; // s: never longer than this
const CUT_SEARCH = 1.0; // s: where to look for the quietest moment
const OVERLAP = 0.18; // s repeated after a cut inside a word
const PRE_ROLL = 0.2; // s kept before speech starts
const MIN_EMIT = 0.2; // s: shorter segments are not sent

const clampFloor = (v) => Math.min(FLOOR_MAX, Math.max(FLOOR_MIN, v));
const ease = (dt, tau) => 1 - Math.exp(-dt / tau);
const lengthOf = (windows) => windows.reduce((n, w) => n + w.samples.length, 0);
const voicedOf = (windows) =>
  windows.reduce((n, w) => n + (w.speech ? w.samples.length : 0), 0);

function rmsOf(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

/** The trailing windows that add up to at most `seconds` of audio. */
function lastOf(windows, samples) {
  const out = [];
  let total = 0;
  for (let i = windows.length - 1; i >= 0; i--) {
    total += windows[i].samples.length;
    if (total > samples) break;
    out.unshift(windows[i]);
  }
  return out;
}

/**
 * @typedef {{ samples: Float32Array, rms: number, speech: boolean }} Window
 * @typedef {{ overlap: number }} SegmentInfo  seconds at the start that repeat
 *   the end of the previous segment (0 almost always)
 */
export class AudioSegmenter {
  /**
   * @param {number} sampleRate
   * @param {(wav: ArrayBuffer, info: SegmentInfo) => void} onSegment
   */
  constructor(sampleRate, onSegment) {
    this.sampleRate = sampleRate;
    this.onSegment = onSegment;
    this.hop = Math.max(1, Math.round(sampleRate * HOP));
    this.carry = new Float32Array(0);
    // Noise floor (RMS), how much audio has been heard (s), recent window RMS.
    this.floor = FLOOR_MIN;
    this.heard = 0;
    this.recent = [];
    this.steadyWindows = Math.round(STEADY / HOP);
    /** Bumped by flush(), so a stop requested from a callback ends the frame. */
    this.generation = 0;
    this.preRoll = [];
    this.idle();
  }

  /** The speech threshold now, RMS. */
  get threshold() {
    return Math.max(BASE_THRESHOLD, this.floor * MULTIPLIER);
  }

  /** @param {Float32Array} frame mono PCM at `sampleRate` */
  push(frame) {
    const generation = this.generation;
    let data = frame;
    if (this.carry.length) {
      data = new Float32Array(this.carry.length + frame.length);
      data.set(this.carry);
      data.set(frame, this.carry.length);
    }
    let at = 0;
    for (; at + this.hop <= data.length; at += this.hop) {
      this.step(data.slice(at, at + this.hop));
      if (this.generation !== generation) return;
    }
    this.carry = data.slice(at);
  }

  /** Ends the current segment (stop): sends it if it holds speech. */
  flush() {
    this.generation++;
    const rest = this.carry;
    this.carry = new Float32Array(0);
    if (rest.length) this.step(rest);
    if (this.voiced) this.finish();
    this.preRoll = [];
  }

  /** @param {Float32Array} samples one analysis window */
  step(samples) {
    const rms = rmsOf(samples);
    const dt = samples.length / this.sampleRate;
    // The first moments seed the floor with the quietest level heard, so a
    // fan that was already running is the floor from the start.
    if (this.heard < WARMUP)
      this.floor = this.heard === 0 ? clampFloor(rms) : Math.min(this.floor, clampFloor(rms));
    const threshold = this.threshold;
    const speech = rms > threshold;
    if (this.heard >= WARMUP) this.track(rms, speech, dt, threshold);
    this.heard += dt;
    this.segment({ samples, rms, speech });
  }

  /** Noise floor: an EMA while no one speaks, plus an escape for steady sound. */
  track(rms, speech, dt, threshold) {
    if (!speech) {
      const level = clampFloor(rms);
      this.floor += (level - this.floor) * ease(dt, level < this.floor ? FLOOR_FALL : FLOOR_RISE);
    }
    // Speech always has gaps; a sound that never once falls below the
    // threshold for a few seconds is the room turning noisier.
    this.recent.push(rms);
    if (this.recent.length > this.steadyWindows) this.recent.shift();
    if (this.recent.length === this.steadyWindows) {
      const low = Math.min(...this.recent);
      if (low > threshold) this.floor += (clampFloor(low) - this.floor) * ease(dt, STEADY_RISE);
    }
  }

  /** @param {Window} win */
  segment(win) {
    const n = win.samples.length,
      s = (seconds) => seconds * this.sampleRate;
    if (!this.voiced) {
      if (!win.speech) {
        this.preRoll.push(win);
        this.preRoll = lastOf(this.preRoll, s(PRE_ROLL));
        return;
      }
      this.voiced = true;
      this.windows = [...this.preRoll, win];
      this.length = lengthOf(this.windows);
      this.voicedLength = n;
      this.quiet = 0;
      this.preRoll = [];
      return;
    }
    this.windows.push(win);
    this.length += n;
    if (win.speech) {
      this.voicedLength += n;
      this.quiet = 0;
    } else this.quiet += n;
    if (!win.speech && this.quiet >= s(BURST_GAP) && this.voicedLength < s(MIN_VOICE))
      return this.idle(); // a click or a key, not a word
    if (this.length >= s(MIN_SEGMENT) && this.quiet >= s(END_PAUSE)) return this.finish();
    if (this.length >= s(SOFT_START) && this.quiet >= s(SOFT_PAUSE)) return this.finish();
    if (this.length >= s(HARD_MAX)) this.cut();
  }

  /** Back to waiting for speech. */
  idle() {
    this.voiced = false;
    this.windows = [];
    this.length = 0;
    this.voicedLength = 0;
    this.quiet = 0;
    this.headOverlap = 0;
  }

  /** The segment ends with its last window. */
  finish() {
    const { windows, voicedLength, headOverlap } = this;
    this.idle();
    this.send(windows, voicedLength, headOverlap);
  }

  /** At the length limit: cut at the quietest moment of the last second. */
  cut() {
    const windows = this.windows,
      span = this.sampleRate * CUT_SEARCH;
    let from = windows.length - 1;
    for (let total = 0; from > 0 && total + windows[from].samples.length <= span; from--)
      total += windows[from].samples.length;
    let best = windows.length - 1;
    for (let i = windows.length - 1; i > from; i--) if (windows[i].rms < windows[best].rms) best = i;
    const head = windows.slice(0, best + 1),
      tail = windows.slice(best + 1);
    // Even the quietest moment is voiced: the cut is inside a word, so the
    // next segment hears its end again.
    const carried = windows[best].speech ? lastOf(head, this.sampleRate * OVERLAP) : [];
    const headVoiced = voicedOf(head),
      headOverlap = this.headOverlap;
    this.windows = [...carried, ...tail];
    this.length = lengthOf(this.windows);
    this.voicedLength = voicedOf(tail);
    this.headOverlap = lengthOf(carried);
    let quiet = 0;
    for (let i = this.windows.length - 1; i >= 0 && !this.windows[i].speech; i--)
      quiet += this.windows[i].samples.length;
    this.quiet = quiet;
    if (!this.windows.length) this.idle();
    this.send(head, headVoiced, headOverlap);
  }

  /** Encodes and hands over a segment, unless it is too short to be speech. */
  send(windows, voicedLength, overlap) {
    if (
      lengthOf(windows) < this.sampleRate * MIN_EMIT ||
      voicedLength < this.sampleRate * MIN_VOICE
    )
      return;
    const samples = new Float32Array(lengthOf(windows));
    let offset = 0;
    for (const w of windows) {
      samples.set(w.samples, offset);
      offset += w.samples.length;
    }
    this.onSegment(encodeWav(samples, this.sampleRate), { overlap: overlap / this.sampleRate });
  }
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const bare = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");

/**
 * The text of a segment that starts with the end of the previous one heard
 * again (see SegmentInfo.overlap), minus the words it repeats.
 * "…to London and" + "and Austin" → "Austin"; "…人工智" + "智能" → "能".
 * @param {string} previous text of the previous segment
 * @param {string} next text of this segment
 */
export function trimSeamRepeat(previous, next) {
  const before = previous?.trim() ?? "",
    text = next?.trim() ?? "";
  if (!before || !text) return text;
  if (CJK.test(text[0])) {
    // Characters: drop up to two that repeat the previous ending.
    const tail = before.replace(/[\s\p{P}]+$/u, "");
    for (let k = Math.min(2, text.length, tail.length); k >= 1; k--)
      if (tail.endsWith(text.slice(0, k))) return text.slice(k).replace(/^[\s\p{P}]+/u, "");
    return text;
  }
  const words = text.split(/\s+/),
    last = before.split(/\s+/).map(bare).filter(Boolean);
  for (let k = Math.min(2, words.length, last.length); k >= 1; k--) {
    const head = words.slice(0, k).map(bare);
    if (head.every(Boolean) && head.every((w, i) => w === last[last.length - k + i]))
      return words.slice(k).join(" ");
  }
  // A fragment of the last word ("Austin" heard again as "tin").
  const first = bare(words[0]),
    end = last.at(-1) ?? "";
  if (first.length >= 2 && end.length > first.length && end.endsWith(first))
    return words.slice(1).join(" ");
  return text;
}
