import { create } from "zustand";
import { tr } from "./i18n";
import { isElectron, native } from "./platform";

// The floating window stays on top of the meeting app. In Chrome / Edge it is
// a Document Picture-in-Picture window; in the desktop app, a frameless window
// that screen sharing cannot see. React renders into it through a portal, so
// it shares the main window's state.

type PipApi = {
  requestWindow: (options: { width: number; height: number }) => Promise<Window>;
};
export const floatingSupported =
  typeof window !== "undefined" &&
  (isElectron || "documentPictureInPicture" in window);

export const useFloating = create<{
  win: Window | null;
  /** Desktop app: clicks go through to the meeting app below. */
  clickThrough: boolean;
  opacity: number;
}>()(() => ({
  win: null,
  clickThrough: false,
  opacity: 1,
}));

/** Desktop app only (a browser window cannot let clicks through). */
export const clickThroughSupported = isElectron && !!native?.setClickThrough;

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

/** Opens (or focuses) the floating window. Call from a click: browsers require it. */
export async function openFloating() {
  const current = useFloating.getState().win;
  if (current && !current.closed) {
    current.focus();
    return current;
  }
  const size = { width: 420, height: 640 };
  const pip = (window as unknown as { documentPictureInPicture?: PipApi })
    .documentPictureInPicture;
  let win: Window | null;
  if (pip && !isElectron) win = await pip.requestWindow(size);
  else
    win = window.open(
      "about:blank",
      "gloss-floating",
      `popup,width=${size.width},height=${size.height}`,
    );
  if (!win) throw new Error(tr("浏览器阻止了悬浮窗，请允许弹出窗口后重试。", "Popup blocked. Allow popups for this site and try again."));
  const doc = win.document;
  doc.title = tr("Gloss 悬浮窗", "Gloss Floating");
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
  return win;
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
