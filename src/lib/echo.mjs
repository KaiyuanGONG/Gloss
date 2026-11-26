// With microphone and computer audio captured together, a microphone near the
// speakers hears the remote side too, so one sentence can arrive once per
// channel. A segment is an echo when the other channel transcribed (nearly)
// all of its words moments earlier.
// Chinese, Japanese and Korean have no spaces, so each character is a word.
const WORD =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}'])+/gu;
const words = (text) => text.toLowerCase().match(WORD) ?? [];

/** @param {string} incoming @param {string} earlier */
export function isEcho(incoming, earlier) {
  const a = words(incoming),
    b = words(earlier);
  if (!a.length) return false;
  // Short replies such as "yes" or "okay" only match exactly.
  if (a.length < 4) return a.join(" ") === b.join(" ");
  const heard = new Set(b);
  return a.filter((w) => heard.has(w)).length / a.length >= 0.8;
}

/**
 * @template {{ at: number; en: string; channel?: string }} T
 * @param {T[]} utterances oldest first
 * @param {string} text
 * @param {string} channel
 * @param {number} now
 * @returns {T | undefined}
 */
export function findEcho(utterances, text, channel, now, windowMs = 10_000) {
  for (let i = utterances.length - 1; i >= 0; i--) {
    const u = utterances[i];
    if (now - u.at > windowMs) return undefined;
    if (u.channel && u.channel !== channel && isEcho(text, u.en)) return u;
  }
  return undefined;
}
