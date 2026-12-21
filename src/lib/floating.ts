import { create } from "zustand";
import { toast } from "sonner";
import { splitAnswer } from "./answer-format.mjs";
import { tr } from "./i18n";
import { isElectron, isMacDesktop, native } from "./platform";
import { useGlossStore, type AnswerCard } from "./store";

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

/** What the floating window shows of an answer: what to say, its code and steps, or captions only. */
export type FloatingLayer = "reply" | "detail" | "captions";
/** Layer names for the badge in the floating window, as [中文, English]. */
export const FLOATING_LAYER_LABELS: Record<FloatingLayer, [zh: string, en: string]> = {
  reply: ["思路", "Approach"],
  detail: ["代码", "Code"],
  captions: ["字幕", "Captions"],
};

export const useFloating = create<{
  win: Window | null;
  layout: FloatingLayout;
  compactHeightLocked: boolean;
  /** Desktop app: clicks go through to the meeting app below. */
  clickThrough: boolean;
  opacity: number;
  /** The answer the floating window shows; the latest one when unset. */
  activeAnswerId?: string;
  /** The layer chosen for it. Shown as the nearest layer the answer has: captions until there is an answer. */
  activeLayer: FloatingLayer;
  /** The reader scrolled away from the end of the text: nothing pulls the view back or swaps the answer. */
  readingPaused: boolean;
  /** The functions below, for callers that hold the store: global shortcuts work without focus. */
  cycleFloatingLayer: () => void;
  registerFloatingScroller: (el: HTMLElement | null, shows?: "answer" | "captions") => void;
  scrollFloatingBy: (ratio?: number) => void;
}>()(() => ({
  win: null,
  layout: preferredLayout(),
  compactHeightLocked: false,
  clickThrough: false,
  opacity: 1,
  activeLayer: "reply",
  readingPaused: false,
  cycleFloatingLayer,
  registerFloatingScroller,
  scrollFloatingBy,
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

const mouseToast = "floating-mouse-control";
let mouseRequest = 0;
function resetClickThrough() {
  mouseRequest++;
  if (useFloating.getState().clickThrough) {
    toast.dismiss(mouseToast);
    useFloating.setState({ clickThrough: false });
  }
}
if (clickThroughSupported) native?.onFloatingMouseRestored?.(resetClickThrough);

function warnClickThrough() {
  const key = isMacDesktop ? "⌘⌥⇧T" : "Ctrl+Alt+Shift+T";
  toast.error(tr(
    `${key} 被占用或不可用，未开启鼠标穿透。请释放快捷键后重启 Gloss。`,
    `${key} is in use or unavailable. Click-through is off. Free the shortcut and restart Gloss.`,
  ));
}

export async function setClickThrough(on: boolean) {
  const win = useFloating.getState().win;
  if (!clickThroughSupported || !win || win.closed || !native?.setClickThrough) return;
  const request = ++mouseRequest;
  try {
    const enabled = await native.setClickThrough(on);
    if (request !== mouseRequest || useFloating.getState().win !== win) return;
    // Older desktop shells only support a manual toggle, without a reply.
    if (!(enabled ?? (!isMacDesktop && on))) {
      resetClickThrough();
      if (on) warnClickThrough();
      return;
    }
    useFloating.setState({ clickThrough: true });
    toast.message(tr("悬浮窗已开启鼠标穿透", "Floating window click-through is on"), {
      id: mouseToast, duration: Infinity,
      action: {
        label: tr("恢复鼠标操作", "Restore interaction"),
        onClick: () => void setClickThrough(false),
      },
    });
  } catch {
    if (request !== mouseRequest) return;
    toast.error(tr(
      "无法切换鼠标穿透。可在主窗口的 Gloss 菜单恢复悬浮窗鼠标操作。",
      "Could not switch click-through. Restore interaction from the main window’s Gloss menu.",
    ));
  }
}

const OPACITIES = [1, 0.85, 0.7];
/** 100% → 85% → 70% → 100%. */
export function cycleOpacity() {
  const now = useFloating.getState().opacity;
  const next = OPACITIES[(OPACITIES.indexOf(now) + 1) % OPACITIES.length];
  native?.setFloatingOpacity?.(next);
  useFloating.setState({ opacity: next });
}

// Reading without touching the floating window: the layer on show and paging
// are plain state here, so a global shortcut can drive them while another app
// has the keyboard. The window is a portal of this renderer, so no IPC.

/** The layers on offer, in the order the shortcut steps through them. */
export function floatingLayers(hasAnswer: boolean, hasDetail: boolean): FloatingLayer[] {
  if (!hasAnswer) return ["captions"];
  return hasDetail ? ["reply", "detail", "captions"] : ["reply", "captions"];
}

/** The chosen layer, or the nearest one there is: an answer without code shows its reply. */
export function shownFloatingLayer(active: FloatingLayer, hasAnswer: boolean, hasDetail: boolean): FloatingLayer {
  const layers = floatingLayers(hasAnswer, hasDetail);
  return layers.includes(active) ? active : layers[0];
}

export function nextFloatingLayer(active: FloatingLayer, hasAnswer: boolean, hasDetail: boolean): FloatingLayer {
  const layers = floatingLayers(hasAnswer, hasDetail);
  return layers[(layers.indexOf(shownFloatingLayer(active, hasAnswer, hasDetail)) + 1) % layers.length];
}

/** The answer in the floating window: the chosen one while it exists, else the latest. */
export function floatingAnswer<T extends { id: string }>(answers: readonly T[], activeAnswerId?: string): T | undefined {
  return (activeAnswerId ? answers.find((a) => a.id === activeAnswerId) : undefined) ?? answers[0];
}

// Asked on every store change by the badge; the answer text changes far less often.
let checkedRaw: string | undefined;
let checkedDetail = false;
/** Whether an answer came with code and steps. An explanation is one text, without layers. */
export function answerHasDetail(card: Pick<AnswerCard, "raw" | "mode">) {
  if (card.mode === "explain") return false;
  if (card.raw !== checkedRaw) {
    // Answers gain `detail` with the layered answer format; until then it is absent.
    const parsed = splitAnswer(card.raw) as ReturnType<typeof splitAnswer> & { detail?: string };
    checkedRaw = card.raw;
    checkedDetail = typeof parsed.detail === "string" && !!parsed.detail.trim();
  }
  return checkedDetail;
}

// An answer kept on screen for a reader in mid-text, until they finish it.
let heldForReader: string | undefined;
function releaseHeld(): { activeAnswerId?: undefined } {
  const held = heldForReader;
  heldForReader = undefined;
  return held !== undefined && useFloating.getState().activeAnswerId === held ? { activeAnswerId: undefined } : {};
}

/** Shows one answer in the floating window (no id: the latest again), optionally on a given layer. */
export function showFloatingAnswer(id?: string, layer?: FloatingLayer) {
  heldForReader = undefined;
  useFloating.setState({ activeAnswerId: id, ...(layer ? { activeLayer: layer } : {}) });
}

/** reply → code and steps → captions → reply; an answer without code skips the middle one. */
export function cycleFloatingLayer() {
  const { activeAnswerId, activeLayer, readingPaused } = useFloating.getState();
  const card = floatingAnswer(useGlossStore.getState().answers, activeAnswerId);
  // Nothing to step through yet: the choice waits for the first answer.
  if (!card) return;
  const next = nextFloatingLayer(activeLayer, true, answerHasDetail(card));
  useFloating.setState({
    activeLayer: next,
    ...(next === "captions" || (!readingPaused && next === "reply") ? releaseHeld() : {}),
  });
}

/** One press of a paging shortcut moves the text by this share of what is visible. */
export const FLOATING_PAGE_RATIO = 0.7;
const END_SLACK = 24;
let scroller: HTMLElement | null = null;
let scrollerShows: "answer" | "captions" = "answer";
let stopWatching: (() => void) | undefined;

/** More than 24px of text lies below the view. */
export function readingAway(el: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">) {
  return el.scrollHeight - el.clientHeight - el.scrollTop > END_SLACK;
}

function setReadingPaused(paused: boolean) {
  if (useFloating.getState().readingPaused === paused) return;
  // Back at the end of the text: an answer held for the reader gives way to the latest.
  useFloating.setState({ readingPaused: paused, ...(paused ? {} : releaseHeld()) });
}

/**
 * The scrolling container the floating window is showing now; null when it
 * shows none. Paging shortcuts move it, and once the reader has scrolled it
 * away from its end, `readingPaused` tells everything that follows new text
 * to leave the view alone. `shows` says what is in it: only text of the
 * answer keeps that answer in front while it is being read.
 */
export function registerFloatingScroller(el: HTMLElement | null, shows: "answer" | "captions" = "answer") {
  scrollerShows = shows;
  if (el === scroller) return;
  stopWatching?.();
  stopWatching = undefined;
  scroller = el;
  // A container nobody scrolled yet counts as followed, however long its text.
  // An answer held for the reader stays: a redraw detaches before it attaches.
  useFloating.setState({ readingPaused: false });
  if (!el) return;
  const onScroll = () => setReadingPaused(readingAway(el));
  el.addEventListener("scroll", onScroll, { passive: true });
  stopWatching = () => el.removeEventListener("scroll", onScroll);
}

/** Pages the text in the floating window: negative is up. Does nothing when it shows no scrolling text. */
export function scrollFloatingBy(ratio: number = FLOATING_PAGE_RATIO) {
  const el = scroller;
  if (!el || !el.isConnected || !Number.isFinite(ratio) || !ratio) return;
  el.scrollBy({ top: Math.round(el.clientHeight * ratio), behavior: "smooth" });
}

// A new answer at the head of the list. One the user asked for comes forward
// from its first line. One for something heard must not replace text the
// reader is in the middle of. Answers restored with a session are not new.
useGlossStore.subscribe((state, previous) => {
  const latest = state.answers[0];
  const before = previous.answers[0];
  if (!latest || latest.id === before?.id || previous.answers.some((a) => a.id === latest.id)) return;
  const { readingPaused, activeAnswerId, activeLayer } = useFloating.getState();
  if (latest.typed && latest.status === "pending") {
    heldForReader = undefined;
    // Code on show belonged to the answer before. Captions only is a choice and stays.
    useFloating.setState({
      activeAnswerId: undefined,
      readingPaused: false,
      ...(activeLayer === "detail" ? { activeLayer: "reply" as const } : {}),
    });
  } else if (
    (readingPaused || (activeLayer === "detail" && before && answerHasDetail(before))) &&
    !activeAnswerId &&
    before &&
    scrollerShows === "answer" &&
    activeLayer !== "captions"
  ) {
    heldForReader = before.id;
    useFloating.setState({ activeAnswerId: before.id });
  }
});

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
    if (useFloating.getState().win === opened) {
      resetClickThrough();
      heldForReader = undefined;
      useFloating.setState({ win: null, clickThrough: false, opacity: 1, activeAnswerId: undefined, readingPaused: false });
    }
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
  const win = await openFloating({ nearCamera: true });
  if (!clickThroughSupported) return;
  // An older shell cannot confirm shortcut registration. Keep it interactive.
  if (!native?.onFloatingMouseRestored) return warnClickThrough();
  const request = mouseRequest;
  // The desktop app registers the new window a moment after it opens.
  setTimeout(() => {
    if (request === mouseRequest && useFloating.getState().win === win)
      void setClickThrough(true);
  }, 400);
}

export function closeFloating() {
  const win = useFloating.getState().win;
  resetClickThrough();
  heldForReader = undefined;
  // Reopened, it shows the latest answer; the layer is a preference and stays.
  useFloating.setState({ win: null, clickThrough: false, opacity: 1, activeAnswerId: undefined, readingPaused: false });
  win?.close();
}

export async function toggleFloating() {
  const win = useFloating.getState().win;
  if (win && !win.closed) closeFloating();
  else await openFloating();
}
