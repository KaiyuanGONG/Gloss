// Gloss v1.2.0 — v2 sentence assembler & refine aligner (browser + server safe).

import { CJK_CHAR } from "../languages.mjs";
import { retainedSpellingKey } from "../translation-guard.mjs";
import { speechBus } from "./bus.mjs";
import { DEFAULT_GATE_POLICY, isDownstreamReady } from "./defaults.mjs";

export { isDownstreamReady };

/** @typedef {import("./contracts.ts").AudioSpan} AudioSpan */
/** @typedef {import("./contracts.ts").CaptionRow} CaptionRow */
/** @typedef {import("./contracts.ts").ChannelId} ChannelId */
/** @typedef {import("./contracts.ts").EngineEvent} EngineEvent */
/** @typedef {import("./contracts.ts").EngineSpeaker} EngineSpeaker */
/** @typedef {import("./contracts.ts").SpeakerRef} SpeakerRef */
/** @typedef {import("./contracts.ts").SpeakerRelabel} SpeakerRelabel */
/** @typedef {import("./contracts.ts").TranslationRequest} TranslationRequest */
/** @typedef {import("./contracts.ts").TranslationState} TranslationState */

export const DEFAULT_MERGE_GAP_MS = 1200;
export const DEFAULT_REFINE_REUSE_THRESHOLD = 0.15;

const TERMINAL_PUNCT = /[.?!。？！]/;
const NUMBERED_SEGMENT = /^(.+:(?:mic|system):)(\d+)$/;
const CLOSING_TRAIL = /["')\]”’）」』】]/;
const TOKEN_LEFT_BOUNDARY = /[\s(["'“‘（【「『,;:`，；：]/;
const CJK_WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u;

// Abbreviations that never end a sentence on their trailing dot.
const NO_SPLIT_ABBREVS = new Set([
  "mr", "mrs", "ms", "dr", "prof", "st", "rev", "gen", "col", "lt", "sgt",
  "capt", "gov", "sen", "rep", "pres", "hon", "mme", "mlle", "messrs", "drs",
  "m", "e.g", "i.e", "vs", "cf", "nos", "fig", "eq", "vol", "pp", "ch",
  "sec", "ref", "refs", "dept", "est", "approx", "ca", "tel", "ext",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct",
  "nov", "dec", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri",
  "sat", "sun",
]);

// Abbreviations that do not split mid-sentence before lowercase/punctuation,
// though they may close a sentence at end of utterance or before a new clause.
const SOFT_ABBREVS = new Set([
  "etc", "inc", "ltd", "corp", "co", "llc", "plc", "jr", "sr", "al",
  "a.m", "p.m", "u.s", "u.k", "u.s.a", "ph.d", "m.d", "b.a", "m.a", "b.s",
  "m.s", "d.c",
]);

const CONTINUATION_EN =
  /\b(?:and|but|or|so|because|since|although|though|while|whereas|if|unless|until|when|whenever|where|that|which|who|whom|whose|than|as|to|of|in|on|at|for|with|from|by|about|into|onto|upon|between|among|through|during|before|after|above|below|under|over|against|without|within|across|behind|beyond|toward|towards|like|the|a|an)$/i;
const CONTINUATION_FR =
  /\b(?:et|mais|ou|donc|ni|car|parce que|puisque|quand|lorsque|si|que|qui|pour|avec|sans|dans|sur|sous|entre|vers|chez|de|du|des|à|au|aux|jusqu'à|pendant|avant|après|alors|puis)$/i;
const CONTINUATION_ZH =
  /(?:因为|所以|但是|但|不过|而且|并且|或者|以及|如果|虽然|尽管|关于|对于|通过|由于|因此|然后|接着|还有|比如|例如|的|在|把|被|给|从|向|往|对|和|与|跟)$/u;

// ASR often adds a period at a breath, even before the verb. A lone modal
// reply ("I would.") or a question is not enough evidence to join turns.
const HANGING_MODAL = /\b(?:what|how|where|why|when|which)\s+(?:I|you|we|they|he|she|it)\s+(?:would|will|could|can|might|should)\.$/i;
function unfinishedEnglish(text) {
  return /^(?:I|This|Then)\.$/i.test(text) || HANGING_MODAL.test(text);
}
// A missing period alone is not evidence that a refinement was truncated.
export function danglingOpening(text) {
  const phrase = text.trim().replace(/[.,…]+$/, "").trim();
  return /\b(?:the|a|an|of|into|between|du|des|aux)$/i.test(phrase) || HANGING_MODAL.test(phrase + ".");
}
function resumesEnglish(left, right) {
  if (!unfinishedEnglish(left) || !right) return false;
  if (/^(?:is|was|do|does|can|will|would|should|could)\b.*\?$/i.test(right)) return false;
  if (/^I\.$/i.test(left)) return /^(?:am|was|have|had|think|believe|mean|want|need|know|can|will|would|could|should|don't|didn't)\b/i.test(right);
  if (/^this\.$/i.test(left)) return /^(?:is|was|has|means|shows|gives|tells|makes|looks|explains|suggests|can|will|would|could|should)\b/i.test(right);
  if (/^then\.$/i.test(left)) return /^(?:I|we|they|he|she|you|it|there|the)\b/i.test(right);
  return /^(?:do|be|have|get|say|see|expect|think|feel|make|use|need|want|call|find|look|happen|choose|predict|learn|go|like)\b/i.test(right);
}

const FILLER_WORDS = new Set([
  "uh", "uhh", "um", "umm", "er", "erm", "ah", "ahh", "eh", "hmm", "hm",
  "mm", "mmm", "mhm", "euh", "heu",
  "呃", "额", "嗯", "啊", "哦", "唔", "唉", "呐",
]);

const NUMBER_WORDS = new Map([
  ["zero", 0], ["one", 1], ["two", 2], ["three", 3], ["four", 4],
  ["five", 5], ["six", 6], ["seven", 7], ["eight", 8], ["nine", 9],
  ["ten", 10], ["eleven", 11], ["twelve", 12], ["thirteen", 13],
  ["fourteen", 14], ["fifteen", 15], ["sixteen", 16], ["seventeen", 17],
  ["eighteen", 18], ["nineteen", 19], ["twenty", 20], ["thirty", 30],
  ["forty", 40], ["fifty", 50], ["sixty", 60], ["seventy", 70],
  ["eighty", 80], ["ninety", 90],
]);
const NUMBER_SCALE = new Map([
  ["hundred", 100],
  ["thousand", 1000],
  ["million", 1_000_000],
  ["billion", 1_000_000_000],
  ["trillion", 1_000_000_000_000],
]);

/**
 * Extracts the token immediately left of `dotIndex` for abbreviation inspection.
 * @param {string} text
 * @param {number} dotIndex
 */
function leftTokenAt(text, dotIndex) {
  let start = dotIndex;
  while (start > 0 && !TOKEN_LEFT_BOUNDARY.test(text[start - 1])) start--;
  return {
    token: text.slice(start, dotIndex),
    start,
  };
}

/**
 * Finds the next non-whitespace character after `index` (skipping closing quotes).
 * @param {string} text
 * @param {number} index
 */
function nextContentChar(text, index) {
  let k = index;
  while (k < text.length && (/\s/.test(text[k]) || CLOSING_TRAIL.test(text[k]))) k++;
  return text[k] ?? "";
}

/**
 * Splits `text` into complete sentences inside `stableChars` (or full length when `isFinal`)
 * plus an optional unclosed `tail`, protecting abbreviations, decimals, and versions.
 * @param {string} text
 * @param {{ stableChars?: number, isFinal?: boolean }} [options]
 * @returns {{ sentences: { text: string, start: number, end: number }[], tail: { text: string, start: number, end: number } | null }}
 */
export function splitSentences(text, { stableChars, isFinal = true } = {}) {
  const src = String(text ?? "");
  if (!src) return { sentences: [], tail: null };

  const limit = isFinal
    ? src.length
    : Math.max(0, Math.min(Number.isFinite(stableChars) ? Number(stableChars) : 0, src.length));

  /** @type {{ text: string, start: number, end: number }[]} */
  const sentences = [];
  let segStart = 0;
  let i = 0;

  const pushSlice = (rawStart, rawEnd) => {
    let s = rawStart;
    let e = rawEnd;
    while (s < e && /\s/.test(src[s])) s++;
    while (e > s && /\s/.test(src[e - 1])) e--;
    if (e > s) return { text: src.slice(s, e), start: s, end: e };
    return null;
  };

  while (i < src.length && i < limit) {
    const ch = src[i];
    if (!TERMINAL_PUNCT.test(ch)) {
      i++;
      continue;
    }

    if (ch === "." && (src[i - 1] === "." || src[i + 1] === ".")) {
      while (i < src.length && src[i] === ".") i++;
      continue;
    }

    let punctEnd = i + 1;
    if (ch !== "." && ch !== "。") {
      while (punctEnd < src.length && /[?!？！]/.test(src[punctEnd])) punctEnd++;
    }
    while (punctEnd < src.length && CLOSING_TRAIL.test(src[punctEnd])) punctEnd++;

    if (ch === ".") {
      const afterDot = src[i + 1] ?? "";
      // Decimal (3.14), semver (v1.2.0), hostname, or dotted interior (e.g., U.S.A.).
      if (/[A-Za-z0-9./_-]/.test(afterDot)) {
        i++;
        continue;
      }

      const { token, start: tokenStart } = leftTokenAt(src, i);
      const lower = token.toLowerCase();

      // "No. We disagree." is a reply, while "No. 42" is a number.
      if (lower === "no") {
        const nextCh = nextContentChar(src, punctEnd);
        if (!nextCh && !isFinal) break;
        if (/\d/.test(nextCh)) {
          i = punctEnd;
          continue;
        }
      }

      if (NO_SPLIT_ABBREVS.has(lower)) {
        i = punctEnd;
        continue;
      }

      const isSingleUpperInitial =
        /^[A-Z]$/.test(token) && (tokenStart === 0 || TOKEN_LEFT_BOUNDARY.test(src[tokenStart - 1]));
      const isDottedAbbrev = /^(?:[a-z]{1,2}\.)+[a-z]{1,2}$/.test(lower);
      const isSoftAbbrev = SOFT_ABBREVS.has(lower) || isDottedAbbrev || isSingleUpperInitial;

      if (isSoftAbbrev) {
        const nextCh = nextContentChar(src, punctEnd);
        if (!nextCh) {
          if (!isFinal) break;
        } else if (/[a-z0-9,;:]/.test(nextCh)) {
          i = punctEnd;
          continue;
        } else if (isSingleUpperInitial && /[A-Z]/.test(nextCh)) {
          i = punctEnd;
          continue;
        }
      }

      // When streaming right at a trailing number + "." (e.g. "3." before "14"), wait for lookahead.
      if (!isFinal && punctEnd === src.length && /^v?\d+(?:\.\d+)*$/i.test(token)) {
        break;
      }
    }

    if (punctEnd > limit) break;

    const item = pushSlice(segStart, punctEnd);
    if (item) sentences.push(item);
    segStart = punctEnd;
    while (segStart < src.length && /\s/.test(src[segStart])) segStart++;
    i = Math.max(punctEnd, segStart);
  }

  const tail = pushSlice(segStart, src.length);
  return { sentences, tail };
}

/**
 * Returns true when `text` ends mid-thought or with a trailing conjunction/preposition
 * even if ASR inserted a stray period.
 * @param {string} text
 */
export function endsWithContinuation(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return false;
  const withoutTrail = trimmed.replace(/["')\]”’）」』】]+$/u, "").trimEnd();
  if (!withoutTrail) return false;
  if (/[?!？！]$/.test(withoutTrail)) return false;
  if (!/[.。]$/.test(withoutTrail)) return true;
  const body = withoutTrail.slice(0, -1).trimEnd();
  return CONTINUATION_EN.test(body) || CONTINUATION_FR.test(body) || CONTINUATION_ZH.test(body);
}

/**
 * Concatenates two segment texts across a cross-segment merge, dropping a stray
 * trailing period on `prevText` when it ends with a continuation word.
 * @param {string} prevText
 * @param {string} nextText
 * @returns {{ text: string, prevLength: number, joiner: string }}
 */
export function joinSegmentText(prevText, nextText) {
  let left = String(prevText ?? "").trim();
  let right = String(nextText ?? "").trim();
  if (!left) return { text: right, prevLength: 0, joiner: "" };
  if (!right) return { text: left, prevLength: left.length, joiner: "" };

  const leftNoTrail = left.replace(/["')\]”’）」』】]+$/u, "");
  if (resumesEnglish(left, right)) {
    left = left.slice(0, -1);
    if (/^[A-Z][a-z]/.test(right)) right = right[0].toLowerCase() + right.slice(1);
  } else if (leftNoTrail === left && /[.。]$/.test(left) && endsWithContinuation(left)) {
    left = left.slice(0, -1).trimEnd();
  }

  const joiner = CJK_WIDE.test(left.at(-1) ?? "") && CJK_WIDE.test(right[0] ?? "") ? "" : " ";
  return {
    text: `${left}${joiner}${right}`,
    prevLength: left.length,
    joiner,
  };
}

/**
 * Checks whether two consecutive segments belong to the same speaker (same explicit
 * `SpeakerRef.id`, or same channel when no speaker change has been identified).
 * @param {SpeakerRef | undefined} prevRef
 * @param {SpeakerRef | undefined} nextRef
 * @param {string} [prevChannel]
 * @param {string} [nextChannel]
 */
export function sameSpeaker(prevRef, nextRef, prevChannel, nextChannel) {
  if (prevChannel && nextChannel && prevChannel !== nextChannel) return false;
  const prevId = prevRef?.id ?? null;
  const nextId = nextRef?.id ?? null;
  if (prevId && nextId) return prevId === nextId;
  if (prevRef?.name && nextRef?.name && prevRef.name !== nextRef.name) return false;
  return true;
}

/**
 * Tokenizes text into normalized words/characters for edit-distance comparison,
 * stripping punctuation, case, and hesitation fillers.
 * @param {string} text
 * @returns {string[]}
 */
export function normalizeAlignmentTokens(text) {
  const folded = String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'");
  const rawTokens =
    folded.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+(?:['’.][\p{L}\p{N}]+)*/gu) ??
    [];
  /** @type {string[]} */
  const out = [];
  for (const tok of rawTokens) {
    const clean = tok.replace(/^\.+|\.+$/g, "");
    if (!clean || FILLER_WORDS.has(clean)) continue;
    out.push(clean);
  }
  return out;
}

/**
 * Computes Levenshtein edit distance between two token arrays.
 * @param {string[]} a
 * @param {string[]} b
 */
export function wordEditDistance(a, b) {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Normalized word-level edit distance in `[0, 1]` after stripping fillers,
 * punctuation, and case.
 * @param {string} textA
 * @param {string} textB
 */
export function wordEditRatio(textA, textB) {
  const a = normalizeAlignmentTokens(textA);
  const b = normalizeAlignmentTokens(textB);
  const denom = Math.max(a.length, b.length);
  if (denom === 0) return 0;
  return wordEditDistance(a, b) / denom;
}

/**
 * Extracts canonical numbers (digits, decimals, semver, percentages, and English
 * cardinal number words) in order of appearance.
 * @param {string} text
 * @returns {string[]}
 */
export function extractNumbers(text) {
  const src = String(text ?? "").normalize("NFKC");
  const raw =
    src.match(/\d+(?:,\d{3})*(?:\.\d+)*%?|[A-Za-z]+(?:-[A-Za-z]+)*/g) ?? [];
  /** @type {string[]} */
  const nums = [];
  let i = 0;
  while (i < raw.length) {
    const tok = raw[i];
    if (/^\d/.test(tok)) {
      nums.push(tok.replace(/,(?=\d{3}(?:\D|$))/g, ""));
      i++;
      continue;
    }
    const parts = tok.toLowerCase().split("-");
    const isWordNum = parts.every((p) => NUMBER_WORDS.has(p) || NUMBER_SCALE.has(p));
    if (!isWordNum) {
      i++;
      continue;
    }
    let total = 0;
    let current = 0;
    let matched = false;
    while (i < raw.length) {
      const subParts = raw[i].toLowerCase().split("-");
      if (!subParts.every((p) => NUMBER_WORDS.has(p) || NUMBER_SCALE.has(p))) break;
      matched = true;
      for (const word of subParts) {
        if (NUMBER_WORDS.has(word)) {
          current += NUMBER_WORDS.get(word);
        } else {
          const scale = NUMBER_SCALE.get(word) ?? 1;
          if (scale === 100) {
            current = (current || 1) * 100;
          } else {
            total += (current || 1) * scale;
            current = 0;
          }
        }
      }
      i++;
      let nextIdx = i;
      if (
        (current >= 100 || total > 0) &&
        raw[nextIdx]?.toLowerCase() === "and"
      ) {
        nextIdx++;
      }
      const nextParts = raw[nextIdx]?.toLowerCase().split("-") ?? [];
      if (!nextParts.length || !nextParts.every((p) => NUMBER_WORDS.has(p) || NUMBER_SCALE.has(p))) {
        break;
      }
      const firstNext = nextParts[0];
      const nextIsScale = NUMBER_SCALE.has(firstNext);
      const nextWordVal = NUMBER_WORDS.get(firstNext);
      const canJoinUnitAfterTens =
        current % 10 === 0 &&
        (current % 100) >= 20 &&
        nextParts.length === 1 &&
        nextWordVal !== undefined &&
        nextWordVal >= 1 &&
        nextWordVal <= 9;
      const canJoinBelowScale =
        (total > 0 && current === 0) ||
        (current >= 100 && current % 100 === 0);
      if (nextIsScale || canJoinUnitAfterTens || (canJoinBelowScale && nextWordVal !== undefined)) {
        i = nextIdx;
        continue;
      }
      break;
    }
    if (matched) nums.push(String(total + current));
  }
  return nums;
}

/**
 * Returns true if `textA` and `textB` contain the exact same sequence of numbers.
 * @param {string} textA
 * @param {string} textB
 */
export function numbersConsistent(textA, textB) {
  const a = extractNumbers(textA);
  const b = extractNumbers(textB);
  return a.length === b.length && a.every((v, idx) => v === b[idx]);
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Counts occurrences of `term` in `text` (Unicode word-bounded for Latin, substring for CJK).
 * @param {string} text
 * @param {string} term
 */
function countTermOccurrences(text, term) {
  const clean = String(term ?? "").normalize("NFKC").trim();
  if (!clean) return 0;
  const hay = String(text ?? "").normalize("NFKC");
  if (CJK_CHAR.test(clean)) {
    let count = 0;
    let at = 0;
    while ((at = hay.indexOf(clean, at)) >= 0) {
      count++;
      at += clean.length;
    }
    return count;
  }
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(clean)}(?![\\p{L}\\p{N}])`, "giu");
  return hay.match(re)?.length ?? 0;
}

/**
 * Verifies glossary terms and uppercase acronyms remain consistent between
 * `textA` and `textB` (case normalization like `api` -> `API` is allowed).
 * @param {string} textA
 * @param {string} textB
 * @param {{ term: string, aliases?: string[] }[]} [glossary]
 */
export function termsConsistent(textA, textB, glossary = []) {
  const a = String(textA ?? "");
  const b = String(textB ?? "");
  for (const entry of Array.isArray(glossary) ? glossary : []) {
    if (!entry || typeof entry.term !== "string") continue;
    const forms = [entry.term, ...(Array.isArray(entry.aliases) ? entry.aliases : [])].filter(
      (f) => typeof f === "string" && f.trim(),
    );
    let countA = 0;
    let countB = 0;
    for (const form of forms) {
      countA += countTermOccurrences(a, form);
      countB += countTermOccurrences(b, form);
    }
    if (countA !== countB) return false;
  }

  const acronyms = new Set([
    ...(a.match(/\b[A-Z][A-Z0-9]{1,}\b/g) ?? []),
    ...(b.match(/\b[A-Z][A-Z0-9]{1,}\b/g) ?? []),
  ]);
  for (const acr of acronyms) {
    if (acr === "OK" || acr === "AM" || acr === "PM") continue;
    if (countTermOccurrences(a, acr) !== countTermOccurrences(b, acr)) {
      return false;
    }
  }
  return true;
}

// One changed word can reverse a long sentence despite a low edit distance.
function negations(text) {
  return (String(text).toLowerCase().replace(/[‘’]/g, "'")
    .match(/\b(?:no|not|never|neither|nor|none|cannot|nobody|nothing|nowhere|without|[a-z]+n't|pas|jamais|aucune?|sans|rien)\b|[不未无無没沒别別勿非]/g) ?? []).join(" ");
}

// Only an immediately following reference is reconsidered on refinement.
const LEADING_REFERENCE = /^(?:(?:it|its|they|their|he|his|she|her|this|that|these|those|il|elle|ils|elles|ceci|cela|ça)\b|(?:他|她|它|这|這|那|该|該))/iu;

/**
 * Checks whether an existing translation from `oldText` can be reused verbatim
 * for `newText` after a refinement pass.
 * @param {string} oldText
 * @param {string} newText
 * @param {{ threshold?: number, glossary?: { term: string, aliases?: string[] }[] }} [options]
 */
export function canReuseRowTranslation(
  oldText,
  newText,
  { threshold = DEFAULT_REFINE_REUSE_THRESHOLD, glossary = [] } = {},
) {
  if (retainedSpellingKey(oldText, glossary) !== retainedSpellingKey(newText, glossary)) return false;
  const ratio = wordEditRatio(oldText, newText);
  if (ratio > threshold) return false;
  // The same "not" can now qualify a different object or action. Ignore
  // punctuation, case and fillers, but no lexical edits in a negated clause.
  const previous = negations(oldText);
  if (previous !== negations(newText) || (previous && ratio > 0)) return false;
  if (/[?？]/.test(oldText) !== /[?？]/.test(newText)) return false;
  if (!numbersConsistent(oldText, newText)) return false;
  if (!termsConsistent(oldText, newText, glossary)) return false;
  return true;
}

/** @param {string} segmentId */
function inferChannel(segmentId) {
  if (typeof segmentId !== "string") return undefined;
  const parts = segmentId.split(":");
  if (parts.length >= 3) {
    const candidate = parts[parts.length - 2];
    if (candidate === "mic" || candidate === "system") return candidate;
  }
  return undefined;
}

/**
 * @param {SpeakerRef | undefined} speakerRef
 * @param {EngineSpeaker | undefined} eventSpeaker
 * @returns {SpeakerRef}
 */
function normalizeSpeakerRef(speakerRef, eventSpeaker) {
  if (speakerRef && typeof speakerRef === "object") {
    return {
      id: typeof speakerRef.id === "string" && speakerRef.id.trim() ? speakerRef.id.trim() : null,
      confirmed: Boolean(speakerRef.confirmed),
      ...(typeof speakerRef.name === "string" && speakerRef.name.trim() ? { name: speakerRef.name.trim() } : {}),
      source: speakerRef.source ?? "channel",
      ...(typeof speakerRef.score === "number" ? { score: speakerRef.score } : {}),
    };
  }
  if (eventSpeaker && typeof eventSpeaker.label === "string" && eventSpeaker.label.trim()) {
    return {
      id: eventSpeaker.label.trim(),
      confirmed: false,
      source: "engine",
    };
  }
  return { id: null, confirmed: false, source: "channel" };
}

/** @param {SpeakerRef} ref */
function cloneSpeakerRef(ref) {
  return { ...ref };
}

/**
 * Picks the highest-confidence `SpeakerRef` across a row's overlapping segments.
 * @param {SpeakerRef[]} refs
 * @returns {SpeakerRef}
 */
function pickSpeakerRef(refs) {
  let best = refs[refs.length - 1] ?? { id: null, confirmed: false, source: "channel" };
  let bestScore = -1;
  for (const ref of refs) {
    const score =
      (ref.confirmed ? 4 : 0) +
      (ref.id ? 2 : 0) +
      (ref.name ? 1 : 0);
    if (score >= bestScore) {
      bestScore = score;
      best = ref;
    }
  }
  return cloneSpeakerRef(best);
}

/** @param {CaptionRow} row @returns {CaptionRow} */
function snapshotRow(row) {
  return {
    ...row,
    segmentIds: [...row.segmentIds],
    span: { ...row.span },
    wall: { ...row.wall },
    speakerRef: cloneSpeakerRef(row.speakerRef),
    ...(row.translation
      ? {
          translation: {
            ...row.translation,
            perSentence: row.translation.perSentence.map((p) => ({ ...p })),
            ...(row.translation.guard ? { guard: { ...row.translation.guard } } : {}),
          },
        }
      : {}),
  };
}

/**
 * When refinement only adds sentence breaks, the first piece owns the
 * original DOM row even if a much longer suffix would win by edit distance.
 * Require every row to match in order. New words need the normal aligner.
 * @param {CaptionRow[]} oldRows
 * @param {{ text: string }[]} newDescs
 */
function alignSentenceSplits(oldRows, newDescs) {
  const body = text => text.trim().toLowerCase().replace(/[.?!。？！]+$/u, "");
  const pairs = [];
  let j = 0;
  for (let i = 0; i < oldRows.length; i++) {
    let remaining = body(oldRows[i].text);
    if (!remaining) return null;
    const first = j;
    while (remaining) {
      if (j === newDescs.length) return null;
      const piece = body(newDescs[j].text);
      if (!piece || !remaining.startsWith(piece)) return null;
      remaining = remaining.slice(piece.length).trimStart();
      pairs.push({ oldIdx: j === first ? i : null, newIdx: j, split: Boolean(remaining) });
      j++;
    }
  }
  return j === newDescs.length ? pairs : null;
}

/**
 * Monotonically pairs `oldRows` and `newDescs` so refine edits update rows in
 * place without jumping or duplicating translations.
 * @param {CaptionRow[]} oldRows
 * @param {{ text: string }[]} newDescs
 */
function alignRefineRows(oldRows, newDescs) {
  const m = oldRows.length;
  const n = newDescs.length;
  if (m === 0 || n === 0) return [];
  if (n > m) {
    const splits = alignSentenceSplits(oldRows, newDescs);
    if (splits) return splits;
  }

  /** @type {number[][]} */
  const sim = Array.from({ length: m }, (_, i) =>
    Array.from({ length: n }, (__, j) => 1 - wordEditRatio(oldRows[i].text, newDescs[j].text)),
  );

  /** @type {number[][]} */
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  /** @type {number[][]} */
  const choice = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0)); // 1=match, 2=skipOld, 3=skipNew

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      let best = dp[i - 1][j];
      let act = 2;
      if (dp[i][j - 1] > best) {
        best = dp[i][j - 1];
        act = 3;
      }
      const s = sim[i - 1][j - 1];
      if (s >= 0.35) {
        const matchScore = dp[i - 1][j - 1] + s + 1e-4;
        if (matchScore >= best) {
          best = matchScore;
          act = 1;
        }
      }
      dp[i][j] = best;
      choice[i][j] = act;
    }
  }

  /** @type {{ oldIdx: number, newIdx: number }[]} */
  const anchors = [];
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    const act = choice[i][j];
    if (act === 1) {
      anchors.push({ oldIdx: i - 1, newIdx: j - 1 });
      i--;
      j--;
    } else if (act === 2) {
      i--;
    } else {
      j--;
    }
  }
  anchors.reverse();

  // Zip remaining unmatched slots monotonically inside each gap between anchors.
  /** @type {{ oldIdx: number | null, newIdx: number | null }[]} */
  const pairs = [];
  let prevOld = 0;
  let prevNew = 0;
  for (const anchor of [...anchors, { oldIdx: m, newIdx: n }]) {
    const oldGap = anchor.oldIdx - prevOld;
    const newGap = anchor.newIdx - prevNew;
    const zipCount = Math.min(oldGap, newGap);
    for (let k = 0; k < zipCount; k++) {
      pairs.push({ oldIdx: prevOld + k, newIdx: prevNew + k });
    }
    for (let k = zipCount; k < oldGap; k++) {
      pairs.push({ oldIdx: prevOld + k, newIdx: null });
    }
    for (let k = zipCount; k < newGap; k++) {
      pairs.push({ oldIdx: null, newIdx: prevNew + k });
    }
    if (anchor.oldIdx < m && anchor.newIdx < n) {
      pairs.push({ oldIdx: anchor.oldIdx, newIdx: anchor.newIdx });
    }
    prevOld = anchor.oldIdx + 1;
    prevNew = anchor.newIdx + 1;
  }
  return pairs;
}

/**
 * Sentence-level transcript assembler converting `EngineEvent` streams & chunk/refine
 * results into `CaptionRow` objects with early sentence closing, 1.2 s cross-segment
 * merging, and non-jumping refine alignment.
 */
export class TranscriptAssembler {
  /**
   * @param {{
   *   bus?: { emit: (topic: string, payload: CaptionRow) => void } | null,
   *   onCaption?: (row: CaptionRow, meta: { action: "created" | "updated" | "removed", needsTranslation: boolean, reusedTranslation: boolean, translationDraft?: string }) => void,
   *   onTranslate?: (request: TranslationRequest, row: CaptionRow) => void | Promise<void>,
   *   translationService?: { translate: (req: TranslationRequest) => Promise<TranslationState> },
   *   shouldTranslate?: (text: string, row: CaptionRow) => boolean,
   *   sourceLang?: string,
   *   targetLang?: string,
   *   glossary?: { term: string, translation?: string, aliases?: string[] }[],
   *   mergeGapMs?: number,
   *   refineReuseThreshold?: number,
   *   expectRefine?: boolean,
   *   startedAt?: number,
   *   idPrefix?: string,
   * }} [options]
   */
  constructor(options = {}) {
    this.bus = options.bus === undefined ? speechBus : options.bus;
    this.onCaption = options.onCaption;
    this.onTranslate = options.onTranslate;
    this.translationService = options.translationService;
    this.shouldTranslate = options.shouldTranslate;
    this.sourceLang = options.sourceLang ?? "en";
    this.targetLang = options.targetLang ?? "zh";
    this.glossary = Array.isArray(options.glossary) ? [...options.glossary] : [];
    this.mergeGapMs = options.mergeGapMs ?? DEFAULT_MERGE_GAP_MS;
    this.refineReuseThreshold = options.refineReuseThreshold ?? DEFAULT_REFINE_REUSE_THRESHOLD;
    this.expectRefine = options.expectRefine ?? true;
    this.startedAt = options.startedAt ?? Date.now();
    this.idPrefix = options.idPrefix ?? "row";

    this.#nextRowSeq = 1;
    this.#nextGroupSeq = 1;
    /** @type {CaptionRow[]} */
    this.#rows = [];
    /** @type {Map<string, { index: number, translatedSource?: string, antecedent?: string, pendingSpan?: AudioSpan }>} */
    this.#rowMeta = new Map();
    /** @type {Map<string, { id: string, channel: string, groupId: string, text: string, span: AudioSpan, rev: number, stableChars: number, isEnded: boolean, isFinalSource: boolean, source: "stream" | "chunk" | "refine" | "local", speakerRef: SpeakerRef }>} */
    this.#segments = new Map();
    /** @type {Map<string, { id: string, channel: string, segmentIds: string[], rowIds: string[] }>} */
    this.#groups = new Map();
    /** @type {Map<string, string>} */
    this.#lastGroupByChannel = new Map();
  }

  #nextRowSeq;
  #nextGroupSeq;
  #rows;
  #rowMeta;
  #segments;
  #groups;
  #lastGroupByChannel;
  #translations = new Map();
  #pendingFragments = new Map();
  #superseded = new Set();

  /** @param {{ term: string, translation?: string, aliases?: string[] }[]} glossary */
  setGlossary(glossary) {
    this.glossary = Array.isArray(glossary) ? [...glossary] : [];
  }

  reset() {
    this.cancelTranslations();
    this.#nextRowSeq = 1;
    this.#nextGroupSeq = 1;
    this.#rows = [];
    this.#rowMeta.clear();
    this.#segments.clear();
    this.#groups.clear();
    this.#lastGroupByChannel.clear();
    this.#superseded.clear();
  }

  /** @returns {CaptionRow[]} */
  getRows() {
    return this.#rows.map(snapshotRow);
  }

  /** @param {string} segmentId */
  getStableLiveDraft(segmentId) {
    const seg = this.#segments.get(segmentId);
    if (seg?.source !== "stream" || seg.isEnded || !seg.stableChars) return;
    return { text: seg.text.slice(0, seg.stableChars), span: { ...seg.span } };
  }

  /** @param {string} rowId @returns {CaptionRow | undefined} */
  getRow(rowId) {
    const found = this.#rows[this.#rowMeta.get(rowId)?.index ?? -1];
    return found ? snapshotRow(found) : undefined;
  }

  /**
   * Returns up to `limit` non-partial preceding sentences for translation context.
   * @param {string} rowId
   * @param {number} [limit]
   * @returns {string[]}
   */
  getContext(rowId, limit = 2) {
    const idx = this.#rowMeta.get(rowId)?.index ?? this.#rows.length;
    const out = [];
    for (let i = idx - 1; i >= 0 && out.length < limit; i--) {
      const row = this.#rows[i];
      if (row.status !== "partial" && row.text.trim()) {
        out.unshift(row.text.trim());
      }
    }
    return out;
  }

  /** @param {AudioSpan} span */
  #toWall(span) {
    return {
      start: Math.round(this.startedAt + span.start),
      end: Math.round(this.startedAt + span.end),
    };
  }

  /** @param {string} source */
  #isFinalSource(source) {
    if (source === "refine" || source === "chunk" || source === "local") return true;
    return !this.expectRefine;
  }

  /**
   * @param {CaptionRow} row
   * @param {"created" | "updated" | "removed"} action
   * @param {{ needsTranslation?: boolean, reusedTranslation?: boolean }} [flags]
   */
  #emitCaption(row, action, flags = {}) {
    const snap = snapshotRow(row);
    this.onCaption?.(snap, {
      action,
      needsTranslation: Boolean(flags.needsTranslation),
      reusedTranslation: Boolean(flags.reusedTranslation),
    });
    if (action !== "removed") {
      this.bus?.emit("caption", snap);
    }
    return snap;
  }

  /** @param {CaptionRow} row */
  #triggerTranslation(row, immediate = false) {
    clearTimeout(this.#pendingFragments.get(row.id));
    this.#pendingFragments.delete(row.id);
    if (!immediate && (this.translationService || this.onTranslate) &&
        (this.sourceLang === "en" || this.sourceLang === "auto") && unfinishedEnglish(row.text)) {
      // Show the original immediately, but allow a nearby continuation to
      // replace it before asking the translator to guess at a fragment.
      const source = row.text;
      this.#translations.get(row.id)?.controller.abort();
      this.#pendingFragments.set(row.id, setTimeout(() => {
        this.#pendingFragments.delete(row.id);
        if (row.text === source && row.status !== "partial" && this.#rowMeta.has(row.id)) {
          this.#triggerTranslation(row, true);
        }
      }, 750));
      return;
    }
    const meta = this.#rowMeta.get(row.id);
    if (meta) meta.translatedSource = row.text;
    const request = {
      rowId: row.id,
      sentences: [row.text],
      source: this.sourceLang,
      target: this.targetLang,
      context: this.getContext(row.id, 2),
      glossary: this.glossary.map((g) =>
        g.translation !== undefined
          ? { term: g.term, translation: g.translation }
          : { term: g.term },
      ),
    };
    if (meta) meta.antecedent = LEADING_REFERENCE.test(row.text) ? request.context.at(-1)?.slice(-400) : undefined;
    this.onTranslate?.(request, snapshotRow(row));
    if (this.translationService) {
      this.#translations.get(row.id)?.controller.abort();
      const controller = new AbortController();
      const sourceText = row.text;
      // Drafts go only to the display callback, never the canonical row,
      // caption bus, translation reuse or downstream consumers.
      let draft = "";
      let settled = false;
      const display = text => {
        if (text === draft) return;
        draft = text;
        this.onCaption?.({ ...snapshotRow(row), text: sourceText }, {
          action: "updated", needsTranslation: false, reusedTranslation: false, translationDraft: text,
        });
      };
      const clear = () => {
        settled = true;
        display("");
      };
      controller.signal.addEventListener("abort", clear, { once: true });
      // Even a synchronous transport must publish after the created row.
      const onProgress = text => queueMicrotask(() => {
        if (settled || row.text !== sourceText || row.status === "partial" ||
            this.#translations.get(row.id)?.controller !== controller) return;
        display(text);
      });
      const task = this.translationService
        .translate({ ...request, signal: controller.signal, onProgress })
        .then((state) => {
          clear();
          if (!controller.signal.aborted) this.applyTranslation(row.id, state);
        })
        .catch(() => {
          clear();
          if (!controller.signal.aborted) this.applyTranslation(row.id, {
            status: "error",
            sourceText,
            text: "",
            perSentence: [{ source: sourceText, target: "", cached: false }],
          });
        })
        .finally(() => {
          controller.signal.removeEventListener("abort", clear);
          if (this.#translations.get(row.id)?.controller === controller) this.#translations.delete(row.id);
        });
      this.#translations.set(row.id, { controller, task });
    }
  }

  cancelTranslations() {
    for (const timer of this.#pendingFragments.values()) clearTimeout(timer);
    this.#pendingFragments.clear();
    for (const { controller } of this.#translations.values()) controller.abort();
    this.#translations.clear();
  }

  drainTranslations() {
    for (const id of [...this.#pendingFragments.keys()]) {
      const row = this.#rows[this.#rowMeta.get(id)?.index ?? -1];
      if (row && row.status !== "partial") this.#triggerTranslation(row, true);
    }
    return Promise.allSettled(Array.from(this.#translations.values(), ({ task }) => task));
  }

  /**
   * Applies an asynchronous `TranslationState` to `rowId`, dropping stale responses
   * whose `sourceText` no longer matches the row's active or reused source.
   * @param {string} rowId
   * @param {TranslationState} state
   * @returns {CaptionRow | null}
   */
  applyTranslation(rowId, state) {
    const meta = this.#rowMeta.get(rowId);
    const row = this.#rows[meta?.index ?? -1];
    if (!row || !state) return null;
    if (
      state.sourceText !== row.text &&
      state.sourceText !== meta?.translatedSource
    ) {
      return null;
    }
    row.translation = {
      ...state,
      perSentence: Array.isArray(state.perSentence)
        ? state.perSentence.map((p) => ({ ...p }))
        : [],
      ...(state.guard ? { guard: { ...state.guard } } : {}),
    };
    return this.#emitCaption(row, "updated", {
      needsTranslation: false,
      reusedTranslation: false,
    });
  }

  /**
   * Updates speaker identity on rows overlapping `relabel.segmentIds`.
   * @param {SpeakerRelabel} relabel
   * @returns {CaptionRow[]}
   */
  relabelSpeaker(relabel) {
    if (!relabel || !Array.isArray(relabel.segmentIds) || !relabel.segmentIds.length) {
      return [];
    }
    const targetIds = new Set(relabel.segmentIds);
    const manual = relabel.reason === "user";
    const matches = ref => (manual || ref.source !== "user") && (!ref.id || ref.id === relabel.from);
    const updated = ref => {
      if (manual) return { ...ref, ...relabel.speakerRef, id: relabel.to, source: "user", confirmed: true };
      if (relabel.speakerRef) return normalizeSpeakerRef({ ...relabel.speakerRef, id: relabel.to });
      return { ...ref, id: relabel.to, confirmed: true };
    };
    for (const segId of targetIds) {
      const seg = this.#segments.get(segId);
      if (seg && matches(seg.speakerRef)) seg.speakerRef = updated(seg.speakerRef);
    }
    const changed = [];
    for (const row of this.#rows) {
      if (!row.segmentIds.some((id) => targetIds.has(id))) continue;
      if (matches(row.speakerRef)) {
        row.speakerRef = updated(row.speakerRef);
        changed.push(this.#emitCaption(row, "updated"));
      }
    }
    return changed;
  }

  /**
   * Closes a dangling `partial` tail on `group` when all segments in the group have
   * ended and no subsequent segment can merge into it.
   * @param {{ id: string, channel: string, segmentIds: string[], rowIds: string[] }} group
   * @param {boolean} forceFinal
   */
  #closeDanglingPartial(group, forceFinal = false) {
    if (!group.rowIds.length) return [];
    const segs = group.segmentIds.map((id) => this.#segments.get(id)).filter(Boolean);
    if (!forceFinal && !segs.every((s) => s.isEnded)) return [];

    const allFinalSource = segs.every((s) => s.isFinalSource);
    const nextStatus = forceFinal || allFinalSource ? "final" : "closed";
    const emitted = [];

    for (const rowId of group.rowIds) {
      const meta = this.#rowMeta.get(rowId);
      const row = this.#rows[meta?.index ?? -1];
      if (!row || (row.status !== "partial" && !(forceFinal && row.status === "closed"))) continue;
      if (meta.pendingSpan) {
        row.span = meta.pendingSpan;
        row.wall = this.#toWall(row.span);
        delete meta.pendingSpan;
      }
      row.status = nextStatus;
      const alreadyTranslated = meta?.translatedSource === row.text || row.translation?.sourceText === row.text;
      const needsTranslation = !alreadyTranslated && Boolean(row.text.trim()) && this.shouldTranslate?.(row.text, row) !== false;
      if (needsTranslation) {
        this.#triggerTranslation(row);
      }
      emitted.push(this.#emitCaption(row, "updated", { needsTranslation }));
    }
    return emitted;
  }

  /** A failed batch must not leave a complete live sentence waiting for refinement. */
  finishLive(segmentId) {
    const seg = this.#segments.get(segmentId);
    if (!seg?.isEnded || seg.source !== "stream") return false;
    if (!seg.isFinalSource) {
      seg.isFinalSource = true;
      this.#reconcileGroup(this.#groups.get(seg.groupId), false);
    }
    return true;
  }

  /** Rejected/empty finals must not leave a preview for flush() to promote. */
  discardPartial(segmentId) {
    const seg = this.#segments.get(segmentId);
    if (!seg || seg.isEnded) return;
    seg.text = "";
    seg.isEnded = true;
    seg.isFinalSource = true;
    this.#reconcileGroup(this.#groups.get(seg.groupId), true);
  }

  /**
   * Finalize unfinished rows after both engines have drained.
   * @param {ChannelId} [channel]
   * @returns {CaptionRow[]}
   */
  flush(channel) {
    const out = [];
    for (const group of this.#groups.values()) {
      if (channel && group.channel !== channel) continue;
      out.push(...this.#closeDanglingPartial(group, true));
    }
    return out;
  }

  /**
   * Finds an existing non-final group on `channel` overlapping `span` when a
   * refine pass emits under a fresh `segmentId`.
   * @param {string} channel
   * @param {AudioSpan} span
   */
  #findOverlappingGroup(channel, span) {
    for (const group of this.#groups.values()) {
      if (group.channel !== channel) continue;
      const ids = group.segmentIds.filter((id) => {
        const seg = this.#segments.get(id);
        if (!seg || seg.source === "refine") return false;
        const overlap = Math.min(span.end, seg.span.end) - Math.max(span.start, seg.span.start);
        return overlap > 0 && overlap >= (seg.span.end - seg.span.start) / 2;
      });
      if (ids.length) return { group, ids };
    }
    return null;
  }

  /**
   * Evaluates whether a new segment should merge into `prevGroup`.
   * @param {{ id: string, channel: string, segmentIds: string[], rowIds: string[] }} prevGroup
   * @param {{ id: string, channel: string, span: AudioSpan, speakerRef: SpeakerRef, text: string }} nextSeg
   */
  #canMergeInto(prevGroup, nextSeg) {
    if (!prevGroup || prevGroup.channel !== nextSeg.channel) return false;
    const prevSegId = prevGroup.segmentIds.at(-1);
    const prevSeg = prevSegId ? this.#segments.get(prevSegId) : null;
    if (!prevSeg) return false;
    if (nextSeg.span.start < prevSeg.span.start) return false;
    const gap = nextSeg.span.start - prevSeg.span.end;
    if (gap > this.mergeGapMs) return false;
    // Both native engines number the same gate segments. A short gap can
    // contain a missed draft whose batch result still needs its own slot.
    const previous = NUMBERED_SEGMENT.exec(prevSeg.id);
    const next = NUMBERED_SEGMENT.exec(nextSeg.id);
    if (previous && next && previous[1] === next[1] && Number(next[2]) !== Number(previous[2]) + 1) return false;
    if (!sameSpeaker(prevSeg.speakerRef, nextSeg.speakerRef, prevSeg.channel, nextSeg.channel)) {
      return false;
    }
    const lastRowId = prevGroup.rowIds.at(-1);
    const lastMeta = this.#rowMeta.get(lastRowId);
    const lastRow = this.#rows[lastMeta?.index ?? -1];
    // If punctuation never arrives, respect the next actual gate boundary
    // instead of repeatedly rewriting and translating the entire monologue.
    const lastSpan = lastMeta?.pendingSpan ?? lastRow?.span;
    if (lastSpan && lastSpan.end - lastSpan.start >= DEFAULT_GATE_POLICY.softMaxMs) return false;
    const tailText = lastRow?.text ?? prevSeg.text;
    return endsWithContinuation(tailText) || (gap <= 650 && gap >= -250 &&
      (this.sourceLang === "en" || this.sourceLang === "auto") && resumesEnglish(tailText, nextSeg.text.trim()));
  }

  /**
   * Re-splits and aligns all sentences inside `group` against its existing `CaptionRow`s.
   * @param {{ id: string, channel: string, segmentIds: string[], rowIds: string[] }} group
   * @param {boolean} isRefineUpdate
   * @returns {CaptionRow[]}
   */
  #reconcileGroup(group, isRefineUpdate) {
    const segs = group.segmentIds.map((id) => this.#segments.get(id)).filter(Boolean);
    if (!segs.length) return [];

    // Build concatenated text and per-segment character ranges inside `combined`.
    let combined = "";
    /** @type {{ seg: typeof segs[number], charStart: number, charEnd: number }[]} */
    const ranges = [];
    for (const seg of segs) {
      const segText = seg.text.trim();
      if (!segText) continue;
      if (!combined) {
        combined = segText;
        ranges.push({ seg, charStart: 0, charEnd: combined.length });
      } else {
        const joined = joinSegmentText(combined, segText);
        if (ranges.length) {
          ranges[ranges.length - 1].charEnd = Math.min(ranges[ranges.length - 1].charEnd, joined.prevLength);
        }
        const start = joined.prevLength + joined.joiner.length;
        combined = joined.text;
        ranges.push({ seg, charStart: start, charEnd: combined.length });
      }
    }

    if (!combined && !group.rowIds.length) return [];

    // Compute group-wide stable prefix and finality across concatenated segments.
    let groupStableLimit = 0;
    for (let idx = 0; idx < ranges.length; idx++) {
      const { seg, charStart, charEnd } = ranges[idx];
      if (seg.isEnded) {
        groupStableLimit = idx < ranges.length - 1 ? ranges[idx + 1].charStart : combined.length;
      } else {
        const leadingWs = seg.text.length - seg.text.trimStart().length;
        const effectiveStable = Math.max(0, seg.stableChars - leadingWs);
        const stableInSeg = Math.max(0, Math.min(effectiveStable, charEnd - charStart));
        groupStableLimit = charStart + stableInSeg;
        break;
      }
    }
    const allSegmentsEnded = segs.every((s) => s.isEnded);
    const { sentences, tail } = splitSentences(combined, {
      stableChars: groupStableLimit,
      isFinal: allSegmentsEnded,
    });

    const rawPieces = [
      ...sentences.map((s) => ({ ...s, closedByPunct: true })),
      ...(tail ? [{ ...tail, closedByPunct: false }] : []),
    ];

    /** @type {{ text: string, status: "partial" | "closed" | "final", textSource: "stream" | "chunk" | "refine" | "local", segmentIds: string[], span: AudioSpan, wall: { start: number, end: number }, speakerRef: SpeakerRef }[]} */
    const descriptors = rawPieces.map((piece) => {
      const overlapping = ranges.filter(
        (r) => piece.start < r.charEnd && r.charStart < piece.end,
      );
      const effectiveRanges = overlapping.length ? overlapping : [ranges[ranges.length - 1]];
      const ovSegs = effectiveRanges.map((r) => r.seg);

      const firstRange = effectiveRanges[0];
      const lastRange = effectiveRanges[effectiveRanges.length - 1];
      const firstLen = Math.max(1, firstRange.charEnd - firstRange.charStart);
      const lastLen = Math.max(1, lastRange.charEnd - lastRange.charStart);
      const f0 = Math.max(0, Math.min(1, (piece.start - firstRange.charStart) / firstLen));
      const f1 = Math.max(0, Math.min(1, (piece.end - lastRange.charStart) / lastLen));

      const rawStart =
        f0 === 0
          ? firstRange.seg.span.start
          : Math.round(firstRange.seg.span.start + (firstRange.seg.span.end - firstRange.seg.span.start) * f0);
      const rawEnd =
        f1 === 1
          ? lastRange.seg.span.end
          : Math.round(lastRange.seg.span.start + (lastRange.seg.span.end - lastRange.seg.span.start) * f1);
      const span = { start: rawStart, end: Math.max(rawStart, rawEnd) };

      const allOvFinalSource = ovSegs.every((s) => s.isFinalSource);
      /** @type {"partial" | "closed" | "final"} */
      let status;
      if (piece.closedByPunct) {
        status = allOvFinalSource ? "final" : "closed";
      } else if (allSegmentsEnded && allOvFinalSource) {
        status = "final";
      } else {
        status = "partial";
      }

      const textSource = ovSegs[ovSegs.length - 1].source;
      return {
        text: piece.text,
        status,
        textSource,
        segmentIds: ovSegs.map((s) => s.id),
        span,
        wall: this.#toWall(span),
        speakerRef: pickSpeakerRef(ovSegs.map((s) => s.speakerRef)),
      };
    });

    // A group's rows are contiguous. Only a split or merge shifts later indices.
    let insertAt = this.#rowMeta.get(group.rowIds[0])?.index ?? this.#rows.length;
    // A clip missed by the live engine may first appear as a late batch final.
    // Walk back by whole groups so a multi-sentence group always stays contiguous.
    if (!group.rowIds.length) {
      while (insertAt > 0) {
        const previous = this.#segments.get(this.#rows[insertAt - 1].segmentIds[0]);
        const prior = this.#groups.get(previous?.groupId);
        if (!prior?.rowIds.length || this.#rows[insertAt - prior.rowIds.length].span.start <= segs[0].span.start) break;
        insertAt -= prior.rowIds.length;
      }
    }
    const oldRows = this.#rows.slice(insertAt, insertAt + group.rowIds.length);

    /** @type {{ oldRow: CaptionRow | null, desc: typeof descriptors[number] | null, split?: boolean }[]} */
    let mapping;
    if (isRefineUpdate && oldRows.length && descriptors.length) {
      mapping = alignRefineRows(oldRows, descriptors).map(({ oldIdx, newIdx, split = false }) => ({
        oldRow: oldIdx !== null ? oldRows[oldIdx] : null,
        desc: newIdx !== null ? descriptors[newIdx] : null,
        split,
      }));
    } else {
      const maxLen = Math.max(oldRows.length, descriptors.length);
      mapping = Array.from({ length: maxLen }, (_, k) => ({
        oldRow: k < oldRows.length ? oldRows[k] : null,
        desc: k < descriptors.length ? descriptors[k] : null,
      }));
    }

    /** @type {CaptionRow[]} */
    const nextGroupRows = [];
    /** @type {{ row: CaptionRow, action: "created" | "updated", needsTranslation: boolean, reusedTranslation: boolean }[]} */
    const pendingEmits = [];
    /** @type {CaptionRow[]} */
    const revised = [];
    /** @type {CaptionRow[]} */
    const removedRows = [];

    for (const pair of mapping) {
      if (pair.oldRow && !pair.desc) {
        removedRows.push(pair.oldRow);
        clearTimeout(this.#pendingFragments.get(pair.oldRow.id));
        this.#pendingFragments.delete(pair.oldRow.id);
        this.#translations.get(pair.oldRow.id)?.controller.abort();
        this.#rowMeta.delete(pair.oldRow.id);
        continue;
      }

      const desc = /** @type {typeof descriptors[number]} */ (pair.desc);

      if (!pair.oldRow) {
        const id = `${this.idPrefix}_${this.#nextRowSeq++}`;
        /** @type {CaptionRow} */
        const created = {
          id,
          segmentIds: desc.segmentIds,
          text: desc.text,
          status: desc.status,
          textSource: desc.textSource,
          span: desc.span,
          wall: desc.wall,
          speakerRef: desc.speakerRef,
        };
        this.#rowMeta.set(id, { index: insertAt + nextGroupRows.length });
        nextGroupRows.push(created);
        pendingEmits.push({
          row: created,
          action: "created",
          needsTranslation: created.status !== "partial",
          reusedTranslation: false,
        });
        continue;
      }

      const row = pair.oldRow;
      const meta = this.#rowMeta.get(row.id);

      const prevText = row.text;
      const prevStatus = row.status;
      const prevSource = row.textSource;
      const prevSegIds = row.segmentIds;
      const prevSpan = row.span;
      const prevSpk = row.speakerRef;

      const textChanged = prevText !== desc.text;
      if (isRefineUpdate && textChanged && prevStatus !== "partial" && desc.status !== "partial") {
        revised.push(row);
      }
      const statusChanged = prevStatus !== desc.status;
      // Character-based timing estimates drift as every new word arrives.
      // Keep them internally for flush(). Only resync a provisional timestamp
      // early if the next sentence would otherwise sort ahead of this one.
      const next = descriptors[nextGroupRows.length + 1];
      const wouldReorder = next && prevSpan.start >= next.span.start;
      const spanChanged = prevSpan.start !== desc.span.start || prevSpan.end !== desc.span.end;
      const metaChanged =
        prevSource !== desc.textSource ||
        (spanChanged && (allSegmentsEnded || isRefineUpdate || wouldReorder)) ||
        prevSegIds.length !== desc.segmentIds.length ||
        prevSegIds.some((id, idx) => id !== desc.segmentIds[idx]) ||
        prevSpk.id !== desc.speakerRef.id ||
        prevSpk.confirmed !== desc.speakerRef.confirmed ||
        prevSpk.name !== desc.speakerRef.name;

      let needsTranslation = false;
      let reusedTranslation = false;

      if (desc.status === "partial") {
        clearTimeout(this.#pendingFragments.get(row.id));
        this.#pendingFragments.delete(row.id);
        if (textChanged) this.#translations.get(row.id)?.controller.abort();
        if (textChanged && row.translation) delete row.translation;
        if (textChanged && meta.translatedSource) delete meta.translatedSource;
      } else if (prevStatus === "partial") {
        // Transitioning partial -> closed/final always translates the closed sentence.
        if (textChanged && row.translation) delete row.translation;
        needsTranslation = true;
      } else {
        // Previously closed/final row updated by refine or extended merge.
        const baselineSource = row.translation?.sourceText ?? meta.translatedSource ?? prevText;
        const hadTranslation = Boolean(row.translation || meta.translatedSource);
        // A later sentence's deltas must not keep restarting this row's 750 ms timer.
        if (!textChanged && (hadTranslation || this.#pendingFragments.has(row.id))) {
          reusedTranslation = false;
          needsTranslation = false;
        } else if (
          isRefineUpdate && !pair.split &&
          row.translation?.status === "final" &&
          canReuseRowTranslation(baselineSource, desc.text, {
            threshold: this.refineReuseThreshold,
            glossary: this.glossary,
          })
        ) {
          reusedTranslation = true;
          needsTranslation = false;
        } else {
          if (row.translation) delete row.translation;
          delete meta.translatedSource;
          needsTranslation = true;
        }
      }

      row.segmentIds = desc.segmentIds;
      row.text = desc.text;
      row.status = desc.status;
      row.textSource = desc.textSource;
      row.speakerRef = desc.speakerRef;
      nextGroupRows.push(row);

      if (textChanged || statusChanged || metaChanged || needsTranslation) {
        row.span = desc.span;
        row.wall = desc.wall;
        delete meta.pendingSpan;
        pendingEmits.push({
          row,
          action: "updated",
          needsTranslation,
          reusedTranslation,
        });
      } else {
        meta.pendingSpan = spanChanged ? desc.span : undefined;
      }
    }

    if (oldRows.length !== nextGroupRows.length || removedRows.length) {
      this.#rows.splice(insertAt, oldRows.length, ...nextGroupRows);
      group.rowIds = nextGroupRows.map((r) => r.id);
      for (let i = insertAt; i < this.#rows.length; i++) this.#rowMeta.get(this.#rows[i].id).index = i;
    }

    // A refinement can correct the referent while the next sentence stays
    // identical. Use only its actual previous context, never new live deltas.
    // Route the refresh through the ordinary cancellation and language checks.
    for (const prior of revised) {
      const next = this.#rows[this.#rowMeta.get(prior.id).index + 1];
      if (!next || next.status === "partial" || !LEADING_REFERENCE.test(next.text)) continue;
      const meta = this.#rowMeta.get(next.id);
      if (!meta?.antecedent || !meta.translatedSource || (next.translation && next.translation.status !== "final")) continue;
      if (canReuseRowTranslation(meta.antecedent, prior.text.trim().slice(-400), {
        threshold: this.refineReuseThreshold, glossary: this.glossary,
      })) continue;
      const item = pendingEmits.find(entry => entry.row === next);
      if (item?.needsTranslation) continue;
      delete next.translation;
      if (item) {
        item.needsTranslation = true;
        item.reusedTranslation = false;
      } else {
        pendingEmits.push({ row: next, action: "updated", needsTranslation: true, reusedTranslation: false });
      }
    }

    for (const removed of removedRows) {
      this.#emitCaption(removed, "removed");
    }

    const emitted = [];
    for (const item of pendingEmits) {
      if (item.row.status !== "partial" && this.shouldTranslate?.(item.row.text, item.row) === false) {
        // A refinement can change the detected language. Stop both the
        // fragment timer and any in-flight result for the previous wording.
        const id = item.row.id;
        this.#translations.get(id)?.controller.abort();
        clearTimeout(this.#pendingFragments.get(id));
        this.#pendingFragments.delete(id);
        delete item.row.translation;
        delete this.#rowMeta.get(id).translatedSource;
        item.needsTranslation = item.reusedTranslation = false;
      }
      if (item.needsTranslation) {
        this.#triggerTranslation(item.row);
      }
      emitted.push(
        this.#emitCaption(item.row, item.action, {
          needsTranslation: item.needsTranslation,
          reusedTranslation: item.reusedTranslation,
        }),
      );
    }

    return emitted;
  }

  /**
   * Consumes an `EngineEvent` and optional `SpeakerRef`, emitting created/updated
   * `CaptionRow`s in place.
   * @param {EngineEvent} event
   * @param {SpeakerRef} [speakerRef]
   * @param {{ channel?: ChannelId, matchBySpan?: boolean, replaceTruncatedRefine?: boolean }} [meta]
   * @returns {CaptionRow[]}
   */
  push(event, speakerRef, meta = {}) {
    if (!event || this.#superseded.has(event.segmentId) || (event.type !== "partial" && event.type !== "final")) {
      return [];
    }

    const channel = meta.channel ?? inferChannel(event.segmentId) ?? "default";
    const normSpeaker = normalizeSpeakerRef(
      speakerRef,
      event.type === "final" ? event.speaker : undefined,
    );
    const text = String(event.text ?? "");
    // An empty refinement is not a replacement, even for direct callers
    // without the coordinator's rejection handler or with a different ID.
    if (event.type === "final" && event.source === "refine" && !text.trim()) return [];
    const isEnded = event.type === "final";
    const source = event.type === "final" ? event.source : "stream";
    const isFinalSource = event.type === "final" ? this.#isFinalSource(event.source) : false;
    const stableChars =
      event.type === "final"
        ? text.length
        : Math.max(0, Math.min(Number(event.stableChars) || 0, text.length));

    let seg = this.#segments.get(event.segmentId);
    let group = seg ? this.#groups.get(seg.groupId) : undefined;

    if (!seg && meta.matchBySpan !== false && event.type === "final" && event.source === "refine") {
      const matched = this.#findOverlappingGroup(channel, event.span);
      if (matched) {
        const { group: target, ids } = matched;
        const index = target.segmentIds.indexOf(ids[0]);
        for (const oldId of ids) {
          this.#segments.delete(oldId);
          this.#superseded.add(oldId);
        }
        target.segmentIds = target.segmentIds.filter(id => !this.#superseded.has(id));
        target.segmentIds.splice(index, 0, event.segmentId);
        this.#segments.set(event.segmentId, {
          id: event.segmentId,
          channel,
          groupId: target.id,
          text,
          span: { ...event.span },
          rev: event.rev,
          stableChars,
          isEnded: true,
          isFinalSource: true,
          source: "refine",
          speakerRef: normSpeaker,
        });
        return this.#reconcileGroup(target, true);
      }
    }

    if (seg) {
      // Revisions are local to an engine. The pipeline can explicitly select
      // a complete live final when the second pass returned only a fragment.
      const repair = meta.replaceTruncatedRefine === true && seg.source === "refine" &&
        event.type === "final" && event.source === "stream";
      if (!repair && seg.source === "refine" && (source !== "refine" || event.rev <= seg.rev)) return [];
      // Ignore stale partial revisions or partial arriving after segment already ended.
      if (event.type === "partial" && (seg.isEnded || event.rev < seg.rev)) {
        return [];
      }
      if (!repair && event.type === "final" && event.source !== "refine" && seg.isFinalSource && event.rev < seg.rev) {
        return [];
      }
      const isRefineUpdate = repair || (event.type === "final" && event.source === "refine");
      seg.text = text;
      seg.span = { ...event.span };
      seg.rev = event.rev;
      seg.stableChars = stableChars;
      seg.isEnded = isEnded;
      seg.isFinalSource = seg.isFinalSource || isFinalSource;
      seg.source = source;
      if ((speakerRef || (event.type === "final" && event.speaker)) &&
          (seg.speakerRef.source !== "user" || normSpeaker.source === "user")) {
        seg.speakerRef = normSpeaker;
      }
      return group ? this.#reconcileGroup(group, isRefineUpdate) : [];
    }

    // Brand new segment: decide whether to merge into the latest group on this channel.
    const prevGroupId = this.#lastGroupByChannel.get(channel);
    const prevGroup = prevGroupId ? this.#groups.get(prevGroupId) : undefined;

    if (prevGroup && this.#canMergeInto(prevGroup, { id: event.segmentId, channel, span: event.span, speakerRef: normSpeaker, text })) {
      group = prevGroup;
      group.segmentIds.push(event.segmentId);
    } else {
      const last = this.#segments.get(prevGroup?.segmentIds.at(-1));
      const late = last && event.span.start < last.span.start;
      if (prevGroup && !late) this.#closeDanglingPartial(prevGroup, false);
      const groupId = `grp_${this.#nextGroupSeq++}`;
      group = {
        id: groupId,
        channel,
        segmentIds: [event.segmentId],
        rowIds: [],
      };
      this.#groups.set(groupId, group);
      if (!late) this.#lastGroupByChannel.set(channel, groupId);
    }

    this.#segments.set(event.segmentId, {
      id: event.segmentId,
      channel,
      groupId: group.id,
      text,
      span: { ...event.span },
      rev: event.rev,
      stableChars,
      isEnded,
      isFinalSource,
      source,
      speakerRef: normSpeaker,
    });

    return this.#reconcileGroup(group, event.type === "final" && event.source === "refine");
  }
}
