import { blockDiffs, GRID_W, GRID_H } from "./frame-diff.mjs";

// Compare the OCR of successive settled frames before asking the screen model.
// Digits and negations carry meaning even if the rest of the slide is identical.
const critical = /[+-]?\d+(?:[.,:/-]\d+)*%?|\b(?:no|not|never|without|cannot|neither|can't|won't|isn't|don't|pas|sans)\b|[不未无非否沒没]/giu;
const canonical = text => String(text).normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const criticalWords = text => (text.match(critical) || []).join(" ");

function pairs(text) {
  const chars = Array.from(text.replace(/[^\p{L}\p{N}]/gu, ""));
  const counts = new Map();
  for (let i = 1; i < chars.length; i++) {
    const pair = chars[i - 1] + chars[i];
    counts.set(pair, (counts.get(pair) || 0) + 1);
  }
  return { counts, size: Math.max(0, chars.length - 1) };
}

export function sameScreenText(previous, current) {
  const before = canonical(previous), after = canonical(current);
  if (!before || !after) return false;
  if (before === after) return true;
  if (criticalWords(before) !== criticalWords(after)) return false;
  const a = pairs(before), b = pairs(after);
  if (!a.size || !b.size) return false;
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

function matchingLineCount(sourceLines, targetLines) {
  let matched = 0;
  for (const line of sourceLines) {
    if (targetLines.some((candidate) => candidate === line || sameScreenText(line, candidate))) matched++;
  }
  return matched;
}

function isShiftedTextViewport(prevLines, currLines) {
  if (prevLines.length < 5 || currLines.length < 5) return false;
  let shifted = 0;
  let inOrder = 0;
  let lastIdx = -1;
  for (let i = 0; i < prevLines.length; i++) {
    const line = prevLines[i];
    const j = currLines.findIndex((candidate) => candidate === line || sameScreenText(line, candidate));
    if (j < 0) continue;
    if (j > lastIdx) {
      inOrder++;
      lastIdx = j;
    }
    if (j !== i) shifted++;
  }
  return inOrder >= 3 && shifted >= 3;
}

/**
 * Decide whether automatic OCR capture should skip a settled frame as unchanged/minor scroll.
 * Progressive step-by-step slide builds (`!scrolled` with prior lines retained and new lines
 * appended) are accepted immediately, while small or already-seen document scrolls are skipped.
 * @param {string} previous
 * @param {string} current
 * @param {{ recentTexts?: string[], scrolled?: boolean }} [options]
 */
export function shouldSkipAutoScreenText(previous, current, { recentTexts = [], scrolled = false } = {}) {
  if (!canonical(previous) || !canonical(current)) return false;
  if (sameScreenText(previous, current)) return true;

  const prevLines = substantiveLines(previous);
  const currLines = substantiveLines(current);
  if (!prevLines.length || !currLines.length) return false;

  // Progressive PPT bullet builds retain existing lines without vertical shift and add lines.
  if (!scrolled && currLines.length > prevLines.length) {
    const retained = matchingLineCount(prevLines, currLines);
    if (retained / prevLines.length >= 0.8) return false;
  }

  const textScroll = Boolean(scrolled || isShiftedTextViewport(prevLines, currLines));
  if (!textScroll) return false;

  const sharedWithPrev = matchingLineCount(currLines, prevLines);
  if (currLines.length >= 3 && sharedWithPrev / currLines.length >= 0.55) return true;

  for (const earlier of recentTexts) {
    if (!earlier || earlier === previous) continue;
    if (sameScreenText(earlier, current)) return true;
    const earlierLines = substantiveLines(earlier);
    if (currLines.length >= 3 && earlierLines.length >= 3) {
      const sharedWithEarlier = matchingLineCount(currLines, earlierLines);
      if (sharedWithEarlier / currLines.length >= 0.8) return true;
    }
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
