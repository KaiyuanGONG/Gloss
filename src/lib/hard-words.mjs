// Difficult words in a sentence the user can follow without a translation:
// the model glosses a few of them, the transcript shows each gloss above its
// word. Shared by the server (to check the model's JSON) and the browser.

/**
 * @typedef {{ w: string, t: string }} HardWord
 * @typedef {{ start: number, end: number, t: string }} PlacedWord
 */

/** At most 5 glosses that actually occur in the sentence. */
export function cleanNotes(value, text) {
  const words = Array.isArray(value?.words) ? value.words : [];
  const lower = text.toLowerCase();
  /** @type {HardWord[]} */
  const out = [];
  for (const item of words) {
    const w = typeof item?.w === "string" ? item.w.trim().slice(0, 60) : "";
    const t = typeof item?.t === "string" ? item.t.trim().slice(0, 40) : "";
    if (w.length < 2 || !t || !lower.includes(w.toLowerCase())) continue;
    if (out.some((o) => o.w.toLowerCase() === w.toLowerCase())) continue;
    out.push({ w, t });
    if (out.length >= 5) break;
  }
  return out;
}

const LETTER = /[\p{L}\p{N}]/u;

/**
 * Where each glossed word is: its first whole-word match, without overlaps.
 * @param {string} text
 * @param {HardWord[]} notes
 * @returns {PlacedWord[]}
 */
export function placeNotes(text, notes = []) {
  const lower = text.toLowerCase();
  /** @type {PlacedWord[]} */
  const placed = [];
  for (const { w, t } of notes) {
    const needle = w.toLowerCase();
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
      const end = at + needle.length;
      const whole =
        !LETTER.test(lower[at - 1] ?? "") && !LETTER.test(lower[end] ?? "");
      if (!whole || placed.some((p) => at < p.end && p.start < end)) continue;
      placed.push({ start: at, end, t });
      break;
    }
  }
  return placed.sort((a, b) => a.start - b.start);
}
