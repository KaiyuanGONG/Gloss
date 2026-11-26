import { resolvedUiLang, useAppearance, type UiLang } from "./appearance";

export type { UiLang, UiLangPref } from "./appearance";

/** Imperative translation helper reading the current UI language preference. */
export function tr(zh: string, en: string): string {
  return resolvedUiLang(useAppearance.getState().uiLang) === "en" ? en : zh;
}

/** Tells the server which language to write its messages in. */
export function langHeader(): Record<string, string> {
  return { "X-Gloss-Lang": resolvedUiLang(useAppearance.getState().uiLang) };
}

/** Reactive resolved UI language ("zh" | "en"). */
export function useUiLang(): UiLang {
  const pref = useAppearance((s) => s.uiLang);
  return resolvedUiLang(pref);
}

/** Hook returning `{ lang, tr }` bound to the current UI language. */
export function useTr() {
  const lang = useUiLang();
  return {
    lang,
    tr: (zh: string, en: string) => (lang === "en" ? en : zh),
  };
}
