import { create } from "zustand";
import { cleanScale, scaleAttribute } from "./ui-scale.mjs";

// Display preferences of this browser. They live in localStorage because they
// belong to the viewer, not the meeting; everything works without them.
export type ThemePref = "system" | "light" | "dark";
export type UiLangPref = "auto" | "zh" | "en";
export type UiLang = "zh" | "en";
/** Transcript rows: original + translation, translation only, or original only. */
export type DisplayMode = "both" | "target" | "source";

type Prefs = {
  theme: ThemePref;
  uiLang: UiLangPref;
  captionScale: number;
  display: DisplayMode;
  /** Width of the right-hand column in px once dragged; null follows the window. */
  rightWidth: number | null;
  /** Width of the screens column (very wide windows, when pinned), in px. */
  screensWidth: number;
  /** Very wide windows: keep the screens in a third column. */
  screensColumn: boolean;
  screensColumnHidden: boolean;
  /** Interface size: 0.9, 1, 1.1 or 1.25 (src/lib/ui-scale.mjs). Captions have their own size on top. */
  uiScale: number;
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
  rightWidth: null,
  screensWidth: 360,
  screensColumn: false,
  screensColumnHidden: false,
  uiScale: 1,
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
    // Layout preferences of earlier versions meant something else.
    for (const key of ["columns", "inspectorWidth", "showScreen", "inspectorTab"]) delete saved[key];
    for (const key of ["rightWidth", "screensWidth"])
      if (typeof saved[key] !== "number" || !Number.isFinite(saved[key])) delete saved[key];
    saved.uiScale = cleanScale(saved.uiScale);
    return saved;
  } catch {
    return {};
  }
}

export const useAppearance = create<Appearance>()((set, get) => ({
  ...defaults,
  ...load(),
  set: (patch) => {
    set(patch.screensColumn === undefined ? patch : { ...patch, screensColumnHidden: !patch.screensColumn });
    const { theme, uiLang, captionScale, display, rightWidth, screensWidth, screensColumn, screensColumnHidden, uiScale } = get();
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({ theme, uiLang, captionScale, display, rightWidth, screensWidth, screensColumn, screensColumnHidden, uiScale }),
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

/**
 * Zooms the whole page to the interface size: --ui-zoom for the zoom and the
 * viewport sizes, data-ui-scale for the breakpoints (styles.css).
 */
export function applyUiScale(scale: number = useAppearance.getState().uiScale) {
  const root = document.documentElement;
  root.style.setProperty("--ui-zoom", String(cleanScale(scale)));
  const attribute = scaleAttribute(scale);
  if (attribute) root.dataset.uiScale = attribute;
  else delete root.dataset.uiScale;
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
  applyUiScale();
  const unsub = useAppearance.subscribe((s, prev) => {
    if (s.captionScale !== prev.captionScale) apply(s);
    if (s.uiScale !== prev.uiScale) applyUiScale(s.uiScale);
    if (s.theme !== prev.theme) applyTheme(true);
    if (s.uiLang !== prev.uiLang) applyUiLang(s.uiLang);
  });
  return () => {
    media.removeEventListener("change", onSystem);
    unsub();
  };
}
