// Screen change detection. Each sample is a small grayscale copy of the shared
// screen; it is compared block by block, so a moving cursor, a ticking clock or
// a webcam tile does not count as a new slide, while a slide change, a scroll
// that has come to rest or a new bullet point does.

export const SAMPLE_W = 192;
export const SAMPLE_H = 108;
const BLOCK = 6;
export const GRID_W = SAMPLE_W / BLOCK;
export const GRID_H = SAMPLE_H / BLOCK;
const BLOCKS = GRID_W * GRID_H;

/** @typedef {"high" | "normal" | "low"} Sensitivity */
/** @type {Record<Sensitivity, { threshold: number, minBlocks: number }>} */
export const SENSITIVITY = {
  high: { threshold: 5, minBlocks: 1 },
  normal: { threshold: 7, minBlocks: 5 },
  low: { threshold: 10, minBlocks: 24 },
};

/**
 * Grayscale (luma) copy of an RGBA image that is SAMPLE_W x SAMPLE_H.
 * @param {Uint8ClampedArray | Uint8Array} rgba
 */
export function lumaSample(rgba) {
  const out = new Uint8Array(SAMPLE_W * SAMPLE_H);
  for (let p = 0, i = 0; p < out.length; p++, i += 4)
    out[p] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  return out;
}

/**
 * Mean absolute difference of every block, 0..255.
 * @param {Uint8Array} a @param {Uint8Array} b
 */
export function blockDiffs(a, b) {
  const diffs = new Float32Array(BLOCKS);
  for (let y = 0; y < SAMPLE_H; y++) {
    const row = ((y / BLOCK) | 0) * GRID_W;
    for (let x = 0; x < SAMPLE_W; x++) {
      const p = y * SAMPLE_W + x;
      diffs[row + ((x / BLOCK) | 0)] += Math.abs(a[p] - b[p]);
    }
  }
  for (let i = 0; i < BLOCKS; i++) diffs[i] /= BLOCK * BLOCK;
  return diffs;
}

// A changed area this small (in blocks, either way) is a cursor, a caret or
// a tiny icon, not new content.
const SMALL = 4;

/**
 * Changed blocks that belong to a sizeable changed area, ignoring masked
 * blocks. Neighbouring changed blocks form an area; areas that fit within
 * SMALL x SMALL blocks, such as a cursor in its old and new positions, do not
 * count, while a changed line of text or a new slide does.
 * @param {Float32Array} diffs @param {number} threshold @param {Uint8Array} [mask]
 */
export function countChanged(diffs, threshold, mask) {
  const changed = new Uint8Array(BLOCKS);
  for (let i = 0; i < BLOCKS; i++)
    changed[i] = diffs[i] > threshold && !mask?.[i] ? 1 : 0;
  const seen = new Uint8Array(BLOCKS);
  const stack = [];
  let total = 0;
  for (let start = 0; start < BLOCKS; start++) {
    if (!changed[start] || seen[start]) continue;
    let size = 0,
      minX = GRID_W,
      maxX = 0,
      minY = GRID_H,
      maxY = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop();
      const x = i % GRID_W,
        y = (i / GRID_W) | 0;
      size++;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx,
            ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= GRID_W || ny >= GRID_H) continue;
          const j = ny * GRID_W + nx;
          if (changed[j] && !seen[j]) {
            seen[j] = 1;
            stack.push(j);
          }
        }
    }
    if (maxX - minX + 1 > SMALL || maxY - minY + 1 > SMALL) total += size;
  }
  return total;
}

/**
 * Decides when the screen shows something new and has settled. Push one sample
 * about every second:
 * - "same": nothing new since the last recognized screen;
 * - "moving": new content that is still changing (keep a snapshot of it);
 * - "waiting": new content that has stopped changing but not for long enough;
 * - "settled": recognize the candidate now, then call commit().
 * Blocks that keep changing (video, webcam, animation) are ignored.
 */
export class ChangeTracker {
  constructor({
    sensitivity = /** @type {Sensitivity} */ ("normal"),
    settleMs = 900,
    minGapMs = 3000,
    window = 6,
    volatileHits = 4,
  } = {}) {
    this.setSensitivity(sensitivity);
    Object.assign(this, { settleMs, window, volatileHits });
    this.minGapMs = minGapMs;
    /** @type {Uint8Array | null} */ this.reference = null;
    /** @type {{ sample: Uint8Array, since: number } | null} */
    this.candidate = null;
    /** @type {Uint8Array | null} */ this.last = null;
    /** @type {Uint8Array[]} */ this.history = [];
    this.lastCommitAt = -Infinity;
    this.motion = new Float32Array(BLOCKS);
    this.textMask = new Uint8Array(BLOCKS);
    this.hasTextMap = false;
  }

  /** @param {Sensitivity} sensitivity */
  setSensitivity(sensitivity) {
    const preset = SENSITIVITY[sensitivity] ?? SENSITIVITY.normal;
    this.threshold = preset.threshold;
    this.minBlocks = preset.minBlocks;
  }

  /** Blocks that changed in most of the recent consecutive samples. */
  volatileMask() {
    const mask = new Uint8Array(BLOCKS);
    for (let i = 0; i < BLOCKS; i++) {
      if (this.textMask[i]) continue;
      let hits = 0;
      for (const flags of this.history) hits += flags[i];
      mask[i] = hits >= this.volatileHits || (this.hasTextMap && this.motion[i] >= 5) ? 1 : 0;
    }
    return mask;
  }

  /** OCR boxes normalized to the currently selected capture region. */
  markText(boxes) {
    this.textMask.fill(0);
    this.hasTextMap = true;
    for (const b of boxes) {
      for (let y = Math.max(0, Math.floor(b.y * GRID_H)); y < Math.min(GRID_H, Math.ceil((b.y + b.h) * GRID_H)); y++)
        for (let x = Math.max(0, Math.floor(b.x * GRID_W)); x < Math.min(GRID_W, Math.ceil((b.x + b.w) * GRID_W)); x++)
          this.textMask[y * GRID_W + x] = 1;
    }
  }

  /** @param {Uint8Array} a @param {Uint8Array} b @param {Uint8Array} mask */
  changed(a, b, mask) {
    const diffs = blockDiffs(a, b);
    // A changed digit or negation in a known text line can occupy one block.
    const changed = countChanged(diffs, this.threshold, mask);
    return this.hasTextMap && diffs.some((d, i) => this.textMask[i] && d > this.threshold + 3)
      ? Math.max(this.minBlocks, changed) : changed;
  }

  /** @param {Uint8Array} sample @param {number} now ms */
  push(sample, now) {
    if (this.last) {
      const diffs = blockDiffs(sample, this.last);
      for (let i = 0; i < BLOCKS; i++) this.motion[i] = this.motion[i] * 0.96 + (diffs[i] > this.threshold ? 1 : 0);
      this.history.push(diffs.map((d) => (d > this.threshold ? 1 : 0)));
      if (this.history.length > this.window) this.history.shift();
    }
    this.last = sample;
    const mask = this.volatileMask();
    // Most of the screen keeps changing (scrolling, full-screen video): wait
    // for it to calm down rather than capture it mid-motion.
    if (mask.reduce((n, m) => n + m, 0) > BLOCKS / 2) {
      this.candidate = { sample, since: now };
      return "moving";
    }
    if (
      this.reference &&
      this.changed(sample, this.reference, mask) < this.minBlocks
    ) {
      this.candidate = null;
      return "same";
    }
    // Still: a moving cursor or a blinking caret is allowed.
    if (
      this.candidate &&
      this.changed(sample, this.candidate.sample, mask) < this.minBlocks
    )
      return this.ready(now) ? "settled" : "waiting";
    this.candidate = { sample, since: now };
    return "moving";
  }

  /** The candidate has been still long enough and the last capture is not too recent. */
  ready(now) {
    // Break the noise backoff for a large page change in an established text region.
    const newSlide = this.minGapMs > 3000 && this.reference && this.candidate && this.textMask.some(Boolean)
      && this.changed(this.candidate.sample, this.reference, this.volatileMask()) > BLOCKS / 3;
    return (
      !!this.candidate &&
      now - this.candidate.since >= this.settleMs &&
      now - this.lastCommitAt >= (newSlide ? 3000 : this.minGapMs)
    );
  }

  /**
   * Accept the latest sample as the recognized screen. (The candidate may be
   * older: changes inside blocks that were briefly masked, such as text that
   * was scrolling, only show up in the latest one.)
   */
  commit(now) {
    this.reference = this.last ?? this.candidate?.sample ?? null;
    this.candidate = null;
    this.lastCommitAt = now;
  }

  /**
   * Whether a sample shows the same screen as an earlier one, e.g. going back
   * to slide 3. Returns the matching key.
   * @template K
   * @param {Uint8Array} sample
   * @param {{ key: K, sample: Uint8Array }[]} earlier newest first
   * @returns {K | undefined}
   */
  findSame(sample, earlier) {
    const mask = this.volatileMask();
    return earlier.find((e) => this.changed(sample, e.sample, mask) < this.minBlocks)
      ?.key;
  }
}
