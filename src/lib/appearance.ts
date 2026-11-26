import { create } from "zustand";

// Display preferences of this browser. They live in localStorage because they
// belong to the viewer, not the meeting; everything works without them.
export type ThemePref = "system" | "light" | "dark";
export type UiLangPref = "auto" | "zh" | "en";
export type UiLang = "zh" | "en";
/** Transcript rows: original + translation, translation only, or original only. */
export type DisplayMode = "both" | "target" | "source";
export type InspectorTab = "answers" | "screens";

type Prefs = {
  theme: ThemePref;
  uiLang: UiLangPref;
  captionScale: number;
  display: DisplayMode;
  /** Width of the inspector (answers) and, on very wide windows, of the screens column, in px. */
  inspectorWidth: number;
  screensWidth: number;
  /** Very wide windows: screens get their own column instead of an inspector tab. */
  showScreen: boolean;
  /** What the inspector shows when screens share it with the answers. */
  inspectorTab: InspectorTab;
};
type Appearance = Prefs & {
  set: (patch: Partial<Prefs>) => void;
};

const KEY = "gloss-appearance";
export const CAPTION_SCALES = [0.85, 1, 1.15, 1.3, 1.5];
const defaults: Prefs = {
  theme: "system",
  uiLang: "auto",
  captionScale: 1,
  display: "both",
  inspectorWidth: 420,
  screensWidth: 360,
  showScreen: true,
  inspectorTab: "answers",
};

export function detectUiLang(): UiLang {
  if (typeof navigator === "undefined") return "zh";
  return /^zh\b/i.test(navigator.language) ? "zh" : "en";
}
export function resolvedUiLang(pref: UiLangPref = useAppearance.getState().uiLang): UiLang {
  return pref === "zh" || pref === "en" ? pref : detectUiLang();
}

function load(): Partial<Prefs> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    if (!saved || typeof saved !== "object") return {};
    // Column fractions from before the inspector layout are not widths.
    delete saved.columns;
    for (const key of ["inspectorWidth", "screensWidth"])
      if (typeof saved[key] !== "number" || !Number.isFinite(saved[key])) delete saved[key];
    return saved;
  } catch {
    return {};
  }
}

export const useAppearance = create<Appearance>()((set, get) => ({
  ...defaults,
  ...load(),
  set: (patch) => {
    set(patch);
    const { theme, uiLang, captionScale, display, inspectorWidth, screensWidth, showScreen, inspectorTab } = get();
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({ theme, uiLang, captionScale, display, inspectorWidth, screensWidth, showScreen, inspectorTab }),
      );
    } catch {
      /* private window or blocked storage: keep it for this session only */
    }
  },
}));

const prefersDark = () =>
  typeof matchMedia === "function" &&
  matchMedia("(prefers-color-scheme: dark)").matches;

export function resolvedTheme(pref: ThemePref = useAppearance.getState().theme) {
  return pref === "dark" || (pref === "system" && prefersDark())
    ? "dark"
    : "light";
}

/** Sets data-theme on <html>; animated when the user flips the switch. */
export function applyTheme(animate = false) {
  const next = resolvedTheme();
  const root = document.documentElement;
  if (root.dataset.theme === next) return;
  const swap = () => {
    root.dataset.theme = next;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", next === "dark" ? "#141416" : "#f5f5f7");
  };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const doc = document as Document & {
    startViewTransition?: (update: () => void) => unknown;
  };
  if (animate && !reduce && doc.startViewTransition)
    doc.startViewTransition(swap);
  else swap();
}

export function applyUiLang(pref: UiLangPref = useAppearance.getState().uiLang) {
  const lang = resolvedUiLang(pref);
  document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
  document.title = lang === "en" ? "Gloss · Meeting Assistant" : "Gloss · 会议助手";
}

/** Keeps <html> in sync with the preferences and the system theme. */
export function watchAppearance() {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const onSystem = () => applyTheme();
  media.addEventListener("change", onSystem);
  const apply = (s: Prefs) =>
    document.documentElement.style.setProperty(
      "--caption-scale",
      String(s.captionScale),
    );
  apply(useAppearance.getState());
  applyTheme();
  applyUiLang();
  const unsub = useAppearance.subscribe((s, prev) => {
    if (s.captionScale !== prev.captionScale) apply(s);
    if (s.theme !== prev.theme) applyTheme(true);
    if (s.uiLang !== prev.uiLang) applyUiLang(s.uiLang);
  });
  return () => {
    media.removeEventListener("change", onSystem);
    unsub();
  };
}
