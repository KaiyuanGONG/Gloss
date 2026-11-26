// Whether something another participant said is addressed to the user: their
// name was said, or they were asked for their view directly. Shared by the
// browser (to raise the alert) and the tests.

/** Lowercase, accents removed ("Hélène" → "helene"), full-width folded. */
export function foldText(text) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

const LETTER = /[\p{L}\p{N}]/u;
const HAN = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Names as typed in settings: trimmed, de-duplicated, at most 12. */
export function cleanNames(names) {
  if (!Array.isArray(names)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of names) {
    if (typeof raw !== "string") continue;
    const name = raw.replace(/\s+/g, " ").trim().slice(0, 40);
    const key = foldText(name);
    if (key.replace(/\s/g, "").length < 2 || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 12) break;
  }
  return out;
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

/**
 * The name from `names` that `text` mentions, or null. Latin names match as
 * whole words, ignoring case, accents and spaces inside the name ("Kai Yuan"
 * = "Kaiyuan"), and tolerate one wrong letter in names of 5+ letters, which is
 * how speech recognition usually gets a name wrong. CJK names match anywhere.
 */
export function mentionedName(text, names) {
  const folded = foldText(text);
  const words = folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const name of names) {
    const key = foldText(name).replace(/[\s\-'’.]+/g, "");
    if (key.length < 2) continue;
    if (HAN.test(key)) {
      if (folded.replace(/\s+/g, "").includes(key)) return name;
      continue;
    }
    // Letters in order, with only spaces or hyphens between them.
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${[...key].map(escape).join("[\\s\\-'’.]*")}(?![\\p{L}\\p{N}])`,
      "u",
    );
    if (pattern.test(folded)) return name;
    if (key.length >= 5)
      for (let i = 0; i < words.length; i++) {
        const one = words[i],
          two = words[i] + (words[i + 1] ?? "");
        if (
          (LETTER.test(one) && distance(one, key) <= 1) ||
          (i + 1 < words.length && distance(two, key) <= 1)
        )
          return name;
      }
  }
  return null;
}

// Someone asking the user for their view, without naming anyone.
const OPINION = [
  // English
  /\bwhat do you think\b/,
  /\bwhat(?:'s| is) your (?:view|take|opinion|position|feeling|sense|thinking)\b/,
  /\b(?:your|any) thoughts\b/,
  /\bhow do you (?:see|feel about) (?:it|this|that)\b/,
  /\b(?:do|would) you agree\b/,
  /\bwhat would you (?:say|suggest|recommend|propose)\b/,
  // Handing over the floor, not "we will come back to you tomorrow".
  /\bover to you\b/,
  /(?:^|[.,;!?]\s*)(?:and\s+)?back to you\s*(?:[,.!?]|$)/,
  /\byour turn\b/,
  /\bcan you (?:share|tell us|walk us|give us)\b/,
  /\bhow about you\b/,
  /\bwhat about you\b/,
  // French (accents folded away)
  /\bqu'?en (?:penses|pensez)[- ](?:tu|vous)\b/,
  /\b(?:vous|tu) en (?:pensez|penses) quoi\b/,
  /\bqu'?est[- ]ce que (?:vous|tu) en (?:pensez|penses)\b/,
  /\b(?:ton|votre) avis\b/,
  /\b(?:etes[- ]vous|es[- ]tu) d'?accord\b/,
  /\ba (?:toi|vous) la parole\b/,
  /\bet (?:toi|vous)\s*\?/,
  // Chinese
  /你怎么看|您怎么看|你觉得呢|您觉得呢|你觉得怎么样|您觉得怎么样|你的看法|您的看法|你的意见|您的意见|你说呢|您说呢|你同意吗|您同意吗|该你了|你来说|您来说|你来讲讲|你有什么想法|您有什么想法/,
];

/** Someone asks for the user's view ("what do you think?", "你怎么看"). */
export function asksForView(text) {
  const folded = foldText(text).replace(/[’`]/g, "'");
  return OPINION.some((p) => p.test(folded));
}

/**
 * Whether `text`, said by another participant, is addressed to the user.
 * `others` are names of the other participants: "what do you think, Marc?" is
 * not for the user. `scope` "name" alerts only when the user's name is said.
 * @param {string} text
 * @param {{ names: string[], others?: string[], scope?: "name" | "view" }} options
 * @returns {{ by: "name", name: string } | { by: "view" } | null}
 */
export function addressedTo(text, { names, others = [], scope = "view" }) {
  if (!text.trim()) return null;
  const name = names.length ? mentionedName(text, names) : null;
  if (name) return { by: "name", name };
  if (scope !== "view" || !asksForView(text)) return null;
  if (others.length && mentionedName(text, others)) return null;
  return { by: "view" };
}
