// Languages Gloss can listen to and translate into. Shared by the browser and
// the local server, so prompts, speech recognition and the UI agree.

/**
 * @typedef {{ name: string, label: string, native: string, speech: string, cjk?: boolean }} Language
 */

/** @type {Record<string, Language>} */
export const LANGUAGES = {
  en: { name: "English", label: "英语", native: "English", speech: "en-US" },
  fr: { name: "French", label: "法语", native: "Français", speech: "fr-FR" },
  zh: {
    name: "Simplified Chinese",
    label: "中文",
    native: "中文",
    speech: "zh-CN",
    cjk: true,
  },
  de: { name: "German", label: "德语", native: "Deutsch", speech: "de-DE" },
  es: { name: "Spanish", label: "西班牙语", native: "Español", speech: "es-ES" },
  it: { name: "Italian", label: "意大利语", native: "Italiano", speech: "it-IT" },
  pt: {
    name: "Portuguese",
    label: "葡萄牙语",
    native: "Português",
    speech: "pt-PT",
  },
  nl: { name: "Dutch", label: "荷兰语", native: "Nederlands", speech: "nl-NL" },
  ru: { name: "Russian", label: "俄语", native: "Русский", speech: "ru-RU" },
  ja: {
    name: "Japanese",
    label: "日语",
    native: "日本語",
    speech: "ja-JP",
    cjk: true,
  },
  ko: {
    name: "Korean",
    label: "韩语",
    native: "한국어",
    speech: "ko-KR",
    cjk: true,
  },
};

/** Meeting language "auto": cloud recognition detects it per segment. */
export const AUTO = "auto";
export const ENGLISH_FRENCH = "en-fr";
export const MEETING_LANGS = [AUTO, ENGLISH_FRENCH, ...Object.keys(LANGUAGES)];
export const TARGET_LANGS = Object.keys(LANGUAGES);

export const isLang = (code) => Object.hasOwn(LANGUAGES, code);
export const isMeetingLang = (code) => code === AUTO || code === ENGLISH_FRENCH || isLang(code);

/** Chinese or English label for the UI; "auto" becomes "自动识别" / "Auto-detect". */
export function langLabel(code, ui = "zh") {
  if (code === ENGLISH_FRENCH) return ui === "en" ? "English + French" : "英语＋法语";
  if (ui === "en") return code === AUTO ? "Auto-detect" : (LANGUAGES[code]?.name ?? code);
  return code === AUTO ? "自动识别" : (LANGUAGES[code]?.label ?? code);
}

/** English name used inside prompts. */
export function langName(code) {
  if (code === ENGLISH_FRENCH) return "English or French, following the speaker's language";
  return code === AUTO
    ? "the language being spoken"
    : (LANGUAGES[code]?.name ?? "English");
}

export const isCjkLang = (code) => !!LANGUAGES[code]?.cjk;

// Scripts written without spaces between words.
export const CJK_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_ALL =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** Share of non-space characters that are CJK, 0..1. */
export function cjkShare(text) {
  const compact = text.replace(/\s/g, "");
  if (!compact) return 0;
  return (compact.match(CJK_ALL) || []).length / compact.length;
}

// Parakeet covers 25 European languages and no CJK; Qwen3 ASR identifies the
// language itself and covers Chinese, Japanese and Korean.
const EUROPEAN_ONLY = /parakeet/i;
export const FALLBACK_STT = "qwen/qwen3-asr-0.6b";

/**
 * Recognition model for a meeting language: the configured one unless it
 * cannot hear that language.
 */
export function sttModelFor(meetingLang, configured) {
  if (
    EUROPEAN_ONLY.test(configured) &&
    (meetingLang === AUTO || isCjkLang(meetingLang))
  )
    return FALLBACK_STT;
  return configured;
}

/** Language code to send to the transcription API, or undefined for auto. */
export const sttLanguage = (meetingLang) =>
  isLang(meetingLang) ? meetingLang : undefined;
