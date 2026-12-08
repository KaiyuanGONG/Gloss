// Gloss v1.2.0 — Hallucination guard (Track 3).
// Pure JS (browser + server safe): zero `node:` imports.
// Combines:
// 1. All-mode foreign-script filtering (reusing `src/lib/speech-script-guard.mjs`)
// 2. Repetition loop detection (e.g. phrase repeated >= 3 consecutive times)
// 3. Short-segment hallucination blacklist (media/subtitle/non-speech noise)

import { ENGLISH_FRENCH, isLang } from "../languages.mjs";
import { dominantScript, scriptCounts, shouldDropForeignScriptClip } from "../speech-script-guard.mjs";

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

const BACKCHANNEL_WORDS = new Set([
  "yes", "no", "ok", "okay", "yeah", "yep", "nope", "wait", "ha",
  "oui", "non", "bon", "bien",
  "ja", "nein",
  "sí", "si",
  "好", "对", "是", "行", "嗯",
]);

const NON_SPEECH_TAGS = /^(?:\[(?:music|applause|laughter|silence|blank_audio|inaudible|noise|crosstalk|musique|applaudissements|rire|silence|音乐|掌声|笑声|静音)\]|\((?:music|applause|laughter|silence|inaudible|noise|musique|applaudissements|音乐|掌声)\)|[♪♫♬]+)$/iu;

const SHORT_HALLUCINATION_PATTERNS = [
  /^thank you for watching$/i,
  /^thanks for watching$/i,
  /^thank you very much for watching$/i,
  /^thank you for listening$/i,
  /^thanks for listening$/i,
  /^please subscribe(?: to (?:my|our|the) channel)?$/i,
  /^like and subscribe$/i,
  /^subscribe to (?:my|our|the) channel$/i,
  /^subtitles? (?:by|created by|made by) .+$/i,
  /^captions? (?:by|provided by) .+$/i,
  /^transcribed by .+$/i,
  /^amara org(?: community)?$/i,
  /^subtitles? by the amara org community$/i,
  /^all rights reserved$/i,
  /^merci d'avoir regardé(?: cette vidéo)?$/i,
  /^merci d'avoir écouté$/i,
  /^abonnez[- ]vous(?: à (?:ma|notre|la) chaîne)?$/i,
  /^n'oubliez pas de vous abonner$/i,
  /^sous[- ]titr(?:es?|age) (?:réalisés?|faits?) par .+$/i,
  /^sous[- ]titres amara org$/i,
  /^感谢观看$/,
  /^谢谢观看$/,
  /^感谢收看$/,
  /^谢谢收看$/,
  /^请不吝点赞.*$/,
  /^点赞投币收藏.*$/,
  /^一键三连.*$/,
  /^欢迎订阅.*$/,
  /^订阅我的频道.*$/,
  /^字幕由.+提供$/,
  /^字幕制作.+$/,
  /^ご視聴ありがとうございました$/,
  /^ご視聴ありがとうございます$/,
  /^チャンネル登録お願いします$/,
  /^시청해 주셔서 감사합니다$/,
  /^구독과 좋아요.*$/,
  /^mbc 뉴스.*$/i,
  /^kbs 뉴스.*$/i,
];

function addScriptsForLang(set, code) {
  if (typeof code !== "string") return;
  const normalized = code.trim().toLowerCase();
  const scripts = LANG_SCRIPTS[normalized];
  if (scripts) for (const s of scripts) set.add(s);
}

function normalizePhrase(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/(?:^|\s)'+|'+(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Foreign-script hallucination filter enabled across ALL meeting modes
 * (`"auto"` as well as explicit `"fr"`, `"en"`, `"en-fr"`, `"zh"`, or `languages[]`).
 * @param {{
 *   text?: string,
 *   durationSec?: number,
 *   utterances?: readonly { lang?: string, en?: string, text?: string }[],
 *   meetingLang?: string,
 *   languages?: readonly string[],
 *   targetLang?: string,
 *   understood?: readonly string[],
 *   minStableRows?: number,
 *   maxDurationSec?: number,
 * }} [options]
 * @returns {boolean}
 */
export function isForeignScriptHallucination({
  text,
  durationSec,
  utterances = [],
  meetingLang = "auto",
  languages = [],
  targetLang,
  understood = [],
  minStableRows = 3,
  maxDurationSec = 1.2,
} = {}) {
  if (!text || typeof text !== "string") return false;
  if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0 || durationSec >= maxDurationSec) {
    return false;
  }

  // First check the canonical auto-mode / established-streak guard.
  if (shouldDropForeignScriptClip({
    text,
    durationSec,
    utterances,
    meetingLang,
    targetLang,
    understood,
    minStableRows,
    maxDurationSec,
  })) {
    return true;
  }

  // In explicit modes (non-"auto" or explicit concrete languages[]), enforce immediately
  // from the very first utterance without waiting for 3 history rows.
  const explicitLangs = Array.isArray(languages)
    ? languages.filter((c) => typeof c === "string" && c !== "auto" && (c === ENGLISH_FRENCH || isLang(c)))
    : [];
  const isExplicitMode = (meetingLang && meetingLang !== "auto") || explicitLangs.length > 0;
  if (!isExplicitMode) return false;

  const { counts, total } = scriptCounts(text);
  if (!total) return false;

  /** @type {Set<string>} */
  const allowedScripts = new Set();
  if (meetingLang && meetingLang !== "auto") addScriptsForLang(allowedScripts, meetingLang);
  for (const code of explicitLangs) addScriptsForLang(allowedScripts, code);
  addScriptsForLang(allowedScripts, targetLang);
  if (Array.isArray(understood)) {
    for (const code of understood) addScriptsForLang(allowedScripts, code);
  }
  if (allowedScripts.size === 0) return false;

  // Preserve scripts already genuinely observed in prior accepted utterances.
  if (Array.isArray(utterances)) {
    for (const row of utterances) {
      if (isLang(row?.lang)) addScriptsForLang(allowedScripts, row.lang);
      const sample = row?.en ?? row?.text ?? "";
      const dom = dominantScript(sample);
      if (dom) {
        allowedScripts.add(dom);
        if (dom === "kana") allowedScripts.add("han");
      }
      const sampleCounts = scriptCounts(sample).counts;
      for (const [script, count] of Object.entries(sampleCounts)) {
        if (count >= 2) allowedScripts.add(script);
      }
    }
  }

  let allowedLetters = 0;
  for (const script of allowedScripts) {
    allowedLetters += counts[script] ?? 0;
  }
  return allowedLetters === 0;
}

/**
 * Detect phrase or word repetition loops (e.g. a phrase repeating >= 3 consecutive times).
 * Preserves natural short backchannels like "No, no, no, let's check."
 * @param {string} text
 * @param {{ minRepeats?: number }} [options]
 * @returns {boolean}
 */
export function isRepetitionLoop(text, { minRepeats = 3 } = {}) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const threshold = Math.max(2, minRepeats);

  // 1. Clause/sentence level repeats (split on sentence/comma boundaries).
  const clauses = trimmed
    .split(/[.!?。！？,，;；\r\n]+/)
    .map(normalizePhrase)
    .filter((c) => c.length >= 2);
  if (clauses.length >= threshold) {
    let run = 1;
    for (let i = 1; i < clauses.length; i++) {
      if (clauses[i] === clauses[i - 1]) {
        run++;
        if (run >= threshold) {
          // Allow 3 short backchannels followed by real speech ("No, no, no, wait a minute").
          const isBackchannel = BACKCHANNEL_WORDS.has(clauses[i]) && clauses.length > run;
          if (!isBackchannel || run >= 5) return true;
        }
      } else {
        run = 1;
      }
    }
  }

  // 2. Word n-gram repeats (for spaced scripts).
  const words = (trimmed.toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || []);
  const maxN = Math.min(12, Math.floor(words.length / threshold));
  for (let n = 1; n <= maxN; n++) {
    for (let i = 0; i <= words.length - n * threshold; i++) {
      let matches = true;
      for (let rep = 1; rep < threshold && matches; rep++) {
        const base = i + rep * n;
        for (let k = 0; k < n; k++) {
          if (words[i + k] !== words[base + k]) {
            matches = false;
            break;
          }
        }
      }
      if (!matches) continue;
      if (n >= 2) return true;

      // Single-word repeats: count full consecutive run length.
      let run = threshold;
      while (i + run < words.length && words[i + run] === words[i]) run++;
      const word = words[i];
      const coverage = run / words.length;
      if (BACKCHANNEL_WORDS.has(word)) {
        if (run >= 5 || coverage >= 0.9) return true;
      } else if (run >= 4 || (run >= threshold && coverage >= 0.6)) {
        return true;
      }
    }
  }

  // 3. CJK character-run repetition (no whitespace between words).
  const compactCjk = trimmed.replace(/[\s\p{P}\p{S}]+/gu, "");
  if (
    compactCjk.length >= threshold * 2 &&
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(compactCjk)
  ) {
    const maxLen = Math.min(20, Math.floor(compactCjk.length / threshold));
    for (let k = 1; k <= maxLen; k++) {
      const minCjkRepeats = k === 1 ? Math.max(6, threshold * 2) : threshold;
      for (let i = 0; i <= compactCjk.length - k * minCjkRepeats; i++) {
        const chunk = compactCjk.slice(i, i + k);
        let ok = true;
        for (let r = 1; r < minCjkRepeats; r++) {
          if (compactCjk.slice(i + r * k, i + (r + 1) * k) !== chunk) {
            ok = false;
            break;
          }
        }
        if (ok) return true;
      }
    }
  }

  return false;
}

/**
 * Detect short-segment stock hallucinations (YouTube/subtitle boilerplate, non-speech tags).
 * Preserves legitimate short meeting utterances like "Thank you.", "Merci.", "好的".
 * @param {string} text
 * @param {number | undefined} durationSec
 * @param {{ maxBlacklistDurationSec?: number, extraBlacklist?: readonly (string | RegExp)[] }} [options]
 * @returns {boolean}
 */
export function isShortHallucination(
  text,
  durationSec,
  { maxBlacklistDurationSec = 3.0, extraBlacklist = [] } = {},
) {
  if (typeof text !== "string") return true;
  const trimmed = text.trim();
  if (!trimmed || /^[\s\p{P}\p{S}]+$/u.test(trimmed)) return true;
  if (NON_SPEECH_TAGS.test(trimmed)) return true;

  if (typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > maxBlacklistDurationSec) {
    return false;
  }

  const normalized = normalizePhrase(trimmed);
  if (!normalized) return true;
  for (const pattern of SHORT_HALLUCINATION_PATTERNS) {
    if (pattern.test(normalized)) return true;
  }
  for (const custom of extraBlacklist) {
    if (typeof custom === "string" && normalizePhrase(custom) === normalized) return true;
    if (custom instanceof RegExp && (custom.test(trimmed) || custom.test(normalized))) return true;
  }
  return false;
}

/**
 * Run all hallucination checks in order: empty -> blacklist -> repetition -> foreign-script.
 * @param {{
 *   text?: string,
 *   durationSec?: number,
 *   utterances?: readonly { lang?: string, en?: string, text?: string }[],
 *   meetingLang?: string,
 *   languages?: readonly string[],
 *   targetLang?: string,
 *   understood?: readonly string[],
 *   minStableRows?: number,
 *   maxDurationSec?: number,
 *   maxBlacklistDurationSec?: number,
 *   minRepeats?: number,
 *   extraBlacklist?: readonly (string | RegExp)[],
 * }} [input]
 * @returns {{ drop: boolean, reason: null | "empty" | "blacklist" | "repetition" | "foreign-script" }}
 */
export function checkHallucination(input = {}) {
  const text = typeof input.text === "string" ? input.text : "";
  const trimmed = text.trim();
  if (!trimmed || /^[\s\p{P}\p{S}]+$/u.test(trimmed)) {
    return { drop: true, reason: "empty" };
  }
  if (
    isShortHallucination(trimmed, input.durationSec, {
      maxBlacklistDurationSec: input.maxBlacklistDurationSec,
      extraBlacklist: input.extraBlacklist,
    })
  ) {
    return { drop: true, reason: "blacklist" };
  }
  if (isRepetitionLoop(trimmed, { minRepeats: input.minRepeats })) {
    return { drop: true, reason: "repetition" };
  }
  if (
    isForeignScriptHallucination({
      text: trimmed,
      durationSec: input.durationSec,
      utterances: input.utterances,
      meetingLang: input.meetingLang,
      languages: input.languages,
      targetLang: input.targetLang,
      understood: input.understood,
      minStableRows: input.minStableRows,
      maxDurationSec: input.maxDurationSec,
    })
  ) {
    return { drop: true, reason: "foreign-script" };
  }
  return { drop: false, reason: null };
}

/**
 * Stateful session wrapper around `checkHallucination` that remembers accepted utterances
 * for foreign-script context tracking.
 * @param {Omit<Parameters<typeof checkHallucination>[0], "text" | "durationSec" | "utterances">} [defaults]
 */
export function createHallucinationGuard(defaults = {}) {
  /** @type {{ text: string, lang?: string }[]} */
  const history = [];

  return {
    /**
     * Evaluate one candidate utterance and record it when accepted.
     * @param {{ text: string, durationSec?: number, lang?: string } & Record<string, any>} item
     */
    inspect(item) {
      const verdict = checkHallucination({
        ...defaults,
        ...item,
        utterances: item.utterances ?? history,
      });
      if (!verdict.drop && typeof item?.text === "string" && item.text.trim()) {
        history.push({ text: item.text.trim(), ...(item.lang ? { lang: item.lang } : {}) });
        if (history.length > 50) history.shift();
      }
      return verdict;
    },
    history() {
      return history.slice();
    },
    reset() {
      history.length = 0;
    },
  };
}
