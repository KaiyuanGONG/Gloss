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

export const invalidTranslationMessage =
  "检测到异常扩写，已丢弃这次翻译。请重试翻译。";
