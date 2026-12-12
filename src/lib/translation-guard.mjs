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

// A small spelling glossary for technical talks. These products and projects
// commonly keep their Latin spelling in Chinese. A glossary match by itself
// never supplies a translation: the translator must return the actual name.
const zhRetainedSpellings = new Set([
  "Adobe", "Android", "Anthropic", "Arduino", "Canva", "Chromium", "Claude",
  "Debian", "Discord", "Docker", "Dropbox", "Excel", "Figma", "Firefox",
  "Instagram", "Kubernetes", "Linux", "Meta", "Notion", "Photoshop",
  "Python", "Reddit", "Slack", "Spotify", "Telegram", "Ubuntu", "Vercel",
  "Vimeo", "Windows", "Zoom",
]);
const spelling = (value) => value.normalize("NFKC").trim().replace(/[.!?。]$/u, "");

// Shared by request deduplication, completed translations and refinement.
// Only case-sensitive identifiers need to opt out of ordinary sentence folding.
export function retainedSpellingKey(source, glossary = []) {
  const word = spelling(source);
  if (!/^[\p{L}\p{M}\d-]*\p{Lu}[\p{L}\p{M}\d-]*$/u.test(word)) return "";
  return canKeepUnchanged(word, "zh") || glossary.some(e => e.term === word) ? word : "";
}

// An echoed spoken phrase still needs translation. Accept only the entire
// spelling, case and internal spacing included. Meeting-specific terminology
// takes priority over built-in spellings, including acronym defaults.
export function canKeepUnchanged(source, target, output = source, entries = [], names = []) {
  const value = source.normalize("NFKC").trim();
  if (!value) return false;
  const word = spelling(value);
  if (!word || spelling(output) !== word) return false;
  const term = entries.find(entry => entry.term?.trim().toLowerCase() === word.toLowerCase());
  if (term) return (term.translation?.trim() || term.term.trim()) === word;
  if (names.includes(word) || (target === "zh" && zhRetainedSpellings.has(word))) return true;
  if (/^[\d\s.,:+−%€$£¥/()\-]+$/u.test(value) && /\d/u.test(value)) return true;
  if (/^(?:AI|AGI|API|ASR|CPU|GPU|CNN|DNA|RNA|PDF|GPT|LLM|NLP|OCR|URL|USB|VR|HTML|HTTPS?|SQL|TED|[A-Z]+-?[0-9][A-Z0-9-]*)[.!?]?$/u.test(value)) return true;
  // Mixed-case identifiers can legitimately keep their original spelling.
  if (/^[A-Za-z]*[a-z][A-Z][A-Za-z0-9]{1,28}[.!?]?$/u.test(value)) return true;
  return target === "zh" && /\p{Script=Han}/u.test(value) && !/[a-z\p{Script=Hiragana}\p{Script=Katakana}]/iu.test(value);
}

// Only an explicit classification on the one permitted repair can confirm
// an ambiguous stand-alone name. A second echo, blank, or malformed marker
// still fails. Never let a model generate additional text through this path.
export function confirmedName(source, output, repair, entries = []) {
  if (repair !== "empty" || output.trim() !== "[[KEEP_NAME]]") return false;
  const word = source.normalize("NFKC").trim().replace(/[.!?]$/u, "");
  const term = entries.find(entry => entry.term?.trim().toLowerCase() === word.toLowerCase());
  if (term && (term.translation?.trim() || term.term.trim()) !== word) return false;
  return /^\p{Lu}[\p{Ll}\p{M}]{1,39}$/u.test(word) &&
    !/^(?:a|an|the|and|or|but|so|if|for|as|to|is|it|he|she|we|you|they|there|then|this|that|yes|no|ok|okay|hi|hello|thanks|please|right|true|false|good|stop|wait|maybe|wrong|sure|why|when|who|what|how|where|great|exactly|sorry|well|imagine|never|not)$/iu.test(word);
}

export const invalidTranslationMessage =
  "检测到异常扩写，已丢弃这次翻译。请重试翻译。";
