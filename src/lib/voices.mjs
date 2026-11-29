// Which system voice reads a translation aloud. Shared by the interpreter and
// its tests; the browser's voices come in as plain objects.
import { LANGUAGES } from "./languages.mjs";

/**
 * Voices for a language ("zh" matches zh-CN, zh-HK…), best first. With
 * `localOnly` (privacy mode) only voices that run on this computer are
 * offered: an online voice sends the text to whoever provides it.
 * @template {{ name: string, lang: string, localService?: boolean }} V
 * @param {V[]} voices
 * @param {string} lang
 * @param {{ localOnly?: boolean }} [options]
 * @returns {V[]}
 */
export function pickVoices(voices, lang, { localOnly = false } = {}) {
  const tag = (LANGUAGES[lang]?.speech ?? lang).toLowerCase();
  const prefix = tag.split("-")[0];
  return voices
    .filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(prefix))
    .filter((v) => !localOnly || v.localService === true)
    .sort(
      (a, b) =>
        Number(b.lang.toLowerCase() === tag) - Number(a.lang.toLowerCase() === tag) ||
        // Natural (neural) voices sound far better where the system has them.
        Number(/natural|neural|online/i.test(b.name)) - Number(/natural|neural|online/i.test(a.name)),
    );
}
