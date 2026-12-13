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
  if (glossary.some(e => e.term?.trim() === word) || compoundParts(word))
    return word;
  if (!/^[\p{L}\p{M}\d-]*\p{Lu}[\p{L}\p{M}\d-]*$/u.test(word)) return "";
  return canKeepUnchanged(word, "zh") ? word : "";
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

const speechWord = /^(?:a|an|the|and|or|but|so|if|for|as|to|is|it|he|she|we|you|they|there|then|this|that|yes|no|ok|okay|hi|hello|thank|thanks|please|right|true|false|good|stop|wait|maybe|wrong|sure|why|when|who|what|how|where|great|exactly|sorry|well|imagine|never|not|all|go|now|very|can|will|would|on|do|does|did|of|are|more|much|day|morning|night|may|me|my|your|us|our|see|new|up|out|in|from|want|like|welcome)$/iu;
function compoundParts(word) {
  if (!/^\p{Lu}[\p{L}\p{M}\d]{1,29}(?: [\p{L}][\p{L}\p{M}\d]{1,29}){1,2}$/u.test(word)) return null;
  const parts = word.split(" ");
  return parts.some(part => speechWord.test(part)) ? null : parts;
}

// ASR sometimes inserts a word boundary in an identifier. A title alone
// isn't evidence. Require the internal capitals in a returned identifier,
// or an earlier completed bilingual line that used the joined spelling.
// Only change the spacing/case of those same letters. Never fill a blank.
export function retainedCompound(source, target, output, entries = [], history = [], repair = "") {
  if (target !== "zh" || !output.trim()) return "";
  const word = spelling(source);
  const normalized = spelling(output);
  const parts = compoundParts(word);
  if (!parts) {
    if (!/^[A-Za-z]*[a-z][A-Z][A-Za-z0-9]{1,28}$/u.test(word) || !compoundParts(normalized) ||
        normalized.replace(/ /g, "") !== word) return "";
    return entries.some(entry => entry.term?.trim().replace(/ /g, "").toLowerCase() === word.toLowerCase()) ? "" : word;
  }
  const joined = parts.join("").toLowerCase();
  const classified = repair === "empty" && output.trim() === "[[KEEP_NAME]]";
  if (!classified && normalized.replace(/ /g, "").toLowerCase() !== joined) return "";
  if (entries.some(entry => entry.term?.trim().replace(/ /g, "").toLowerCase() === joined)) return "";
  const identifier = candidate => candidate.toLowerCase() === joined && /[a-z][A-Z]/.test(candidate) &&
    /[A-Z]/.test(candidate[parts[0].length]);
  if (identifier(normalized)) return normalized;
  for (let i = history.length - 1; i >= Math.max(0, history.length - 80); i--) {
    const row = history[i];
    if (row.tl !== target || row.captionStatus !== "final" || row.translationStatus !== "final" ||
        !row.zh || !/\p{Script=Han}/u.test(row.zh)) continue;
    const match = row.zh.match(/[A-Za-z0-9]+/g)?.find(identifier);
    if (!match) continue;
    const words = row.en.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (words.some((_, j) => words[j] === joined || words.slice(j, j + parts.length).join("") === joined))
      return match;
  }
  return "";
}

// The repair protocol is private to the translator. Discard its incomplete
// prefixes too, without suppressing ordinary brackets or the English verb.
export function hasNameMarker(output) {
  const text = output.trim().toUpperCase();
  return !!text && ("[[KEEP_NAME]]".startsWith(text) || text.includes("KEEP_NAME") ||
    /\[\[KEEP|^\[?KEEP_(?:N(?:A(?:M)?)?)?$/u.test(text));
}

// Only an explicit classification on the one permitted repair can confirm
// an ambiguous stand-alone name. A second echo, blank, or malformed marker
// still fails. Never let a model generate additional text through this path.
export function confirmedName(source, output, repair, entries = []) {
  if (repair !== "empty" || output.trim() !== "[[KEEP_NAME]]") return false;
  const word = source.normalize("NFKC").trim().replace(/[.!?]$/u, "");
  const term = entries.find(entry => entry.term?.trim().toLowerCase() === word.toLowerCase());
  if (term && (term.translation?.trim() || term.term.trim()) !== word) return false;
  const parts = compoundParts(word);
  if (parts) {
    const key = parts.join("").toLowerCase();
    if (entries.some(entry => entry.term?.trim().replace(/ /g, "").toLowerCase() === key)) return false;
    return parts.every(part => /^\p{Lu}/u.test(part));
  }
  return (/^\p{Lu}[\p{Ll}\p{M}]{1,39}$/u.test(word) || /^[A-Za-z]*[a-z][A-Z][A-Za-z0-9]{1,28}$/u.test(word)) &&
    !speechWord.test(word);
}

export const invalidTranslationMessage =
  "检测到异常扩写，已丢弃这次翻译。请重试翻译。";
