// Gloss v1.2.0 — Language-aware speech filler filter (Track 3).
// Pure JS (browser + server safe): zero `node:` imports.
// Only modifies display/translation text; never mutates `SpeechSegment.text`.

/** @typedef {import("./contracts.ts").SpeechSegment} SpeechSegment */

const LATIN_PATTERNS = {
  fr: ["e+u+h+m?", "hein", "h+u+m+", "h+m+", "m+m+", "m+h+m+", "bah", "u+h+m?", "u+m+"],
  en: ["u+h+m?", "u+m+", "e+r+m+", "h+m+", "m+m+"],
  de: ["ä+h+m?", "h+m+", "m+m+", "u+h+m?", "u+m+"],
  es: ["e+h+m?", "e+m+", "h+u+m+", "h+m+", "m+m+"],
  it: ["e+h+m?", "e+h+m", "h+u+m+", "h+m+", "m+m+"],
  pt: ["h+m+", "h+u+m+", "e+h+m+", "u+h+m+"], // Never include "um" (Portuguese for "one/a").
  nl: ["u+h+m?", "e+h+m?", "h+m+", "m+m+"],
};

const CJK_FILLERS = {
  zh: ["呃+"],
  ja: ["えー+と?", "えっと+", "あのー+", "うー+ん"],
  ko: ["음+"],
};

function resolveLangList(lang) {
  if (Array.isArray(lang)) {
    const out = [];
    for (const item of lang) {
      if (typeof item === "string" && item.trim()) out.push(item.trim().toLowerCase());
    }
    return out.length ? out : ["auto"];
  }
  if (typeof lang !== "string" || !lang.trim()) return ["auto"];
  const code = lang.trim().toLowerCase();
  if (code === "en-fr") return ["en", "fr"];
  return [code];
}

function buildLatinRegex(langs) {
  const parts = new Set();
  const useAll = langs.includes("auto");
  const keys = useAll ? Object.keys(LATIN_PATTERNS) : langs;
  for (const key of keys) {
    const list = LATIN_PATTERNS[key];
    if (list) for (const item of list) parts.add(item);
  }
  if (parts.size === 0) {
    for (const item of LATIN_PATTERNS.en) parts.add(item);
  }
  const alt = [...parts].join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}'’\\-])(?:${alt})(?![\\p{L}\\p{N}'’\\-])`, "giu");
}

function buildCjkRegex(langs) {
  const parts = new Set();
  const useAll = langs.includes("auto");
  const keys = useAll ? Object.keys(CJK_FILLERS) : langs;
  for (const key of keys) {
    const list = CJK_FILLERS[key];
    if (list) for (const item of list) parts.add(item);
  }
  if (parts.size === 0) return null;
  const alt = [...parts].join("|");
  return new RegExp(`(?<=^|[\\s\\p{P}])(?:${alt})(?=$|[\\s\\p{P}])|^(?:${alt})`, "gu");
}

function isProtectedMatch(text, match, index, hasLowercase) {
  // Never strip unit abbreviations after numbers (e.g. "5 mm", "3.5mm").
  const before = text.slice(0, index);
  if (/^\s*mm$/i.test(match) && /\d\s*$/.test(before)) return true;

  // Never strip uppercase 2-letter acronyms (e.g. "MM", "UM", "HM") inside mixed-case speech.
  if (
    hasLowercase &&
    match.length <= 2 &&
    match === match.toUpperCase() &&
    match !== match.toLowerCase()
  ) {
    return true;
  }
  return false;
}

function cleanPunctuationAndCase(original, stripped) {
  let out = stripped;

  // Collapse repeated spaces/tabs left by removed tokens.
  out = out.replace(/[ \t]{2,}/g, " ");

  // Remove stray spaces before punctuation.
  out = out.replace(/\s+([,.;:!?，。；：！？…])/g, "$1");

  // Collapse multiple commas/ellipses created when comma-bounded fillers are removed.
  out = out.replace(/,\s*(?:,\s*)+/g, ", ");
  out = out.replace(/，\s*(?:，\s*)+/g, "，");

  // Remove comma directly before sentence-ending punctuation (", ." -> ".").
  out = out.replace(/[,，]\s*([.!?。！？…]+)/g, "$1");

  // Remove leading punctuation/separators left behind when a leading filler was dropped.
  out = out.replace(/^[\s,.;:!?，。；：！？…\-–—]+/, "");

  // Remove stray comma/semicolon right after a sentence break ("Oui. , merci." -> "Oui. Merci.").
  out = out.replace(/([.!?。！？]\s*)[,，;；:：\-–—]+\s*/g, "$1");

  // Remove trailing orphan commas/dashes.
  out = out.replace(/[\s,，;；:：\-–—]+$/g, "");

  out = out.trim();
  if (!out || /^[\s\p{P}\p{S}]+$/u.test(out)) return "";

  // Re-capitalize sentence starts if original started uppercase.
  if (/^\p{Lu}/u.test(original.trim()) && /^\p{Ll}/u.test(out)) {
    out = out[0].toUpperCase() + out.slice(1);
  }
  out = out.replace(/([.!?]\s+)(\p{Ll})/gu, (_, prefix, ch) => prefix + ch.toUpperCase());

  return out;
}

/**
 * Remove hesitation fillers for display & translation according to `lang`.
 * Returns cleaned text (never mutates inputs).
 * @param {string} text
 * @param {string | readonly string[]} [lang]
 * @param {{ enabled?: boolean }} [options]
 * @returns {string}
 */
export function stripFillers(text, lang = "auto", options = {}) {
  if (typeof text !== "string") return "";
  if (options?.enabled === false) return text.trim();
  const trimmed = text.trim();
  if (!trimmed) return "";

  const langs = resolveLangList(lang);
  const hasLowercase = /\p{Ll}/u.test(trimmed);

  let working = trimmed;

  const latinRe = buildLatinRegex(langs);
  working = working.replace(latinRe, (match, offset) =>
    isProtectedMatch(working, match, offset, hasLowercase) ? match : "",
  );

  const cjkRe = buildCjkRegex(langs);
  if (cjkRe) {
    working = working.replace(cjkRe, "");
  }

  return cleanPunctuationAndCase(trimmed, working);
}

/**
 * Compute display/translation text for a segment without mutating `segment.text`.
 * @param {Pick<SpeechSegment, "text" | "language"> | { text: string, language?: string }} segment
 * @param {{ lang?: string | readonly string[], enabled?: boolean } | string} [options]
 * @returns {{ displayText: string, rawText: string, changed: boolean }}
 */
export function filterSegmentDisplayText(segment, options = {}) {
  const rawText = typeof segment?.text === "string" ? segment.text : "";
  const opts = typeof options === "string" ? { lang: options } : (options ?? {});
  const lang = opts.lang ?? segment?.language ?? "auto";
  const displayText = stripFillers(rawText, lang, { enabled: opts.enabled });
  return {
    displayText,
    rawText,
    changed: displayText !== rawText.trim(),
  };
}
