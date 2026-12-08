import { create } from "zustand";
import { tr } from "./i18n";
import { isElectron, native } from "./platform";

// The floating window stays on top of the meeting app. In Chrome / Edge it is
// a Document Picture-in-Picture window; in the Windows app, a frameless window
// excluded from screen share. React renders into it through a portal, so
// it shares the main window's state.

type PipApi = {
  requestWindow: (options: { width: number; height: number }) => Promise<Window>;
};
export const floatingSupported =
  typeof window !== "undefined" &&
  (isElectron || "documentPictureInPicture" in window);

type FloatingStatePayload = { compactHeightLocked?: boolean };
type FloatingNativeBridge = NonNullable<typeof native> & {
  unlockFloatingHeight?: () => void;
  onFloatingState?: (handler: (state: FloatingStatePayload) => void) => () => void;
  getFloatingState?: () => Promise<FloatingStatePayload>;
};
const floatingNative = native as FloatingNativeBridge | undefined;

export type FloatingLayout = "compact" | "full";
export const compactFloatingSupported = isElectron && !!native?.setFloatingLayout;
const layoutPreference = "gloss-floating-layout";
const initialCompactHeight = 154;
function preferredLayout(): FloatingLayout {
  if (!compactFloatingSupported) return "full";
  try { return localStorage.getItem(layoutPreference) === "full" ? "full" : "compact"; }
  catch { return "compact"; }
}

export const useFloating = create<{
  win: Window | null;
  layout: FloatingLayout;
  compactHeightLocked: boolean;
  /** Desktop app: clicks go through to the meeting app below. */
  clickThrough: boolean;
  opacity: number;
}>()(() => ({
  win: null,
  layout: preferredLayout(),
  compactHeightLocked: false,
  clickThrough: false,
  opacity: 1,
}));

let floatingStateSeq = 0;
function applyFloatingState(state?: FloatingStatePayload | null) {
  floatingStateSeq += 1;
  useFloating.setState({ compactHeightLocked: !!state?.compactHeightLocked });
}
function syncFloatingState() {
  const seq = floatingStateSeq;
  void floatingNative?.getFloatingState?.()
    .then((state) => {
      if (seq === floatingStateSeq && state)
        useFloating.setState({ compactHeightLocked: !!state.compactHeightLocked });
    })
    .catch(() => {});
}
if (compactFloatingSupported) {
  floatingNative?.onFloatingState?.(applyFloatingState);
  syncFloatingState();
}

/** Desktop app only (a browser window cannot let clicks through). */
export const clickThroughSupported = isElectron && !!native?.setClickThrough;

let contentHeight = initialCompactHeight;
let lastHeight = 0;

function fitCompact() {
  const { win, layout, compactHeightLocked } = useFloating.getState();
  if (!win || layout !== "compact" || compactHeightLocked) return;
  const height = Math.max(100, Math.ceil(contentHeight));
  if (height === lastHeight) return;
  lastHeight = height;
  floatingNative?.setFloatingLayout?.("compact", height);
}

export function setFloatingContentHeight(height: number) {
  if (!Number.isFinite(height) || height <= 0) return;
  contentHeight = height;
  fitCompact();
}

export function unlockFloatingHeight() {
  floatingStateSeq += 1;
  lastHeight = 0;
  useFloating.setState({ compactHeightLocked: false });
  floatingNative?.unlockFloatingHeight?.();
}

export function setFloatingLayout(layout: FloatingLayout) {
  const { layout: currentLayout, compactHeightLocked } = useFloating.getState();
  if (!compactFloatingSupported || currentLayout === layout) return;
  contentHeight = initialCompactHeight;
  lastHeight = 0;
  useFloating.setState({ layout });
  try { localStorage.setItem(layoutPreference, layout); } catch { /* use the choice for this session */ }
  if (layout === "compact") {
    if (compactHeightLocked) floatingNative?.setFloatingLayout?.("compact");
    else fitCompact();
  } else {
    floatingNative?.setFloatingLayout?.("full");
  }
}

export function setClickThrough(on: boolean) {
  if (!clickThroughSupported || !useFloating.getState().win) return;
  native?.setClickThrough?.(on);
  useFloating.setState({ clickThrough: on });
}

const OPACITIES = [1, 0.85, 0.7];
/** 100% → 85% → 70% → 100%. */
export function cycleOpacity() {
  const now = useFloating.getState().opacity;
  const next = OPACITIES[(OPACITIES.indexOf(now) + 1) % OPACITIES.length];
  native?.setFloatingOpacity?.(next);
  useFloating.setState({ opacity: next });
}

function copyStyles(target: Document) {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const style = target.createElement("style");
      style.textContent = Array.from(sheet.cssRules)
        .map((rule) => rule.cssText)
        .join("\n");
      target.head.append(style);
    } catch {
      if (!sheet.href) continue;
      const link = target.createElement("link");
      link.rel = "stylesheet";
      link.href = sheet.href;
      target.head.append(link);
    }
  }
}

// Theme and caption size follow the main window.
function mirrorRoot(target: Document) {
  const sync = () => {
    const from = document.documentElement,
      to = target.documentElement;
    to.dataset.theme = from.dataset.theme ?? "light";
    to.setAttribute("style", from.getAttribute("style") ?? "");
    to.lang = from.lang;
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "style"],
  });
  return () => observer.disconnect();
}

/** Browser PiP requires a user gesture. Desktop assist can update the window
 * while typing continues in the meeting app. `nearCamera` (desktop app, a new
 * compact window): top centre of the screen, right under a laptop's webcam. */
export async function openFloating({ nearCamera = false }: { nearCamera?: boolean } = {}) {
  const current = useFloating.getState().win;
  if (current && !current.closed) {
    if (!isElectron) current.focus();
    return current;
  }
  contentHeight = initialCompactHeight;
  lastHeight = 0;
  const size = { width: Math.min(500, window.screen.availWidth || 500), height: useFloating.getState().layout === "compact" ? initialCompactHeight : 640 };
  const pip = (window as unknown as { documentPictureInPicture?: PipApi })
    .documentPictureInPicture;
  let win: Window | null;
  if (pip && !isElectron) win = await pip.requestWindow(size);
  else
    win = window.open(
      "about:blank",
      "gloss-floating",
      `popup,width=${size.width},height=${size.height}${useFloating.getState().layout === "compact" ? ",glosscompact=1" : ""}${nearCamera ? ",glosscamera=1" : ""}`,
    );
  if (!win) throw new Error(tr("浏览器阻止了悬浮窗，请允许弹出窗口后重试。", "Popup blocked. Allow popups for this site and try again."));
  const doc = win.document;
  doc.title = tr("Gloss 悬浮窗", "Gloss Floating Window");
  copyStyles(doc);
  doc.body.style.margin = "0";
  const root = doc.createElement("div");
  root.id = "gloss-floating";
  doc.body.append(root);
  const stopMirror = mirrorRoot(doc);
  const opened = win;
  win.addEventListener("pagehide", () => {
    stopMirror();
    if (useFloating.getState().win === opened)
      useFloating.setState({ win: null, clickThrough: false, opacity: 1 });
  });
  useFloating.setState({ win });
  if (compactFloatingSupported) syncFloatingState();
  fitCompact();
  return win;
}

/**
 * Interviews: the compact floating window under the webcam with clicks
 * passing through, so the eyes stay near the camera and the meeting app keeps
 * the mouse. Ctrl+Alt+Shift+T gives the clicks back (to move it, say).
 */
export async function openTopmostOverlay() {
  setFloatingLayout("compact");
  await openFloating({ nearCamera: true });
  // The desktop app registers the new window a moment after it opens.
  setTimeout(() => setClickThrough(true), 400);
}

export function closeFloating() {
  const win = useFloating.getState().win;
  useFloating.setState({ win: null, clickThrough: false, opacity: 1 });
  win?.close();
}

export async function toggleFloating() {
  const win = useFloating.getState().win;
  if (win && !win.closed) closeFloating();
  else await openFloating();
}
