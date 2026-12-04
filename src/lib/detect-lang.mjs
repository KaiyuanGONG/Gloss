// Which language a recognized sentence is in, for meetings set to "auto":
// the script settles CJK, Cyrillic and Korean; common short words settle the
// Latin-script languages. Returns null when a sentence is too short to tell.

const STOPWORDS = {
  en: "the and is are was were you we they it that this to of in for on with have has do does not can will would what how be at our your there their about".split(" "),
  fr: "le la les et est sont vous nous ils elle un une des du de que qui pour pas avec sur dans ce cette mais ou je tu il on au aux très bien".split(" "),
  de: "der die das und ist sind sie wir ihr es nicht ein eine mit für auf zu von den dem ich du aber auch wie was noch sehr".split(" "),
  es: "el la los las y es son usted nosotros ellos un una de del que para con por en no lo se muy pero como más este esta".split(" "),
  it: "il lo la gli le e è sono voi noi loro un una di del che per con non in su questo questa ma come molto anche ci si".split(" "),
  pt: "o a os as e é são você nós eles um uma de do da que para com não em no na isso este esta mas como muito também".split(" "),
  nl: "de het een en is zijn wij jullie ze niet met voor op te van dat dit maar ook hoe wat ik je u er heel".split(" "),
};
const SETS = Object.fromEntries(
  Object.entries(STOPWORDS).map(([lang, words]) => [lang, new Set(words)]),
);
// Letters only some languages use.
const LETTERS = {
  fr: /[àâçéèêëîïôœùûÿ]/,
  de: /[äöüß]/,
  es: /[ñ¿¡áíóú]/,
  pt: /[ãõâêôç]/,
  it: /[àèéìòù]/,
};

// These words distinguish English and French in a mixed sentence. Shared words
// such as "on" and "a" are intentionally excluded.
const englishClue = /\b(?:we|they|you|will|can|the|this|with|need|please|would|should|have|from)\b/i;
const frenchClue = /\b(?:nous|vous|les|une|des|pour|avec|est|demain|bonjour|envoyer|vendredi|jeudi|le|du)\b/i;
export function captionLanguage(text, setting) {
  if (setting === "en-fr") return "en-fr";
  if (setting !== "auto") return setting;
  if (englishClue.test(text) && frenchClue.test(text)) return "auto";
  return detectLang(text) ?? "auto";
}

/**
 * @param {string} text
 * @returns {string | null} a language code from languages.mjs
 */
export function detectLang(text) {
  const t = text.trim();
  if (!t) return null;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(t)) return "ja";
  if (/\p{Script=Hangul}/u.test(t)) return "ko";
  const han = (t.match(/\p{Script=Han}/gu) || []).length;
  const latin = (t.match(/\p{Script=Latin}/gu) || []).length;
  // A Chinese character says as much as a few Latin letters ("我们用 Salesforce").
  if (han >= 2 ? han * 4 >= latin : han && !latin) return "zh";
  if ((t.match(/\p{Script=Cyrillic}/gu) || []).length > latin) return "ru";
  const words = t
    .toLowerCase()
    .split(/[^\p{L}']+/u)
    .flatMap((w) => w.split("'"))
    .filter(Boolean);
  if (words.length < 3) return null;
  let best = null,
    bestScore = 0,
    second = 0;
  for (const [lang, set] of Object.entries(SETS)) {
    let score = words.reduce((n, w) => n + (set.has(w) ? 1 : 0), 0);
    if (LETTERS[lang]?.test(t.toLowerCase())) score += 0.5;
    if (score > bestScore) {
      second = bestScore;
      bestScore = score;
      best = lang;
    } else if (score > second) second = score;
  }
  // Too few function words, or two languages equally likely.
  if (bestScore < 1 || bestScore - second < 0.5) return null;
  return best;
}
