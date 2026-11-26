import { CJK_CHAR } from "./languages.mjs";

const key = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// Chinese, Japanese and Korean recognizers return text without spaces, so each
// character is a token; CJK punctuation stands alone. Latin words keep their
// attached punctuation, exactly as splitting on whitespace did.
const CJK_PUNCT = /[　-〿＀-￯]/u;
const TOKEN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]+/gu;
export const tokenize = (text) => text.match(TOKEN) ?? [];
const wide = (ch) => !!ch && (CJK_CHAR.test(ch) || CJK_PUNCT.test(ch));
/** Rebuild text from tokens: no spaces between CJK characters. */
export function joinTokens(tokens) {
  let out = "";
  for (const token of tokens) {
    if (out && !(wide(out.at(-1)) && wide(token[0]))) out += " ";
    out += token;
  }
  return out;
}
const SENTENCE_END = /[.!?。！？]["')\]」』”’）】]*$/u;
const CLAUSE_END = /[,;:，；：、]$/u;
const CONJUNCTION = /^(and|but|because|so|then|which|when|et|mais|parce|donc|puis|alors|quand)$/i;
// About five seconds of speech either way.
const maxTokens = (words) =>
  words.filter((w) => CJK_CHAR.test(w)).length * 2 > words.length ? 40 : 22;

// Align recognizer revisions, so inserting/removing an earlier word does not
// make an already published prefix reappear when the final result arrives.
function align(before, after) {
  let prefix = 0,
    suffix = 0;
  while (
    prefix < Math.min(before.length, after.length) &&
    key(before[prefix]) === key(after[prefix])
  )
    prefix++;
  while (
    suffix < Math.min(before.length, after.length) - prefix &&
    key(before[before.length - 1 - suffix]) ===
      key(after[after.length - 1 - suffix])
  )
    suffix++;
  const a = before.slice(prefix, before.length - suffix),
    b = after.slice(prefix, after.length - suffix);
  const rows = Array.from(
    { length: a.length + 1 },
    () => new Uint16Array(b.length + 1),
  );
  for (let i = 0; i <= a.length; i++) rows[i][0] = i;
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + (key(a[i - 1]) === key(b[j - 1]) ? 0 : 1),
      );
  const middle = [];
  let i = a.length,
    j = b.length;
  while (i || j) {
    if (
      i &&
      j &&
      rows[i][j] ===
        rows[i - 1][j - 1] + (key(a[i - 1]) === key(b[j - 1]) ? 0 : 1)
    ) {
      middle.push({ position: prefix + i - 1, oldIndex: prefix + i - 1 });
      i--;
      j--;
    } else if (i && rows[i][j] === rows[i - 1][j] + 1) i--;
    else {
      middle.push({ position: prefix + i, oldIndex: -1 });
      j--;
    }
  }
  return [
    ...Array.from({ length: prefix }, (_, n) => ({ position: n, oldIndex: n })),
    ...middle.reverse(),
    ...Array.from({ length: suffix }, (_, n) => ({
      position: before.length - suffix + n,
      oldIndex: before.length - suffix + n,
    })),
  ];
}

export class LiveTranscriptSegmenter {
  constructor(onSegment) {
    this.onSegment = onSegment;
    this.tracks = new Map();
    this.finalThrough = -1;
  }

  update(results, now = performance.now()) {
    for (let index = this.finalThrough + 1; index < results.length; index++) {
      const result = results[index];
      const words = tokenize(result.text);
      const state = this.tracks.get(index) || {
        words: [],
        ages: [],
        consumed: 0,
        since: now,
        changed: now,
      };
      if (words.join(" ") !== state.words.join(" ")) {
        const mapping = align(state.words, words);
        const consumed = mapping.filter(
          (m) => m.position < state.consumed,
        ).length;
        const ages = mapping.map((m, i) =>
          m.oldIndex >= 0 && key(words[i]) === key(state.words[m.oldIndex])
            ? state.ages[m.oldIndex]
            : now,
        );
        if (state.consumed >= state.words.length) state.since = now;
        Object.assign(state, { words, ages, consumed, changed: now });
      }
      this.tracks.set(index, state);
      this.publish(state, now, result.final);
      if (result.final) {
        this.tracks.delete(index);
        this.finalThrough = index;
      }
    }
    // An interim result may be withdrawn by the browser.
    for (const index of this.tracks.keys())
      if (index >= results.length) this.tracks.delete(index);
    return this.interim();
  }

  tick(now = performance.now()) {
    for (const state of this.tracks.values()) this.publish(state, now, false);
    return this.interim();
  }

  publish(state, now, final) {
    while (state.consumed < state.words.length) {
      const start = state.consumed;
      const paused = now - state.changed >= 1200;
      let end = start;
      while (
        end < state.words.length &&
        (final || now - state.ages[end] >= 600)
      )
        end++;
      if (!final && !paused) end = Math.min(end, state.words.length - 2);
      if (end <= start) break;
      const limit = maxTokens(state.words);
      const sentence = state.words.findIndex(
        (word, i) =>
          i >= start + 2 &&
          i < Math.min(end, start + limit) &&
          SENTENCE_END.test(word),
      );
      let cut = sentence >= 0 ? sentence + 1 : 0;
      const due = now - state.since >= 4500;
      if (!cut && (final || paused || due || end - start >= limit)) {
        cut = Math.min(end, start + limit);
        // Prefer a nearby clause boundary when making a length/time split.
        if (cut < state.words.length) {
          for (let i = cut - 1; i >= start + 7; i--)
            if (
              CLAUSE_END.test(state.words[i]) ||
              CONJUNCTION.test(state.words[i + 1] || "")
            ) {
              cut = i + 1;
              break;
            }
        }
      }
      if (!cut) break;
      state.consumed = cut;
      state.since = now;
      this.onSegment(joinTokens(state.words.slice(start, cut)));
    }
  }

  interim() {
    return joinTokens(
      [...this.tracks.values()].flatMap((s) => s.words.slice(s.consumed)),
    );
  }

  flush() {
    for (const state of this.tracks.values())
      this.publish(state, performance.now(), true);
    this.tracks.clear();
    this.finalThrough = -1;
  }
}
