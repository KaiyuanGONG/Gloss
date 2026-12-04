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
