import { CJK_CHAR, isCjkLang } from "./languages.mjs";

// A generous expansion bound, not a semantic quality score. Shared with history
// rendering so an old runaway completion cannot fill the meeting view either.
// Chinese characters carry several letters' worth of meaning, so the bound
// depends on the scripts on both sides.
export function translationLimit(source, target = "zh") {
  const compact = [...source.replace(/\s/g, "")];
  const cjk = compact.filter((ch) => CJK_CHAR.test(ch)).length;
  const other = compact.length - cjk;
  const [perCjk, perOther] = isCjkLang(target) ? [2, 1.5] : [6, 2];
  return Math.max(60, Math.ceil(cjk * perCjk + other * perOther));
}

export function isRunawayTranslation(source, output, target = "zh") {
  return output.replace(/\s/g, "").length > translationLimit(source, target);
}

// Retaining an identifier or a number is meaningful. An echoed spoken phrase
// still needs translation, even when the provider adds trailing punctuation.
export function canKeepUnchanged(source, target) {
  const value = source.normalize("NFKC").trim();
  if (!value) return false;
  if (/^[\d\s.,:+−%€$£¥/()\-]+$/u.test(value) && /\d/u.test(value)) return true;
  if (/^(?:AI|AGI|API|ASR|CPU|GPU|CNN|DNA|RNA|PDF|GPT|LLM|NLP|OCR|URL|USB|VR|HTML|HTTPS?|SQL|TED|[A-Z]+-?[0-9][A-Z0-9-]*)[.!?]?$/u.test(value)) return true;
  // Mixed-case identifiers can legitimately keep their original spelling.
  if (/^[A-Za-z]*[a-z][A-Z][A-Za-z0-9]{1,28}[.!?]?$/u.test(value)) return true;
  return target === "zh" && /\p{Script=Han}/u.test(value) && !/[a-z\p{Script=Hiragana}\p{Script=Katakana}]/iu.test(value);
}

// Only an explicit classification on the one permitted repair can confirm
// an ambiguous stand-alone name. A second echo, blank, or malformed marker
// still fails. Never let a model generate additional text through this path.
export function confirmedName(source, output, repair) {
  if (repair !== "empty" || output.trim() !== "[[KEEP_NAME]]") return false;
  const word = source.normalize("NFKC").trim().replace(/[.!?]$/u, "");
  return /^\p{Lu}[\p{Ll}\p{M}]{1,39}$/u.test(word) &&
    !/^(?:a|an|the|and|or|but|so|if|for|as|to|is|it|he|she|we|you|they|there|then|this|that|yes|no|ok|okay|hi|hello|thanks|please|right|true|false|good|stop|wait|maybe|wrong|sure|why|when|who|what|how|where|great|exactly|sorry|well|imagine|never|not)$/iu.test(word);
}

export const invalidTranslationMessage =
  "检测到异常扩写，已丢弃这次翻译。请重试翻译。";
