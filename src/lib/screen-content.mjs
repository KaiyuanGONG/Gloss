import { blockDiffs, GRID_W, GRID_H } from "./frame-diff.mjs";

// Compare the OCR of successive settled frames before asking the screen model.
// Digits and negations carry meaning even if the rest of the slide is identical.
const critical = /[+-]?\d+(?:[.,:/-]\d+)*%?|\b(?:no|not|never|without|cannot|neither|can't|won't|isn't|don't|pas|sans)\b|[不未无非否沒没]/giu;
const canonical = text => typeof text === "string" ? text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim() : "";
const criticalWords = text => (text.match(critical) || []).join(" ");

function pairs(text) {
  const chars = Array.from(text.replace(/[^\p{L}\p{N}]/gu, ""));
  const counts = new Map();
  let mask = 0;
  for (let i = 1; i < chars.length; i++) {
    const pair = chars[i - 1] + chars[i];
    // A shared bigram always shares its final letter bit. Collisions still get the full comparison.
    mask |= 1 << (chars[i].codePointAt(0) & 31);
    counts.set(pair, (counts.get(pair) || 0) + 1);
  }
  return { mask, counts, size: Math.max(0, chars.length - 1) };
}

export function sameScreenText(previous, current) {
  return sameCanonical(canonical(previous), canonical(current));
}

function sameCanonical(before, after) {
  if (!before || !after) return false;
  if (before === after) return true;
  if (criticalWords(before) !== criticalWords(after)) return false;
  return similarPairs(pairs(before), pairs(after));
}

function similarPairs(a, b) {
  if (!(a.mask & b.mask)) return false;
  let intersection = 0;
  for (const [pair, count] of a.counts) intersection += Math.min(count, b.counts.get(pair) || 0);
  return 2 * intersection / (a.size + b.size) >= 0.85;
}

const PAGE_OR_LINE_NUM = /^(?:(?:page|slide|p\.?)\s*)?\d+(?:\s*(?:\/|of)\s*\d+)?$/i;
function substantiveLines(text) {
  return String(text ?? "")
    .split(/\r?\n/u)
    .map(canonical)
    .filter((line) => line && !PAGE_OR_LINE_NUM.test(line) && line.replace(/[^\p{L}\p{N}]/gu, "").length >= 4);
}

// Bucket by the exact critical tokens and compute each bigram table at most once.
// Within each bucket keep the original order, including fuzzy matches before exact ones.
function lineFinder(lines) {
  const groups = new Map();
  for (const [i, line] of lines.entries()) {
    const key = criticalWords(line);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ i, line });
  }
  return line => {
    let source;
    for (const candidate of groups.get(criticalWords(line)) ?? []) {
      if (line === candidate.line) return candidate.i;
      source ??= pairs(line);
      candidate.bigrams ??= pairs(candidate.line);
      if (similarPairs(source, candidate.bigrams)) return candidate.i;
    }
    return -1;
  };
}

function hasCoverage(source, target, threshold) {
  // A small scroll usually has enough exact matches to skip fuzzy work entirely.
  const exact = new Set(target);
  const missing = source.filter(line => !exact.has(line));
  let matched = source.length - missing.length;
  if (matched / source.length >= threshold) return true;
  const find = lineFinder(target);
  for (const [i, line] of missing.entries()) {
    if (find(line) >= 0) matched++;
    if (matched / source.length >= threshold) return true;
    if ((matched + missing.length - i - 1) / source.length < threshold) return false;
  }
  return false;
}

function isShiftedTextViewport(prevLines, currLines) {
  if (prevLines.length < 5 || currLines.length < 5) return false;
  const find = lineFinder(currLines);
  let shifted = 0;
  let inOrder = 0;
  let lastIdx = -1;
  for (let i = 0; i < prevLines.length; i++) {
    const j = find(prevLines[i]);
    if (j < 0) continue;
    if (j > lastIdx) {
      inOrder++;
      lastIdx = j;
    }
    if (j !== i) shifted++;
    if (inOrder >= 3 && shifted >= 3) return true;
  }
  return false;
}

/**
 * Decide whether automatic OCR capture should skip a settled frame as unchanged/minor scroll.
 * Progressive step-by-step slide builds (`!scrolled` with prior lines retained and new lines
 * appended) are accepted immediately, while small or already-seen document scrolls are skipped.
 * @param {string} previous
 * @param {string} current
 * @param {{ recentTexts?: string[], scrolled?: boolean }} [options]
 */
export function shouldSkipAutoScreenText(previous, current, options = {}) {
  const { recentTexts, scrolled = false } = options ?? {};
  const before = canonical(previous), after = canonical(current);
  if (!before || !after) return false;
  if (before === after) return true;

  // A short new bullet can leave the whole page above the similarity threshold.
  // Include short CJK points even when they fall below the line length filter.
  if (!scrolled && after.startsWith(before + " ") && /\p{L}/u.test(after.slice(before.length)) &&
      current.trimEnd().split("\n").length > previous.trimEnd().split("\n").length) return false;

  const prevLines = substantiveLines(previous);
  const currLines = substantiveLines(current);
  if (!scrolled && prevLines.length && currLines.length > prevLines.length &&
      hasCoverage(prevLines, currLines, 0.8)) return false;
  if (sameCanonical(before, after)) return true;
  if (!prevLines.length || !currLines.length) return false;

  if (!scrolled && !isShiftedTextViewport(prevLines, currLines)) return false;
  if (currLines.length >= 3 && hasCoverage(currLines, prevLines, 0.55)) return true;

  for (const earlier of Array.isArray(recentTexts) ? recentTexts : []) {
    if (typeof earlier !== "string" || !earlier || earlier === previous) continue;
    if (sameCanonical(canonical(earlier), after)) return true;
    const earlierLines = substantiveLines(earlier);
    if (currLines.length >= 3 && earlierLines.length >= 3 && hasCoverage(currLines, earlierLines, 0.8)) return true;
  }
  return false;
}

/** Ignore OCR in a moving camera tile when proposing a static area. */
export function stableTextBoxes(boxes, first, second) {
  const diffs = blockDiffs(first, second);
  return boxes.filter(b => {
    let total = 0, moving = 0;
    for (let y = Math.max(0, Math.floor(b.y * GRID_H)); y < Math.min(GRID_H, Math.ceil((b.y + b.h) * GRID_H)); y++)
      for (let x = Math.max(0, Math.floor(b.x * GRID_W)); x < Math.min(GRID_W, Math.ceil((b.x + b.w) * GRID_W)); x++) {
        total++;
        if (diffs[y * GRID_W + x] > 9) moving++;
      }
    return total && moving / total < 0.3;
  });
}

/** Suggested normalized crop around the most substantial group of nearby text lines. */
export function textCrop(lines) {
  const boxes = lines.filter(b => b.w > 0 && b.h > 0 && b.w <= 1 && b.h <= 1);
  if (!boxes.length) return null;
  // Merge nearby blocks (slide body vs. separated sidebar / participant names).
  const remaining = new Set(boxes);
  const groups = [];
  for (const box of boxes) {
    if (!remaining.delete(box)) continue;
    const group = [box];
    for (let i = 0; i < group.length; i++) {
      const a = group[i];
      for (const b of remaining) {
        const dx = Math.max(a.x - b.x - b.w, b.x - a.x - a.w, 0);
        const dy = Math.max(a.y - b.y - b.h, b.y - a.y - a.h, 0);
        if (dx <= 0.075 && dy <= 0.125) { group.push(b); remaining.delete(b); }
      }
    }
    groups.push(group);
  }
  const score = group => group.reduce((s, b) => s + b.w * b.h, 0);
  const group = groups.sort((a, b) => score(b) - score(a))[0];
  const x = Math.max(0, Math.min(...group.map(b => b.x)) - 0.06);
  const y = Math.max(0, Math.min(...group.map(b => b.y)) - 0.08);
  const right = Math.min(1, Math.max(...group.map(b => b.x + b.w)) + 0.06);
  const bottom = Math.min(1, Math.max(...group.map(b => b.y + b.h)) + 0.08);
  if (right - x < 0.2 || bottom - y < 0.18) return null;
  return { x, y, w: right - x, h: bottom - y };
}
