import { sttLanguage } from "../src/lib/languages.mjs";
import { autoLanguageHints } from "../src/lib/speech-script-guard.mjs";

/** Preserve the dominant language at index zero on both runtimes. */
export function speechLanguages(body, { meetingLang, understood, targetLang }) {
  const hints = languageHints(body.languages);
  const explicit = sttLanguage(body.language);
  const languages = hints.length ? hints
    : explicit ? [explicit]
    : meetingLang === "en-fr" ? ["fr", "en"]
    : meetingLang === "auto" ? autoLanguageHints({ recentLanguages: body.recentLanguages, understood, targetLang })
    : [];
  return { languages, language: languages.length > 1 ? undefined : languages[0] ?? sttLanguage(meetingLang) };
}

/** Accept a small list of language hints. Invalid lists fall back to auto-detection. */
export function languageHints(value) {
  if (!Array.isArray(value) || !value.length || value.length > 4 ||
    !value.every(code => typeof code === "string" && /^[a-z]{2,3}$/.test(code))) return [];
  return [...new Set(value)];
}

export function appendSpeechLanguages(form, model, language, languages) {
  const hints = languages?.length ? languages : language ? [language] : [];
  if (/^gpt-transcribe(?:-|$)/.test(model)) {
    for (const code of hints) form.append("languages[]", code);
  } else if (hints.length === 1) {
    form.append("language", hints[0]);
  }
}
