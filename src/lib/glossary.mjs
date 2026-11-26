// Glossary terms in live speech: exact mentions, and misrecognized ones found
// by how they sound ("cuber netties" → Kubernetes, "红蒙" → 鸿蒙). Shared by
// the server (translation prompts) and the browser (highlighting in the
// transcript).

/**
 * @typedef {{ id: string, term: string, aliases?: string[], translation?: string,
 *   definition?: string, source?: "doc" | "user", docId?: string, docName?: string }} GlossaryEntry
 * @typedef {{ entry: GlossaryEntry, form: string, start: number, end: number, exact: boolean }} TermMatch
 */

import { mentionedName } from "./addressed.mjs";
import { PINYIN } from "./pinyin-data.mjs";

const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Lowercase without accents, one character for one, so positions still line up. */
export function foldSameLength(text) {
  let out = "";
  for (const ch of text) {
    const folded = ch.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
    out += folded.length === ch.length ? folded : ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
  }
  return out;
}

/**
 * Rough sound of Latin words: a consonant skeleton with common spelling
 * variants merged, so speech-recognition misspellings meet the real term.
 */
export function soundKey(text) {
  let w = foldSameLength(text).replace(/[^a-z]/g, "");
  if (!w) return "";
  w = w
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/[cq]/g, "k")
    .replace(/x/g, "ks")
    .replace(/z/g, "s")
    .replace(/dg/g, "j")
    .replace(/(?<=.)[hw]/g, "")
    .replace(/v/g, "f");
  return (w[0] + w.slice(1).replace(/[aeiouy]/g, "")).replace(/(.)\1+/g, "$1");
}

/**
 * A pinyin syllable with the sounds speech recognition (and many speakers)
 * mix up merged: zh/z, ch/c, sh/s, n/l, and -ang/-an, -eng/-en, -ing/-in.
 */
export function fuzzySyllable(syllable) {
  return syllable
    .replace(/^([zcs])h/, "$1")
    .replace(/^n(?!g)/, "l")
    .replace(/([aei])ng$/, "$1n");
}

/** @type {Map<string, { exact: string[], fuzzy: string[] }> | undefined} */
let readings;
/** The readings of a Chinese character without tones, or undefined if unknown. */
export function pinyinOf(char) {
  if (!readings) {
    readings = new Map();
    for (const group of PINYIN.split(",")) {
      const space = group.indexOf(" ");
      const syllable = group.slice(0, space);
      const fuzzy = fuzzySyllable(syllable);
      for (const ch of group.slice(space + 1)) {
        const known = readings.get(ch);
        if (!known) readings.set(ch, { exact: [syllable], fuzzy: [fuzzy] });
        else {
          known.exact.push(syllable);
          if (!known.fuzzy.includes(fuzzy)) known.fuzzy.push(fuzzy);
        }
      }
    }
  }
  return readings.get(char);
}

const shares = (a, b) => a.some((x) => b.includes(x));

/**
 * Whether `heard` could be a Chinese term misrecognized: same length, at least
 * one character right, and every other character sounding the same. Two-character
 * terms need the same syllables; longer ones may differ in the sounds that
 * `fuzzySyllable` merges.
 * @param {string} heard
 * @param {{ chars: string, sounds: { exact: string[], fuzzy: string[] }[] }} term
 */
function soundsLike(heard, term) {
  const n = term.chars.length;
  let same = 0;
  for (let j = 0; j < n; j++) {
    if (heard[j] === term.chars[j]) {
      same++;
      continue;
    }
    const sound = pinyinOf(heard[j]);
    if (!sound) return false;
    if (!(n === 2 ? shares(sound.exact, term.sounds[j].exact) : shares(sound.fuzzy, term.sounds[j].fuzzy)))
      return false;
  }
  return same >= 1 && same < n;
}

function distance(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    prev = cur;
  }
  return prev[b.length];
}

const forms = (e) =>
  [e.term, ...(e.aliases ?? [])].filter(
    (f) => typeof f === "string" && f.trim().length >= 2,
  );

/** Lookup structures per glossary, rebuilt only when the list changes. */
const indexes = new WeakMap();
function indexOf(entries) {
  let index = indexes.get(entries);
  if (index) return index;
  index = { exact: [], sound: new Map(), spelled: [], han: new Map() };
  for (const entry of entries)
    for (const form of forms(entry)) {
      const folded = foldSameLength(form.trim());
      if (CJK.test(folded)) {
        index.exact.push({ entry, form, cjk: true, folded });
        // Chinese terms are also found by sound when every character has a
        // known reading (one code unit each, so positions line up).
        const sounds = [...folded].map(pinyinOf);
        if (sounds.length >= 2 && sounds.length === folded.length && sounds.every(Boolean))
          // Looked up by how the first character sounds.
          for (const key of sounds[0].fuzzy) {
            const list = index.han.get(key) ?? [];
            list.push({ entry, form, chars: folded, sounds });
            index.han.set(key, list);
          }
        continue;
      }
      const words = folded.match(WORD) ?? [];
      if (!words.length) continue;
      const joined = words.join("");
      index.exact.push({
        entry,
        form,
        cjk: false,
        // Letters of the term in order, with only spaces or hyphens between
        // ("Sales Force" is Salesforce), plurals included.
        pattern: new RegExp(
          `(?<![\\p{L}\\p{N}])${[...joined].map(escape).join("[\\s\\-]*")}(?:e?s)?(?![\\p{L}\\p{N}])`,
          "gu",
        ),
      });
      if (joined.length < 5) continue;
      const key = soundKey(joined);
      if (key.length >= 4) {
        const list = index.sound.get(key) ?? [];
        list.push({ entry, form, words: words.length });
        index.sound.set(key, list);
      }
      if (joined.length >= 6)
        index.spelled.push({ entry, form, joined, words: words.length });
    }
  indexes.set(entries, index);
  return index;
}

/**
 * Glossary terms found in `text`, in order, without overlaps. Exact matches
 * ignore case, accents and spacing; inexact ones (`exact: false`) sound like
 * the term or are one letter off.
 * @param {string} text
 * @param {GlossaryEntry[]} entries
 * @returns {TermMatch[]}
 */
export function findTerms(text, entries) {
  if (!text || !entries?.length) return [];
  const index = indexOf(entries);
  const folded = foldSameLength(text);
  /** @type {TermMatch[]} */
  const found = [];
  for (const item of index.exact) {
    if (item.cjk) {
      for (let at = folded.indexOf(item.folded); at >= 0; at = folded.indexOf(item.folded, at + 1))
        found.push({ entry: item.entry, form: item.form, start: at, end: at + item.folded.length, exact: true });
      continue;
    }
    item.pattern.lastIndex = 0;
    for (const m of folded.matchAll(item.pattern))
      found.push({ entry: item.entry, form: item.form, start: m.index, end: m.index + m[0].length, exact: true });
  }
  // Runs of 1-4 words, compared by sound and by spelling.
  const words = [...folded.matchAll(WORD)].map((m) => ({
    text: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
  if (index.sound.size || index.spelled.length)
    for (let i = 0; i < words.length; i++)
      for (let n = 1; n <= 4 && i + n <= words.length; n++) {
        const run = words.slice(i, i + n);
        const joined = run.map((w) => w.text).join("");
        if (joined.length < 5) continue;
        const span = { start: run[0].start, end: run[n - 1].end };
        for (const hit of index.sound.get(soundKey(joined)) ?? [])
          if (Math.abs(hit.words - n) <= 2)
            found.push({ entry: hit.entry, form: hit.form, ...span, exact: false });
        for (const hit of index.spelled)
          if (Math.abs(hit.words - n) <= 1 && distance(joined, hit.joined) <= 1)
            found.push({ entry: hit.entry, form: hit.form, ...span, exact: false });
      }
  // Chinese terms written with characters that sound the same ("红蒙" → 鸿蒙).
  if (index.han.size)
    for (let at = 0; at < folded.length - 1; at++) {
      const sound = pinyinOf(folded[at]);
      if (!sound) continue;
      const tried = new Set();
      for (const key of sound.fuzzy)
        for (const term of index.han.get(key) ?? []) {
          if (tried.has(term)) continue;
          tried.add(term);
          const end = at + term.chars.length;
          if (end <= folded.length && soundsLike(folded.slice(at, end), term))
            found.push({ entry: term.entry, form: term.form, start: at, end, exact: false });
        }
    }
  // Exact before inexact, longer before shorter; then drop overlaps.
  found.sort(
    (a, b) =>
      Number(b.exact) - Number(a.exact) ||
      b.end - b.start - (a.end - a.start) ||
      a.start - b.start,
  );
  /** @type {TermMatch[]} */
  const kept = [];
  for (const m of found)
    if (!kept.some((k) => m.start < k.end && k.start < m.end)) kept.push(m);
  return kept.sort((a, b) => a.start - b.start);
}

/** Splits text into plain runs and term matches, for rendering. */
export function splitByTerms(text, matches) {
  /** @type {({ text: string } | { text: string, match: TermMatch })[]} */
  const parts = [];
  let at = 0;
  for (const m of matches) {
    if (m.start > at) parts.push({ text: text.slice(at, m.start) });
    parts.push({ text: text.slice(m.start, m.end), match: m });
    at = m.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/**
 * Extra instructions for the translator: the glossary terms heard in this
 * sentence and the user's names, or "" when there are none.
 * @param {string} text
 * @param {GlossaryEntry[]} entries
 * @param {string[]} names
 */
export function glossaryInstructions(text, entries, names = []) {
  const seen = new Set();
  const lines = [];
  for (const m of findTerms(text, entries)) {
    if (seen.has(m.entry.id) || lines.length >= 12) continue;
    seen.add(m.entry.id);
    const to = m.entry.translation?.trim() || m.entry.term;
    lines.push(
      `- ${m.exact ? "" : `(heard as "${text.slice(m.start, m.end)}") `}"${m.entry.term}" → "${to}"`,
    );
  }
  const heardNames = names.filter((n) => mentionedName(text, [n]));
  let out = "";
  if (lines.length)
    out += `\nGLOSSARY: translate these terms exactly as given. Speech recognition may have misheard a term; where marked "heard as", it is probably that term: translate the intended term unless the sentence clearly means something else.\n${lines.join("\n")}`;
  if (heardNames.length)
    out += `\nThe user is called ${heardNames.map((n) => `"${n}"`).join(", ")}: copy these names exactly as written, letter for letter; never translate or transliterate them.`;
  return out;
}

/** One entry from user input or a model, trimmed and bounded; null if unusable. */
export function cleanEntry(value) {
  if (!value || typeof value !== "object") return null;
  const str = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const term = str(value.term, 80);
  if (term.length < 2) return null;
  const aliases = Array.isArray(value.aliases)
    ? [...new Set(value.aliases.map((a) => str(a, 80)).filter((a) => a.length >= 2 && a !== term))].slice(0, 4)
    : [];
  return {
    term,
    aliases,
    translation: str(value.translation, 80),
    definition: str(value.definition, 240),
  };
}

/** Same term, ignoring case, accents and spacing. */
export const termKey = (term) =>
  foldSameLength(term).replace(/[\s\-_.'’]+/g, "");
