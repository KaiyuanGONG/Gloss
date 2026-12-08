// Guards against noise-induced foreign-script hallucinations in auto-detect mode,
// and computes candidate language hints from stable recent speech + user settings.
import { ENGLISH_FRENCH, isLang } from "./languages.mjs";

const SCRIPT_PATTERNS = {
  latin: /\p{Script=Latin}/gu,
  han: /\p{Script=Han}/gu,
  kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu,
  hangul: /\p{Script=Hangul}/gu,
  cyrillic: /\p{Script=Cyrillic}/gu,
  arabic: /\p{Script=Arabic}/gu,
  thai: /\p{Script=Thai}/gu,
  hebrew: /\p{Script=Hebrew}/gu,
  devanagari: /\p{Script=Devanagari}/gu,
  greek: /\p{Script=Greek}/gu,
  armenian: /\p{Script=Armenian}/gu,
  georgian: /\p{Script=Georgian}/gu,
  bengali: /\p{Script=Bengali}/gu,
  tamil: /\p{Script=Tamil}/gu,
  telugu: /\p{Script=Telugu}/gu,
  khmer: /\p{Script=Khmer}/gu,
  myanmar: /\p{Script=Myanmar}/gu,
  ethiopic: /\p{Script=Ethiopic}/gu,
};

const LANG_SCRIPTS = {
  en: ["latin"],
  fr: ["latin"],
  de: ["latin"],
  es: ["latin"],
  it: ["latin"],
  pt: ["latin"],
  nl: ["latin"],
  [ENGLISH_FRENCH]: ["latin"],
  zh: ["han"],
  ja: ["kana", "han"],
  ko: ["hangul"],
  ru: ["cyrillic"],
};

/**
 * Counts letters per named Unicode script, bucketing any unmatched `\p{L}` under `"other"`.
 * @param {string} text
 * @returns {{ counts: Record<string, number>, total: number }}
 */
export function scriptCounts(text) {
  /** @type {Record<string, number>} */
  const counts = {};
  if (typeof text !== "string" || !text) return { counts, total: 0 };
  const total = (text.match(/\p{L}/gu) || []).length;
  if (!total) return { counts, total: 0 };
  let matched = 0;
  for (const [script, pattern] of Object.entries(SCRIPT_PATTERNS)) {
    const count = (text.match(pattern) || []).length;
    if (count > 0) {
      counts[script] = count;
      matched += count;
    }
  }
  if (total > matched) counts.other = total - matched;
  return { counts, total };
}

/**
 * Returns the dominant Unicode script key for `text`, or `null` when it has no letters.
 * @param {string} text
 * @returns {string | null}
 */
export function dominantScript(text) {
  const { counts, total } = scriptCounts(text);
  if (!total) return null;
  if ((counts.kana ?? 0) > 0) return "kana";
  if ((counts.han ?? 0) > 0 && (counts.latin ?? 0) > 0 && counts.han >= 2 && counts.han * 4 >= counts.latin) {
    return "han";
  }
  let best = null;
  let bestCount = 0;
  for (const [script, count] of Object.entries(counts)) {
    if (count > bestCount) {
      best = script;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Extracts stable concrete languages seen in recent utterances.
 * @param {readonly { lang?: string }[]} utterances
 * @param {{ minCount?: number, window?: number, max?: number }} [options]
 * @returns {string[]}
 */
export function recentStableLanguages(utterances, { minCount = 2, window = 20, max = 4 } = {}) {
  if (!Array.isArray(utterances) || !utterances.length) return [];
  /** @type {Map<string, { count: number, lastIndex: number }>} */
  const stats = new Map();
  const slice = utterances.slice(-window);
  for (let i = 0; i < slice.length; i++) {
    const code = slice[i]?.lang;
    if (typeof code !== "string" || !isLang(code)) continue;
    const prev = stats.get(code);
    stats.set(code, { count: (prev?.count ?? 0) + 1, lastIndex: i });
  }
  return [...stats.entries()]
    .filter(([, entry]) => entry.count >= minCount)
    .sort((a, b) => b[1].count - a[1].count || b[1].lastIndex - a[1].lastIndex)
    .slice(0, max)
    .map(([code]) => code);
}

/**
 * Builds candidate language hints (`languages[]`) for auto-detection STT.
 * Returns `[]` when fewer than 2 candidates exist so single-language STT models
 * never get locked to a single target language in `"auto"` mode.
 * @param {{ recentLanguages?: unknown, understood?: unknown, targetLang?: unknown, max?: number }} [options]
 * @returns {string[]}
 */
export function autoLanguageHints({ recentLanguages, understood, targetLang, max = 4 } = {}) {
  const limit = Math.max(0, Math.min(4, max));
  const seen = new Set();
  /** @type {string[]} */
  const list = [];
  const push = (code) => {
    if (typeof code !== "string" || !isLang(code) || seen.has(code) || list.length >= limit) return;
    seen.add(code);
    list.push(code);
  };
  if (Array.isArray(recentLanguages)) recentLanguages.forEach(push);
  if (Array.isArray(understood)) understood.forEach(push);
  push(targetLang);
  return list.length >= 2 ? list : [];
}

/** @param {Set<string>} set @param {unknown} lang */
function addLangScripts(set, lang) {
  if (typeof lang !== "string") return;
  const scripts = LANG_SCRIPTS[lang];
  if (scripts) for (const script of scripts) set.add(script);
}

/**
 * Drops short (<1.2s) clips recognized in an unexpected foreign script once the
 * meeting has established a stable primary script streak.
 * @param {{
 *   text?: string,
 *   durationSec?: number,
 *   utterances?: readonly { lang?: string, en?: string, text?: string }[],
 *   meetingLang?: string,
 *   targetLang?: string,
 *   understood?: readonly string[],
 *   minStableRows?: number,
 *   maxDurationSec?: number,
 * }} [options]
 * @returns {boolean}
 */
export function shouldDropForeignScriptClip({
  text,
  durationSec,
  utterances = [],
  meetingLang = "auto",
  targetLang,
  understood = [],
  minStableRows = 3,
  maxDurationSec = 1.2,
} = {}) {
  if (!text || typeof text !== "string") return false;
  if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0 || durationSec >= maxDurationSec) {
    return false;
  }
  const { counts, total } = scriptCounts(text);
  if (!total) return false;

  /** @type {Set<string>} */
  const configScripts = new Set();
  addLangScripts(configScripts, targetLang);
  if (Array.isArray(understood)) {
    for (const code of understood) addLangScripts(configScripts, code);
  }
  if (meetingLang && meetingLang !== "auto") addLangScripts(configScripts, meetingLang);

  /** @type {Set<string>} */
  const allowedScripts = new Set(configScripts);
  /** @type {string[]} */
  const historyScripts = [];

  if (Array.isArray(utterances)) {
    for (const row of utterances) {
      if (isLang(row?.lang)) addLangScripts(allowedScripts, row.lang);
      const sample = row?.en ?? row?.text ?? "";
      const dom = dominantScript(sample);
      if (!dom) continue;
      allowedScripts.add(dom);
      historyScripts.push(dom);
      if (dom === "kana") allowedScripts.add("han");
      const sampleCounts = scriptCounts(sample).counts;
      for (const [script, count] of Object.entries(sampleCounts)) {
        if (count >= 2) allowedScripts.add(script);
      }
    }
  }

  if (historyScripts.length < minStableRows) return false;
  const tail = historyScripts.slice(-minStableRows);
  const sameStreak = tail.every((s) => s === tail[0]);
  const knownStreak = configScripts.size > 0 && tail.every((s) => configScripts.has(s));
  if (!sameStreak && !knownStreak) return false;

  let allowedLetters = 0;
  for (const script of allowedScripts) {
    allowedLetters += counts[script] ?? 0;
  }
  return allowedLetters === 0;
}
