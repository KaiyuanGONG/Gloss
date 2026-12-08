// Gloss v1.2.0 — Pure JS speech, translation, diarization, and privacy-leak metrics library (Track 8).
// Browser + Node safe: zero `node:` imports.

import { endsWithContinuation } from "../../src/lib/speech/assembler.mjs";
import { evaluateTranslationGuard } from "../../src/lib/speech/translation-guard-v2.mjs";

const REF_UNCERTAINTY_TAG_RE = /\[\?\]|\[听不清\]|\[人名\?\]/g;
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const FRENCH_CLITIC_RE = /\b(c|d|j|l|m|n|s|t|qu|jusqu|lorsqu|puisqu)'/gi;

export const LEAK_PATTERNS = Object.freeze({
  themLetter: /(?<![A-Za-z0-9_])THEM-[A-H](?![A-Za-z0-9_])/g,
  speakerLetter: /(?<![A-Za-z0-9_])SPEAKER-[A-H](?![A-Za-z0-9_])/g,
  theyLetter: /(?<![A-Za-z0-9_])THEY-[A-H](?![A-Za-z0-9_])/g,
  zhSpeakerLetter: /(?<![\p{L}\p{N}_])说话人\s*[A-H](?![A-Za-z0-9_])/gu,
  enSpeakerLetter: /(?<![A-Za-z0-9_])Speaker\s+[A-H](?![A-Za-z0-9_])/g,
  themCluster: /(?<![A-Za-z0-9_])THEM-S[1-9]\d*(?![A-Za-z0-9_])/g,
  speakerCluster: /(?<![A-Za-z0-9_])SPEAKER-S[1-9]\d*(?![A-Za-z0-9_])/g,
  zhSpeakerCluster: /(?<![\p{L}\p{N}_])说话人\s*S[1-9]\d*(?![A-Za-z0-9_])/gu,
});

/**
 * Remove offline silver-standard uncertainty markers (`[?]`, `[听不清]`, `[人名?]`).
 * @param {string} text
 * @returns {string}
 */
export function stripReferenceTags(text) {
  return String(text ?? "").replace(REF_UNCERTAINTY_TAG_RE, " ").replace(/\s+/g, " ").trim();
}

/**
 * Normalize text into word/CJK-character tokens for WER/MER/WIL evaluation.
 * @param {string} text
 * @param {{ splitClitics?: boolean, foldAccents?: boolean, stripTags?: boolean }} [options]
 * @returns {string[]}
 */
export function normalizeEvalTokens(
  text,
  { splitClitics = false, foldAccents = false, stripTags = true } = {},
) {
  let s = String(text ?? "");
  if (stripTags) s = stripReferenceTags(s);
  s = s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"');
  if (foldAccents) {
    s = s.normalize("NFD").replace(/\p{Mn}+/gu, "").normalize("NFC");
  }
  s = s.replace(/%/g, " percent ").replace(/[-/–—…]/g, " ");
  if (splitClitics) {
    s = s.replace(FRENCH_CLITIC_RE, "$1 ").replace(/'/g, " ");
  }
  const tokens =
    s.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+(?:['.][\p{L}\p{N}]+)*/gu) ??
    [];
  const out = [];
  for (const tok of tokens) {
    const clean = tok.replace(/^[.']+|['.]+$/g, "");
    if (clean) out.push(clean);
  }
  return out;
}

/**
 * Normalize text into character tokens (whitespace removed) for CER evaluation.
 * @param {string} text
 * @param {{ foldAccents?: boolean, stripTags?: boolean }} [options]
 * @returns {string[]}
 */
export function normalizeEvalChars(text, { foldAccents = false, stripTags = true } = {}) {
  const joined = normalizeEvalTokens(text, { foldAccents, stripTags }).join("");
  return Array.from(joined);
}

/**
 * Exact Levenshtein token alignment returning Hits, Substitutions, Deletions, Insertions.
 * Uses O(min(n, m)) memory when `includeOps` is false, or exact 2D traceback when small.
 * @param {readonly string[]} ref
 * @param {readonly string[]} hyp
 * @returns {{ hits: number, sub: number, del: number, ins: number }}
 */
export function levenshteinCounts(ref, hyp) {
  const n = ref.length;
  const m = hyp.length;
  if (n === 0) return { hits: 0, sub: 0, del: 0, ins: m };
  if (m === 0) return { hits: 0, sub: 0, del: n, ins: 0 };

  // Pack (cost, sub, del, ins) via flat Int32Array columns to avoid object allocation.
  // For very large sequences (> 2500 tokens), chunk deterministically at 4-gram anchors.
  if (n * m > 4_000_000) {
    return anchorSplitCounts(ref, hyp);
  }

  const stride = m + 1;
  let prevCost = new Int32Array(stride);
  let prevSub = new Int32Array(stride);
  let prevDel = new Int32Array(stride);
  let prevIns = new Int32Array(stride);

  for (let j = 0; j <= m; j++) {
    prevCost[j] = j;
    prevIns[j] = j;
  }

  let curCost = new Int32Array(stride);
  let curSub = new Int32Array(stride);
  let curDel = new Int32Array(stride);
  let curIns = new Int32Array(stride);

  for (let i = 1; i <= n; i++) {
    const ri = ref[i - 1];
    curCost[0] = i;
    curSub[0] = 0;
    curDel[0] = i;
    curIns[0] = 0;

    for (let j = 1; j <= m; j++) {
      const subPenalty = ri === hyp[j - 1] ? 0 : 1;
      const vSub = prevCost[j - 1] + subPenalty;
      const vDel = prevCost[j] + 1;
      const vIns = curCost[j - 1] + 1;

      if (vSub <= vDel && vSub <= vIns) {
        curCost[j] = vSub;
        curSub[j] = prevSub[j - 1] + subPenalty;
        curDel[j] = prevDel[j - 1];
        curIns[j] = prevIns[j - 1];
      } else if (vDel <= vIns) {
        curCost[j] = vDel;
        curSub[j] = prevSub[j];
        curDel[j] = prevDel[j] + 1;
        curIns[j] = prevIns[j];
      } else {
        curCost[j] = vIns;
        curSub[j] = curSub[j - 1];
        curDel[j] = curDel[j - 1];
        curIns[j] = curIns[j - 1] + 1;
      }
    }

    [prevCost, curCost] = [curCost, prevCost];
    [prevSub, curSub] = [curSub, prevSub];
    [prevDel, curDel] = [curDel, prevDel];
    [prevIns, curIns] = [curIns, prevIns];
  }

  const sub = prevSub[m];
  const del = prevDel[m];
  const ins = prevIns[m];
  const hits = Math.max(0, n - sub - del);
  return { hits, sub, del, ins };
}

function anchorSplitCounts(ref, hyp, block = 400, ngram = 4) {
  const n = ref.length;
  const m = hyp.length;
  const hypMap = new Map();
  for (let j = 0; j <= m - ngram; j++) {
    const key = hyp.slice(j, j + ngram).join("\0");
    let list = hypMap.get(key);
    if (!list) {
      list = [];
      hypMap.set(key, list);
    }
    if (list.length < 4) list.push(j);
  }

  const splits = [[0, 0]];
  let lastI = 0;
  let lastJ = 0;
  for (let i = ngram; i <= n - ngram; i++) {
    if (i - lastI < block) continue;
    const key = ref.slice(i, i + ngram).join("\0");
    const candidates = hypMap.get(key);
    if (!candidates || candidates.length !== 1) continue;
    const j = candidates[0];
    const di = i - lastI;
    const dj = j - lastJ;
    if (dj > Math.floor(block / 4) && dj / di >= 0.4 && dj / di <= 2.5) {
      splits.push([i, j]);
      lastI = i;
      lastJ = j;
    }
  }
  splits.push([n, m]);

  let hits = 0;
  let sub = 0;
  let del = 0;
  let ins = 0;
  for (let k = 0; k < splits.length - 1; k++) {
    const [r0, h0] = splits[k];
    const [r1, h1] = splits[k + 1];
    const rn = r1 - r0;
    const hm = h1 - h0;
    if (rn * hm > 4_000_000) {
      const subBlocks = Math.ceil(Math.max(rn, hm) / 1000);
      for (let b = 0; b < subBlocks; b++) {
        const sr0 = r0 + Math.floor((rn * b) / subBlocks);
        const sr1 = r0 + Math.floor((rn * (b + 1)) / subBlocks);
        const sh0 = h0 + Math.floor((hm * b) / subBlocks);
        const sh1 = h0 + Math.floor((hm * (b + 1)) / subBlocks);
        const part = levenshteinCounts(ref.slice(sr0, sr1), hyp.slice(sh0, sh1));
        hits += part.hits;
        sub += part.sub;
        del += part.del;
        ins += part.ins;
      }
    } else {
      const part = levenshteinCounts(ref.slice(r0, r1), hyp.slice(h0, h1));
      hits += part.hits;
      sub += part.sub;
      del += part.del;
      ins += part.ins;
    }
  }
  return { hits, sub, del, ins };
}

function formatErrorRates(counts, nRef, nHyp) {
  const { hits, sub, del, ins } = counts;
  if (nRef === 0) {
    const hasHyp = nHyp > 0;
    return {
      nRef: 0,
      nHyp,
      hits: 0,
      sub: 0,
      del: 0,
      ins: nHyp,
      wer: hasHyp ? 1 : 0,
      mer: hasHyp ? 1 : 0,
      wil: hasHyp ? 1 : 0,
      subRate: 0,
      delRate: 0,
      insRate: hasHyp ? 1 : 0,
      wordRatio: hasHyp ? Infinity : 1,
    };
  }
  const errs = sub + del + ins;
  const wer = errs / nRef;
  const mer = nRef + ins > 0 ? errs / (nRef + ins) : 0;
  const wil = nHyp > 0 ? 1 - (hits * hits) / (nRef * nHyp) : 1;
  return {
    nRef,
    nHyp,
    hits,
    sub,
    del,
    ins,
    wer,
    mer,
    wil,
    subRate: sub / nRef,
    delRate: del / nRef,
    insRate: ins / nRef,
    wordRatio: nHyp / nRef,
  };
}

/**
 * Compute WER / MER / WIL / Sub% / Del% / Ins% between reference and hypothesis text(s).
 * @param {string | readonly string[]} refInput
 * @param {string | readonly string[]} hypInput
 * @param {{ splitClitics?: boolean, foldAccents?: boolean, stripTags?: boolean }} [options]
 */
export function computeWer(refInput, hypInput, options = {}) {
  const refStr = Array.isArray(refInput) ? refInput.join(" ") : String(refInput ?? "");
  const hypStr = Array.isArray(hypInput) ? hypInput.join(" ") : String(hypInput ?? "");
  const refTokens = normalizeEvalTokens(refStr, options);
  const hypTokens = normalizeEvalTokens(hypStr, options);
  const counts = levenshteinCounts(refTokens, hypTokens);
  return formatErrorRates(counts, refTokens.length, hypTokens.length);
}

/**
 * Compute Character Error Rate (CER) between reference and hypothesis text(s).
 * @param {string | readonly string[]} refInput
 * @param {string | readonly string[]} hypInput
 * @param {{ foldAccents?: boolean, stripTags?: boolean }} [options]
 */
export function computeCer(refInput, hypInput, options = {}) {
  const refStr = Array.isArray(refInput) ? refInput.join("") : String(refInput ?? "");
  const hypStr = Array.isArray(hypInput) ? hypInput.join("") : String(hypInput ?? "");
  const refChars = normalizeEvalChars(refStr, options);
  const hypChars = normalizeEvalChars(hypStr, options);
  const counts = levenshteinCounts(refChars, hypChars);
  const rates = formatErrorRates(counts, refChars.length, hypChars.length);
  return {
    ...rates,
    cer: rates.wer,
  };
}

function rowSourceText(row) {
  if (typeof row === "string") return row;
  return String(row?.text ?? row?.en ?? row?.sourceText ?? "").trim();
}

function rowTargetText(row) {
  if (!row || typeof row !== "object") return "";
  if (typeof row.translation?.text === "string") return row.translation.text.trim();
  if (typeof row.zh === "string") return row.zh.trim();
  if (typeof row.target === "string") return row.target.trim();
  return "";
}

function rowTargetLang(row, fallback = "zh") {
  return String(row?.tl ?? row?.targetLang ?? fallback);
}

/**
 * Compute translation truncation & runaway statistics across caption rows or utterances.
 * Reuses `evaluateTranslationGuard` from `translation-guard-v2.mjs`.
 * @param {readonly any[]} rows
 * @param {{ targetLang?: string, requireTranslation?: boolean }} [options]
 */
export function computeTranslationTruncation(rows, { targetLang = "zh", requireTranslation = true } = {}) {
  const items = Array.isArray(rows) ? rows : [];
  let evaluatedRows = 0;
  let truncatedCount = 0;
  let runawayCount = 0;
  let missingCount = 0;
  let incompleteStatusCount = 0;
  const details = [];

  for (let i = 0; i < items.length; i++) {
    const row = items[i];
    const src = rowSourceText(row);
    if (!src) continue;
    evaluatedRows++;

    const out = rowTargetText(row);
    const tl = rowTargetLang(row, targetLang);
    const status = row?.translation?.status ?? row?.translationStatus;
    const isStatusIncomplete = status === "incomplete" || status === "error";
    if (isStatusIncomplete) incompleteStatusCount++;

    if (!out) {
      missingCount++;
      if (requireTranslation || isStatusIncomplete) {
        truncatedCount++;
        details.push({ index: i, id: row?.id ?? `row_${i + 1}`, reason: "missing", ratio: 0 });
      }
      continue;
    }

    const guard = evaluateTranslationGuard(src, out, tl);
    if (guard.runaway) runawayCount++;
    if (guard.truncated || isStatusIncomplete) {
      truncatedCount++;
      details.push({
        index: i,
        id: row?.id ?? `row_${i + 1}`,
        reason: guard.truncated ? "ratio-truncated" : "status-incomplete",
        ratio: guard.ratio,
      });
    }
  }

  return {
    totalRows: items.length,
    evaluatedRows,
    truncatedCount,
    runawayCount,
    missingCount,
    incompleteStatusCount,
    truncationRate: evaluatedRows > 0 ? truncatedCount / evaluatedRows : 0,
    details,
  };
}

/**
 * Compute fraction of non-empty lines with <= `maxWords` tokens and dangling-end rate.
 * @param {readonly any[]} rows
 * @param {{ maxWords?: number }} [options]
 */
export function computeShortLineRate(rows, { maxWords = 3 } = {}) {
  const items = Array.isArray(rows) ? rows : [];
  let totalLines = 0;
  let shortLines = 0;
  let danglingLines = 0;
  let ellipsisLines = 0;
  const wordCounts = [];

  for (const row of items) {
    const text = rowSourceText(row);
    if (!text) continue;
    totalLines++;
    const tokens = normalizeEvalTokens(text, { stripTags: false });
    const count = tokens.length;
    wordCounts.push(count);
    if (count > 0 && count <= maxWords) shortLines++;
    if (/[…]$|\.{3}$/.test(text.trim())) ellipsisLines++;
    if (endsWithContinuation(text) || /[…]$|\.{3}$/.test(text.trim())) {
      danglingLines++;
    }
  }

  return {
    totalLines,
    shortLines,
    shortLineRate: totalLines > 0 ? shortLines / totalLines : 0,
    danglingLines,
    danglingEndRate: totalLines > 0 ? danglingLines / totalLines : 0,
    ellipsisLines,
    meanWordsPerLine: wordCounts.length
      ? wordCounts.reduce((a, b) => a + b, 0) / wordCounts.length
      : 0,
  };
}

function normalizeTranslationForCompare(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[。！？.!?]+$/g, "")
    .trim();
}

/**
 * Measure adjacent duplicate translation rate across consecutive rows/utterances.
 * Catches both verbatim adjacent duplicates and duplicated translation-lead prefixes.
 * @param {readonly any[]} rows
 * @param {{ minPrefixChars?: number }} [options]
 */
export function computeAdjacentDuplicateRate(rows, { minPrefixChars = 8 } = {}) {
  const items = Array.isArray(rows) ? rows : [];
  if (items.length <= 1) {
    return {
      totalRows: items.length,
      pairsChecked: 0,
      adjacentDuplicates: 0,
      adjacentDuplicateRate: 0,
      duplicateIndices: [],
    };
  }

  let pairsChecked = 0;
  let adjacentDuplicates = 0;
  const duplicateIndices = [];

  for (let i = 1; i < items.length; i++) {
    const prevRaw = typeof items[i - 1] === "string" ? items[i - 1] : rowTargetText(items[i - 1]);
    const currRaw = typeof items[i] === "string" ? items[i] : rowTargetText(items[i]);
    const prev = normalizeTranslationForCompare(prevRaw);
    const curr = normalizeTranslationForCompare(currRaw);
    if (!prev || !curr) continue;

    pairsChecked++;
    const isExactDup = curr === prev;
    const isPrefixDup =
      !isExactDup &&
      prev.length >= minPrefixChars &&
      (curr.startsWith(prev) || (curr.length >= minPrefixChars && prev.startsWith(curr)));

    if (isExactDup || isPrefixDup) {
      adjacentDuplicates++;
      duplicateIndices.push(i);
    }
  }

  return {
    totalRows: items.length,
    pairsChecked,
    adjacentDuplicates,
    adjacentDuplicateRate: pairsChecked > 0 ? adjacentDuplicates / pairsChecked : 0,
    duplicateIndices,
  };
}

function comb2(n) {
  return n >= 2 ? (n * (n - 1)) / 2 : 0;
}

/**
 * Compute Hubert & Arabie Adjusted Rand Index (ARI) between true and predicted cluster labels.
 * @param {readonly (string | number)[]} trueLabels
 * @param {readonly (string | number)[]} predLabels
 * @returns {number}
 */
export function computeAdjustedRandIndex(trueLabels, predLabels) {
  const n = Math.min(trueLabels?.length ?? 0, predLabels?.length ?? 0);
  if (n < 2) return 1.0;

  const rowMap = new Map();
  const colMap = new Map();
  const cellCounts = new Map();
  const rowCounts = [];
  const colCounts = [];

  for (let i = 0; i < n; i++) {
    const rKey = String(trueLabels[i]);
    const cKey = String(predLabels[i]);
    let r = rowMap.get(rKey);
    if (r === undefined) {
      r = rowCounts.length;
      rowMap.set(rKey, r);
      rowCounts.push(0);
    }
    let c = colMap.get(cKey);
    if (c === undefined) {
      c = colCounts.length;
      colMap.set(cKey, c);
      colCounts.push(0);
    }
    rowCounts[r]++;
    colCounts[c]++;
    const cellKey = `${r}\0${c}`;
    cellCounts.set(cellKey, (cellCounts.get(cellKey) ?? 0) + 1);
  }

  let sumComb = 0;
  for (const count of cellCounts.values()) sumComb += comb2(count);
  let sumRow = 0;
  for (const rCount of rowCounts) sumRow += comb2(rCount);
  let sumCol = 0;
  for (const cCount of colCounts) sumCol += comb2(cCount);

  const totalComb = comb2(n);
  const expected = (sumRow * sumCol) / totalComb;
  const maxIndex = 0.5 * (sumRow + sumCol);
  const denom = maxIndex - expected;
  if (Math.abs(denom) <= 1e-12) {
    return Math.abs(sumComb - expected) <= 1e-12 ? 1.0 : 0.0;
  }
  return (sumComb - expected) / denom;
}

function extractPredLabel(item, ignoreMe) {
  if (item === null || item === undefined) return null;
  if (typeof item === "string" || typeof item === "number") {
    const s = String(item).trim();
    if (!s || (ignoreMe && s === "me")) return null;
    return s;
  }
  if (ignoreMe && (item.speaker === "me" || item.speakerRef?.id === "me")) {
    return null;
  }
  const id = item.speakerRef?.id ?? item.spk ?? item.speakerId ?? item.speaker ?? null;
  if (typeof id !== "string" && typeof id !== "number") return null;
  const s = String(id).trim();
  if (!s || (ignoreMe && s === "me")) return null;
  return s;
}

function extractTrueLabel(item) {
  if (!item || typeof item !== "object") return null;
  const val = item.trueSpeaker ?? item.refSpeaker ?? item.speakerTrue ?? null;
  return val !== null && val !== undefined && String(val).trim() ? String(val).trim() : null;
}

function itemDurationSec(item) {
  if (!item || typeof item !== "object") return 1;
  if (Number.isFinite(item.durationSec) && item.durationSec > 0) return item.durationSec;
  if (item.span && Number.isFinite(item.span.end) && Number.isFinite(item.span.start)) {
    return Math.max(0.01, (item.span.end - item.span.start) / 1000);
  }
  if (Number.isFinite(item.at) && Number.isFinite(item.spokenAt) && item.at > item.spokenAt) {
    return (item.at - item.spokenAt) / 1000;
  }
  return 1;
}

/**
 * Compute speaker clustering stats: clusterCount, maxClusterCount, majorClusterCount,
 * ARI (when reference labels are provided), purity, coverage, and switch count.
 * @param {readonly any[]} items
 * @param {{
 *   trueLabels?: readonly (string | number)[],
 *   majorMinShare?: number,
 *   ignoreMe?: boolean,
 * }} [options]
 */
export function computeSpeakerClusterStats(
  items,
  { trueLabels, majorMinShare = 0.05, ignoreMe = true } = {},
) {
  const list = Array.isArray(items) ? items : [];
  /** @type {Map<string, { id: string, count: number, durationSec: number, confirmedCount: number }>} */
  const clusters = new Map();
  let assignedCount = 0;
  let unassignedCount = 0;
  let totalDurationSec = 0;
  let switchCount = 0;
  let prevId = null;

  const pairTrue = [];
  const pairPred = [];

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const pred = extractPredLabel(item, ignoreMe);
    if (!pred) {
      if (!(ignoreMe && (item?.speaker === "me" || item?.speakerRef?.id === "me"))) {
        unassignedCount++;
      }
      continue;
    }

    assignedCount++;
    const dur = itemDurationSec(item);
    totalDurationSec += dur;
    if (prevId !== null && prevId !== pred) switchCount++;
    prevId = pred;

    let entry = clusters.get(pred);
    if (!entry) {
      entry = { id: pred, count: 0, durationSec: 0, confirmedCount: 0 };
      clusters.set(pred, entry);
    }
    entry.count += 1;
    entry.durationSec += dur;
    if (item?.speakerRef?.confirmed === true) entry.confirmedCount += 1;

    const tVal = Array.isArray(trueLabels) ? trueLabels[i] : extractTrueLabel(item);
    if (tVal !== null && tVal !== undefined && String(tVal).trim() !== "") {
      pairTrue.push(String(tVal).trim());
      pairPred.push(pred);
    }
  }

  const clusterList = [...clusters.values()].sort((a, b) => b.count - a.count || b.durationSec - a.durationSec);
  const clusterCount = clusterList.length;
  const maxClusterCount = clusterCount;
  const confirmedClusterCount = clusterList.filter((c) => c.confirmedCount > 0).length;

  let majorClusterCount = 0;
  const majorClusterIds = [];
  const clusterSizes = {};

  for (const c of clusterList) {
    const countShare = assignedCount > 0 ? c.count / assignedCount : 0;
    const durShare = totalDurationSec > 0 ? c.durationSec / totalDurationSec : 0;
    const share = Math.max(countShare, durShare);
    const isMajor =
      share >= majorMinShare &&
      (assignedCount < 8 || c.count >= 2 || share >= 0.1);
    if (isMajor) {
      majorClusterCount++;
      majorClusterIds.push(c.id);
    }
    clusterSizes[c.id] = {
      count: c.count,
      durationSec: +c.durationSec.toFixed(3),
      share: +countShare.toFixed(4),
      major: isMajor,
      confirmed: c.confirmedCount > 0,
    };
  }

  let ari = null;
  let purity = null;
  let coverage = null;
  if (pairTrue.length > 0) {
    ari = computeAdjustedRandIndex(pairTrue, pairPred);
    const byPred = new Map();
    const byTrue = new Map();
    for (let i = 0; i < pairTrue.length; i++) {
      const t = pairTrue[i];
      const p = pairPred[i];
      if (!byPred.has(p)) byPred.set(p, new Map());
      if (!byTrue.has(t)) byTrue.set(t, new Map());
      byPred.get(p).set(t, (byPred.get(p).get(t) ?? 0) + 1);
      byTrue.get(t).set(p, (byTrue.get(t).get(p) ?? 0) + 1);
    }
    let purityHits = 0;
    for (const counts of byPred.values()) {
      purityHits += Math.max(...counts.values());
    }
    let covHits = 0;
    for (const counts of byTrue.values()) {
      covHits += Math.max(...counts.values());
    }
    purity = purityHits / pairTrue.length;
    coverage = covHits / pairTrue.length;
  }

  return {
    assignedCount,
    unassignedCount,
    clusterCount,
    maxClusterCount,
    majorClusterCount,
    majorClusterIds,
    confirmedClusterCount,
    largestClusterSize: clusterList[0]?.count ?? 0,
    largestClusterShare: assignedCount > 0 && clusterList[0] ? clusterList[0].count / assignedCount : 0,
    switchCount,
    ari,
    purity,
    coverage,
    clusterSizes,
  };
}

function collectStrings(input, out = []) {
  if (input === null || input === undefined) return out;
  if (typeof input === "string") {
    if (input.trim()) out.push(input);
    return out;
  }
  if (Array.isArray(input)) {
    for (const item of input) collectStrings(item, out);
    return out;
  }
  if (typeof input === "object") {
    for (const value of Object.values(input)) collectStrings(value, out);
  }
  return out;
}

/**
 * Count internal voiceprint / speaker code leaks (e.g. `THEM-[A-H]`, `说话人 [A-H]`, `SPEAKER-[A-H]`)
 * across downstream outputs (memory chunks, checkpoints, minutes, QA prompts).
 * @param {unknown} input
 * @param {{ includeClusterTokens?: boolean }} [options]
 */
export function countSpeakerLabelLeaks(input, { includeClusterTokens = true } = {}) {
  const texts = collectStrings(input);
  const counts = {};
  const matches = [];
  let totalLeaks = 0;

  const activeEntries = Object.entries(LEAK_PATTERNS).filter(([key]) =>
    includeClusterTokens ? true : !key.endsWith("Cluster"),
  );

  for (const [name] of activeEntries) counts[name] = 0;

  for (let i = 0; i < texts.length; i++) {
    const text = texts[i];
    for (const [name, template] of activeEntries) {
      const re = new RegExp(template.source, template.flags);
      for (const m of text.matchAll(re)) {
        counts[name]++;
        totalLeaks++;
        if (matches.length < 50) {
          matches.push({ pattern: name, token: m[0], textIndex: i });
        }
      }
    }
  }

  return {
    totalLeaks,
    counts,
    matches,
  };
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compileTermRegex(entry) {
  const forms = [];
  const rawList = [
    entry.term,
    ...(Array.isArray(entry.aliases) ? entry.aliases : []),
    ...(Array.isArray(entry.patterns) ? entry.patterns : []),
  ];
  for (const item of rawList) {
    if (typeof item !== "string" || !item.trim()) continue;
    const clean = item.trim();
    if (Array.isArray(entry.patterns) && entry.patterns.includes(item)) {
      forms.push(clean);
    } else if (CJK_CHAR_RE.test(clean)) {
      forms.push(escapeRegex(clean));
    } else {
      forms.push(`(?<![\\p{L}\\p{N}])${escapeRegex(clean).replace(/\\ /g, "\\s+")}(?![\\p{L}\\p{N}])`);
    }
  }
  if (!forms.length) return null;
  return new RegExp(forms.join("|"), "giu");
}

/**
 * Compute domain terminology micro and macro recall against reference transcript(s).
 * @param {readonly ({ term: string, aliases?: string[], patterns?: string[] } | string)[]} glossary
 * @param {string | readonly string[]} refInput
 * @param {string | readonly string[]} hypInput
 */
export function computeTermRecall(glossary, refInput, hypInput) {
  const entries = (Array.isArray(glossary) ? glossary : [])
    .map((item) => (typeof item === "string" ? { term: item } : item))
    .filter((item) => item && typeof item.term === "string" && item.term.trim());

  const refTexts = Array.isArray(refInput) ? refInput.map(String) : [String(refInput ?? "")];
  const hypTexts = Array.isArray(hypInput) ? hypInput.map(String) : [String(hypInput ?? "")];
  const paired = Array.isArray(refInput) && Array.isArray(hypInput) && refTexts.length === hypTexts.length;
  const fullRef = stripReferenceTags(refTexts.join(" "));
  const fullHyp = hypTexts.join(" ");

  const perTerm = [];
  let totalRefMentions = 0;
  let totalHypHits = 0;

  for (const entry of entries) {
    const rx = compileTermRegex(entry);
    if (!rx) continue;

    let refMentions = 0;
    let hypHits = 0;

    if (paired) {
      for (let i = 0; i < refTexts.length; i++) {
        const rCount = stripReferenceTags(refTexts[i]).match(new RegExp(rx.source, rx.flags))?.length ?? 0;
        if (rCount === 0) continue;
        const hCount = hypTexts[i].match(new RegExp(rx.source, rx.flags))?.length ?? 0;
        refMentions += rCount;
        hypHits += Math.min(rCount, hCount);
      }
    } else {
      refMentions = fullRef.match(new RegExp(rx.source, rx.flags))?.length ?? 0;
      if (refMentions > 0) {
        const hCount = fullHyp.match(new RegExp(rx.source, rx.flags))?.length ?? 0;
        hypHits = Math.min(refMentions, hCount);
      }
    }

    if (refMentions > 0) {
      totalRefMentions += refMentions;
      totalHypHits += hypHits;
      perTerm.push({
        term: entry.term,
        refMentions,
        hypHits,
        recall: hypHits / refMentions,
      });
    }
  }

  const macroRecall = perTerm.length
    ? perTerm.reduce((sum, t) => sum + t.recall, 0) / perTerm.length
    : null;
  const microRecall = totalRefMentions > 0 ? totalHypHits / totalRefMentions : null;

  return {
    termsConfigured: entries.length,
    termsEvaluated: perTerm.length,
    totalRefMentions,
    totalHypHits,
    microRecall,
    macroRecall,
    perTerm,
  };
}

/**
 * Compute summary distribution percentiles (`min`, `p50`, `p75`, `p90`, `p95`, `max`, `mean`).
 * @param {readonly number[]} values
 */
export function computePercentiles(values) {
  const nums = (Array.isArray(values) ? values : [])
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (nums.length === 0) {
    return { count: 0, min: null, p50: null, p75: null, p90: null, p95: null, max: null, mean: null };
  }
  const atPct = (p) => {
    if (nums.length === 1) return nums[0];
    const idx = (nums.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return nums[lo];
    return nums[lo] + (nums[hi] - nums[lo]) * (idx - lo);
  };
  const sum = nums.reduce((a, b) => a + b, 0);
  return {
    count: nums.length,
    min: nums[0],
    p50: atPct(0.5),
    p75: atPct(0.75),
    p90: atPct(0.9),
    p95: atPct(0.95),
    max: nums[nums.length - 1],
    mean: sum / nums.length,
  };
}

/**
 * Compute upload amplification ratio (`audioMsSent / wallDurationMs` and vs gated speech).
 * @param {number} audioMsSent
 * @param {number} wallDurationMs
 * @param {number} [gatedSpeechMs]
 */
export function computeUploadRatio(audioMsSent, wallDurationMs, gatedSpeechMs = 0) {
  const sent = Number.isFinite(audioMsSent) && audioMsSent > 0 ? audioMsSent : 0;
  const wall = Number.isFinite(wallDurationMs) && wallDurationMs > 0 ? wallDurationMs : 0;
  const speech = Number.isFinite(gatedSpeechMs) && gatedSpeechMs > 0 ? gatedSpeechMs : 0;
  return {
    audioMsSent: sent,
    wallDurationMs: wall,
    gatedSpeechMs: speech,
    uploadRatio: wall > 0 ? sent / wall : sent > 0 ? Infinity : 0,
    uploadRatioVsSpeech: speech > 0 ? sent / speech : wall > 0 ? sent / wall : 0,
  };
}
