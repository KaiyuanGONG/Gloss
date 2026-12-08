// Gloss v1.2.0 — v2 translation truncation & runaway guard (browser + server safe).

import { cjkShare } from "../languages.mjs";
import { isRunawayTranslation, translationLimit } from "../translation-guard.mjs";

export { isRunawayTranslation, translationLimit };

export const ZH_TRUNCATION_MIN_WORDS = 10;
export const ZH_TRUNCATION_MIN_RATIO = 0.9;

const EN_WORD_RE = /\p{Script=Latin}+(?:['’]\p{Script=Latin}+)*/gu;
const ZH_CHAR_RE = /\p{Script=Han}/gu;

/** @param {string} [target] */
export function isZhTarget(target = "zh") {
  return /^zh(?:[-_]|$)/i.test(String(target ?? ""));
}

/** @param {string} text */
export function countEnglishWords(text) {
  return String(text ?? "").match(EN_WORD_RE)?.length ?? 0;
}

/** @param {string} text */
export function countZhChars(text) {
  return String(text ?? "").match(ZH_CHAR_RE)?.length ?? 0;
}

/**
 * Computes output-to-source ratio (`zhChars / enWords` for zh targets with
 * English source words; compact character ratio otherwise).
 * @param {string} src
 * @param {string} out
 * @param {string} [target]
 */
export function translationRatio(src, out, target = "zh") {
  const srcText = String(src ?? "");
  const outText = String(out ?? "");
  if (isZhTarget(target)) {
    const enWords = countEnglishWords(srcText);
    if (enWords > 0) return countZhChars(outText) / enWords;
  }
  const srcCompactLen = Math.max(1, srcText.replace(/\s/g, "").length);
  return outText.replace(/\s/g, "").length / srcCompactLen;
}

/**
 * Flags truncated translations. For en->zh, outputs with `zhChars / enWords < 0.9`
 * when `enWords >= 10` (and source is predominantly non-CJK) are truncated.
 * Empty output for a non-empty source is always truncated.
 * @param {string} src
 * @param {string} out
 * @param {string} [target]
 */
export function isTruncatedTranslation(src, out, target = "zh") {
  const srcTrim = String(src ?? "").trim();
  const outTrim = String(out ?? "").trim();
  if (!srcTrim) return false;
  if (!outTrim) return true;
  if (isZhTarget(target)) {
    const enWords = countEnglishWords(srcTrim);
    if (enWords >= ZH_TRUNCATION_MIN_WORDS && cjkShare(srcTrim) < 0.5) {
      return countZhChars(outTrim) / enWords < ZH_TRUNCATION_MIN_RATIO;
    }
  }
  return false;
}

/**
 * Evaluates both truncation and runaway expansion guards on a translated sentence.
 * @param {string} src
 * @param {string} out
 * @param {string} [target]
 */
export function evaluateTranslationGuard(src, out, target = "zh") {
  const srcText = String(src ?? "");
  const outText = String(out ?? "");
  const truncated = isTruncatedTranslation(srcText, outText, target);
  const runaway = isRunawayTranslation(srcText, outText, target);
  const enWords = countEnglishWords(srcText);
  const zhChars = countZhChars(outText);
  const ratio = translationRatio(srcText, outText, target);
  return {
    ok: !truncated && !runaway,
    truncated,
    runaway,
    ratio,
    enWords,
    zhChars,
  };
}
