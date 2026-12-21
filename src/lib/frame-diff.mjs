// Screen change detection. Each sample is a small grayscale copy of the shared
// screen; it is compared block by block, so a moving cursor, a ticking clock or
// a webcam tile does not count as a new slide, while a slide change, a scroll
// that has come to rest or a new bullet point does.

// Maximum JPEG payload before base64 encoding on both invite paths.
export const INVITE_IMAGE_BYTES = 2_249_940;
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
 * Detect pure vertical scrolling between two luma samples (e.g., scrolling a doc).
 * Compares shifted overlap rows against dy = 0 on those exact overlap rows so
 * static progressive reveals (such as PPT bullets appearing) never register as scroll.
 * @param {Uint8Array} a @param {Uint8Array} b
 * @returns {{ scrolled: boolean, dy: number, ratio: number }}
 */
export function detectVerticalScroll(a, b) {
  if (!a || !b || a.length !== b.length) return { scrolled: false, dy: 0, ratio: 0 };
  const xMin = 16;
  const xMax = SAMPLE_W - 32;
  const yMin = 10;
  const yMax = SAMPLE_H - 10;
  const maxDy = 36;
  let bestDy = 0;
  let bestDiff = Infinity;
  let bestZeroDiff = 0;

  for (let dy = -maxDy; dy <= maxDy; dy++) {
    if (Math.abs(dy) < 2) continue;
    const rowStart = Math.max(yMin, yMin - dy);
    const rowEnd = Math.min(yMax, yMax - dy);
    if (rowEnd - rowStart < 24) continue;
    let sumShift = 0;
    let sumZero = 0;
    let samples = 0;
    for (let y = rowStart; y < rowEnd; y += 2) {
      const bRow = y * SAMPLE_W;
      const aShiftRow = (y + dy) * SAMPLE_W;
      for (let x = xMin; x < xMax; x += 3) {
        const bv = b[bRow + x];
        sumShift += Math.abs(a[aShiftRow + x] - bv);
        sumZero += Math.abs(a[bRow + x] - bv);
        samples++;
      }
    }
    if (!samples) continue;
    const zeroDiff = sumZero / samples;
    if (zeroDiff < 3.5) continue;
    const shiftDiff = sumShift / samples;
    if (shiftDiff < bestDiff && shiftDiff < 9 && shiftDiff < zeroDiff * 0.48) {
      bestDiff = shiftDiff;
      bestDy = dy;
      bestZeroDiff = zeroDiff;
    }
  }

  if (Math.abs(bestDy) >= 2 && bestDiff < 9 && bestDiff < bestZeroDiff * 0.48) {
    return { scrolled: true, dy: bestDy, ratio: Math.abs(bestDy) / SAMPLE_H };
  }
  return { scrolled: false, dy: 0, ratio: 0 };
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
    scrollSettleMs = Math.max(settleMs, 2200),
    scrollMinGapMs = Math.max(minGapMs, 6000),
    minScrollRatio = 0.12,
    window = 6,
    volatileHits = 4,
  } = {}) {
    this.setSensitivity(sensitivity);
    Object.assign(this, { settleMs, scrollSettleMs, scrollMinGapMs, minScrollRatio, window, volatileHits });
    this.minGapMs = minGapMs;
    /** @type {Uint8Array | null} */ this.reference = null;
    /** @type {{ sample: Uint8Array, since: number, scrolled?: boolean } | null} */
    this.candidate = null;
    /** @type {Uint8Array | null} */ this.last = null;
    /** @type {Uint8Array[]} */ this.history = [];
    this.lastCommitAt = -Infinity;
    this.lastCommittedScrolled = false;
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
    const prevLast = this.last;
    if (prevLast) {
      const diffs = blockDiffs(sample, prevLast);
      for (let i = 0; i < BLOCKS; i++) this.motion[i] = this.motion[i] * 0.96 + (diffs[i] > this.threshold ? 1 : 0);
      this.history.push(diffs.map((d) => (d > this.threshold ? 1 : 0)));
      if (this.history.length > this.window) this.history.shift();
    }
    this.last = sample;
    const mask = this.volatileMask();
    const stepScroll = prevLast ? detectVerticalScroll(prevLast, sample) : { scrolled: false, dy: 0, ratio: 0 };
    const refScroll = this.reference ? detectVerticalScroll(this.reference, sample) : { scrolled: false, dy: 0, ratio: 0 };
    const scrolled = Boolean(refScroll.scrolled || stepScroll.scrolled);
    // Most of the screen keeps changing (scrolling, full-screen video): wait
    // for it to calm down rather than capture it mid-motion.
    if (mask.reduce((n, m) => n + m, 0) > BLOCKS / 2) {
      this.candidate = { sample, since: now, scrolled };
      return "moving";
    }
    if (
      this.reference &&
      ((refScroll.scrolled && refScroll.ratio < this.minScrollRatio) ||
        this.changed(sample, this.reference, mask) < this.minBlocks)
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
    this.candidate = { sample, since: now, scrolled };
    return "moving";
  }

  /** The candidate has been still long enough and the last capture is not too recent. */
  ready(now) {
    if (!this.candidate) return false;
    const isScroll = Boolean(this.candidate.scrolled);
    // Break the noise backoff for a large page change in an established text region (not document scroll).
    const newSlide = !isScroll && this.minGapMs > 3000 && this.reference && this.textMask.some(Boolean)
      && this.changed(this.candidate.sample, this.reference, this.volatileMask()) > BLOCKS / 3;
    const settleWait = isScroll ? this.scrollSettleMs : this.settleMs;
    const gapWait = isScroll
      ? Math.max(this.minGapMs, this.scrollMinGapMs)
      : newSlide
        ? 3000
        : this.minGapMs;
    return now - this.candidate.since >= settleWait && now - this.lastCommitAt >= gapWait;
  }

  /**
   * Accept the latest sample as the recognized screen. (The candidate may be
   * older: changes inside blocks that were briefly masked, such as text that
   * was scrolling, only show up in the latest one.)
   * @param {number} now
   * @param {Uint8Array} [explicitSample] Manual captures bypass push().
   */
  commit(now, explicitSample) {
    if (explicitSample) this.last = explicitSample;
    this.lastCommittedScrolled = !explicitSample && Boolean(this.candidate?.scrolled);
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
