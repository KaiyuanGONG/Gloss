// Only consume the formal translation stream. A stable-looking ASR preview can
// still change an amount or a negation once the speaker finishes.
const NUMBER = /[\p{N}\p{Sc}]|[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟]+(?=[十百千万亿个名元万块美人天次岁％%])|\b(?:usd|eur|cny|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|deux|trois|quatre|cinq|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingt|trente|quarante|cinquante|soixante|cent|mille|millions?|milliards?)\b/iu;
const ABBREVIATION = /(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|st|mme|mlle|etc|vs)|\b\p{L})\.$/iu;
const BOUNDARY = /[。！？!?؟।；;,，.]([”’」』»）)"]*)/gu;

/** Split only at pronounceable boundaries. Periods in initials, abbreviations,
 * decimals, domains and ellipses should not send half a token to the voice. */
function phrases(text, final) {
  const found = [];
  let start = 0;
  for (const match of text.matchAll(BOUNDARY)) {
    const end = match.index + match[0].length;
    const phrase = text.slice(start, end).trim();
    const mark = match[0][0];
    if (mark === ".") {
      if ((!final && end === text.length) || (end < text.length && !/\s/u.test(text[end])) ||
          /[.\d]/u.test(text[match.index - 1] ?? "") ||
          ABBREVIATION.test(text.slice(start, match.index + 1))) continue;
    }
    if (mark === "," || mark === "，") {
      if (mark === "," && !/\s/u.test(text[end] ?? "")) continue;
      const minimum = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(phrase) ? 9 : 22;
      if (phrase.length < minimum) continue;
    }
    // Keep an amount and the following correction together until done. Holding
    // later phrases too preserves the speaker's order.
    if (!final && NUMBER.test(phrase)) break;
    if (!/[\p{L}\p{N}]/u.test(phrase)) continue;
    found.push({ text: phrase, end });
    start = end;
  }
  const tail = text.slice(start).trim();
  if (final && /[\p{L}\p{N}]/u.test(tail)) found.push({ text: tail, end: text.length });
  return found;
}

/** One cursor per utterance and target language. The transport can reset and
 * emit the same prefix again; only new phrases should reach the audio queue. */
export class TranslationSpeechCursor {
  prefix = "";
  count = 0;
  finished = false;

  take(text, final = false) {
    if (!text || this.finished) return [];
    if (final) this.finished = true;
    const continues = text.startsWith(this.prefix);
    if (!continues && !final) return [];
    const rest = continues ? text.slice(this.prefix.length) : text;
    const all = phrases(rest, final);
    // If a retry rephrases already heard material, wait for the full result
    // and resume after the corresponding full phrases.
    const fresh = continues ? all : all.slice(this.count);
    if (fresh.length) {
      this.count += fresh.length;
      this.prefix = (continues ? this.prefix : "") + rest.slice(0, fresh.at(-1).end);
    }
    return fresh.map(part => part.text);
  }
}

/** Fits a call to the local voice endpoint, preferably breaking after a phrase.
 * The server limit counts UTF-16 code units; keep surrogate pairs together. */
export function nextSpeechChunk(text) {
  const max = 480;
  if (text.length <= max) return { first: text, rest: "" };
  const window = text.slice(0, max);
  const breaks = [...window.matchAll(/[。！？!?；;，,]\s*|\s+/gu)];
  const last = breaks.at(-1);
  let end = last && last.index >= max / 2 ? last.index + last[0].length : max;
  if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
  return { first: text.slice(0, end).trimEnd(), rest: text.slice(end).trimStart() };
}
