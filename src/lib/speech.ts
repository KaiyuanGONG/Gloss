import { LANGUAGES } from "./languages.mjs";

/** Chrome / Edge recognizer for a meeting language ("auto" is not supported). */
export function getSpeechRecognition(lang = "en"): SpeechRecognition | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = LANGUAGES[lang]?.speech ?? "en-US";
  rec.maxAlternatives = 1;
  return rec;
}

export function speechSupported() {
  if (typeof window === "undefined") return false;
  return Boolean(window.SpeechRecognition ?? window.webkitSpeechRecognition);
}
