import { useEffect, useState } from "react";
import { toast } from "sonner";
import { focusAskBox, QUICK } from "@/components/app/ask-box";
import { resolvedTheme, useAppearance } from "@/lib/appearance";
import {
  cycleFloatingLayer,
  FLOATING_PAGE_RATIO,
  openFloating,
  scrollFloatingBy,
  setClickThrough,
  toggleFloating,
  useFloating,
} from "@/lib/floating";
import { tr, type UiLang } from "@/lib/i18n";
import { isElectron, isMacDesktop, native } from "@/lib/platform";
import {
  formatAccelerator,
  GLOBAL_SHORTCUT_LABELS,
  resolveGlobalShortcuts,
  type ShortcutAction,
  type ShortcutBindings,
} from "@/lib/shortcut-config.mjs";
import { meetingStarted, useGlossStore } from "@/lib/store";
import type { Meeting } from "./use-meeting";
import { effectiveWidth, scaledQuery } from "@/lib/ui-scale.mjs";

export function shortcutsList(lang: UiLang): [string, string][] {
  const en = lang === "en";
  return [
    ["L", en ? "Start / stop listening" : "开始 / 停止聆听"],
    ["/", en ? "Focus question box" : "到提问框"],
    ["Enter", en ? "Send question (Shift+Enter for newline)" : "在提问框里发送（Shift+Enter 换行）"],
    [isMacDesktop ? "⌘+Enter" : "Ctrl+Enter", en ? "Quick assist: What should I say?" : "一键求助：我现在该怎么说？"],
    ["S", en ? "Capture current screen now" : "立即识别当前屏幕"],
    ["P", en ? "Toggle floating window" : "打开 / 关闭悬浮窗"],
    ["T", en ? "Toggle light / dark theme" : "切换浅色 / 深色"],
    ["Esc", en ? "Stop active answer generation" : "停止正在生成的回答"],
    [isMacDesktop ? "⌘+V" : "Ctrl+V", en ? "Paste screenshot to analyze" : "粘贴截图并识别"],
    ["?", en ? "Show keyboard shortcuts" : "显示快捷键"],
  ];
}

type ShortcutStatus = { unavailable: string[]; clickThroughAvailable: boolean };
type ShortcutBridge = NonNullable<typeof native> & {
  platform?: string;
  syncGlobalShortcuts?: (overrides: ShortcutBindings) => Promise<ShortcutStatus>;
  getShortcutStatus?: () => Promise<ShortcutStatus>;
};
const shortcutBridge = native as ShortcutBridge | undefined;
export const shortcutPlatform = shortcutBridge?.platform ?? "win32";

/** Only flag bindings actually attempted by the shell, never unsaved edits. */
export function useUnavailableShortcuts(open = true, saved?: ShortcutBindings) {
  const [unavailable, setUnavailable] = useState<string[] | null>(() => (isMacDesktop ? null : []));
  useEffect(() => {
    if (!open) return;
    let active = true;
    const read = shortcutBridge?.getShortcutStatus
      ? shortcutBridge.getShortcutStatus().then((status) => status.unavailable)
      : isMacDesktop && native?.getUnavailableShortcuts
        ? native.getUnavailableShortcuts()
        : Promise.resolve<string[] | null>(isMacDesktop ? null : []);
    void read
      .then((list) => { if (active) setUnavailable(list); })
      .catch(() => { if (active) setUnavailable(isMacDesktop ? null : []); });
    return () => { active = false; };
  }, [open, saved]);
  return unavailable;
}

/** Desktop app only: work while another app (the meeting) has focus. */
export function globalShortcutsList(
  lang: UiLang,
  overrides: ShortcutBindings = useGlossStore.getState().config?.globalShortcuts ?? {},
  unavailable: readonly string[] | null = [],
): [string, string][] {
  if (!isElectron) return [];
  const t = (zh: string, en: string) => lang === "en" ? en : zh;
  const { bindings } = resolveGlobalShortcuts(overrides, shortcutPlatform);
  return Object.entries(bindings).map(([name, accelerator]) => {
    const label = t(...GLOBAL_SHORTCUT_LABELS[name as ShortcutAction]);
    const key = formatAccelerator(accelerator, shortcutPlatform);
    const occupied = Boolean(key) && (unavailable === null ? isMacDesktop : unavailable.includes(name));
    return [
      key || t("已停用", "Disabled"),
      occupied ? t(`${label}（已占用）`, `${label} (in use)`) : label,
    ];
  });
}

/** "What should I say?" about the meeting so far; nothing to go on before it starts. */
function quickReply(meeting: Meeting) {
  if (!meetingStarted(useGlossStore.getState()))
    return void toast.message(tr("会议开始后可用", "Available once the meeting starts"));
  meeting.ask({ question: QUICK[0].question(), mode: "reply", asker: "typed" });
}

const typing = (target: EventTarget | null) =>
  target instanceof Element &&
  !!target.closest("input, textarea, select, [contenteditable='true']");

/** The event happened in the main window while it shows the library. */
const inLibrary = (e: Event) =>
  useGlossStore.getState().view === "library" && (e.target as Node | null)?.ownerDocument === document;

/** Keyboard shortcuts in the main window and the floating window. */
export function useShortcuts(
  meeting: Meeting,
  onStart: () => void,
  showHelp: () => void,
) {
  const floating = useFloating((s) => s.win);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The example meeting of the tour is for looking at, not for working in.
      if (useGlossStore.getState().sample) return;
      // In the library, keys typed in the main window are not for the meeting under it.
      const reading = inLibrary(e);
      if (reading && !["p", "t", "?"].includes(e.key.toLowerCase())) return;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !typing(e.target)) {
        e.preventDefault();
        quickReply(meeting);
        return;
      }
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      // Dialogs handle their own keys.
      if ((e.target as Element | null)?.closest?.("[role='dialog']")) return;
      const key = e.key.toLowerCase();
      if (key === "/") {
        e.preventDefault();
        focusAskBox();
      } else if (key === "l") onStart();
      else if (key === "s") {
        if (useGlossStore.getState().screenState === "on") void meeting.captureScreen();
      } else if (key === "p")
        void toggleFloating().catch((err) =>
          toast.error(err instanceof Error ? err.message : tr("无法打开悬浮窗", "Could not open floating window")),
        );
      else if (key === "t")
        useAppearance
          .getState()
          .set({ theme: resolvedTheme() === "dark" ? "light" : "dark" });
      else if (e.key === "Escape") meeting.stopAllAnswers();
      else if (e.key === "?") showHelp();
    };
    // Screenshots pasted anywhere become screens; text pastes are untouched.
    const onPaste = (e: ClipboardEvent) => {
      if (useGlossStore.getState().sample || inLibrary(e) || typing(e.target)) return;
      const images = [...(e.clipboardData?.files ?? [])].filter((f) =>
        f.type.startsWith("image/"),
      );
      if (!images.length) return;
      e.preventDefault();
      for (const file of images) void meeting.addScreenImage(file);
      toast.message(tr("已添加截图，正在识别", "Screenshot added; analyzing…"));
    };
    const targets: Window[] = [window, ...(floating ? [floating] : [])];
    for (const t of targets) {
      t.addEventListener("keydown", onKey);
      t.addEventListener("paste", onPaste);
    }
    return () => {
      for (const t of targets) {
        t.removeEventListener("keydown", onKey);
        t.removeEventListener("paste", onPaste);
      }
    };
  }, [meeting, onStart, showHelp, floating]);
}

/** Global shortcuts from the desktop app (see electron/main.mjs). */
export function useGlobalShortcuts(meeting: Meeting, onStart: () => void) {
  // Register only the saved configuration, never a partial edit in Settings.
  // A settings refresh may replace the object without changing any chords.
  useEffect(() => {
    if (!isElectron || !shortcutBridge?.syncGlobalShortcuts) return;
    const sync = shortcutBridge.syncGlobalShortcuts;
    let last: string | undefined;
    function apply({ config }: ReturnType<typeof useGlossStore.getState>) {
      if (!config) return;
      const overrides = config.globalShortcuts ?? {};
      const signature = JSON.stringify(overrides);
      if (signature === last) return;
      const changed = last !== undefined;
      last = signature;
      void sync(overrides).then(({ unavailable }) => {
        if (!changed || last !== signature || !unavailable.length) return;
        const labels = unavailable.map((action) => tr(...GLOBAL_SHORTCUT_LABELS[action as ShortcutAction]));
        toast.warning(tr(`以下全局快捷键被占用或不可用：${labels.join("、")}`, `Global shortcuts in use or unavailable: ${labels.join(", ")}`));
      }).catch(() => {
        if (last !== signature) return;
        last = undefined;
        toast.error(tr("无法更新全局快捷键，请检查桌面版设置。", "Could not update global shortcuts. Check the desktop app settings."));
      });
    }
    apply(useGlossStore.getState());
    const unsubscribe = useGlossStore.subscribe((state, previous) => {
      if (state.config !== previous.config) apply(state);
    });
    return () => {
      last = undefined;
      unsubscribe();
    };
  }, []);
  useEffect(
    () =>
      native?.onShortcut?.((name: string) => {
        if (useGlossStore.getState().sample) return;
        const fail = (err: unknown) =>
          toast.error(err instanceof Error ? err.message : tr("操作失败", "Action failed"));
        if (name === "floating") void toggleFloating().catch(fail);
        else if (name === "assist") {
          // Show the answer where the user is looking (on macOS, only when already open).
          if (!isMacDesktop) void openFloating().catch(fail);
          quickReply(meeting);
        } else if (name === "assistSnap") {
          if (!isMacDesktop) void openFloating().catch(fail);
          const current = meeting as Meeting & { snapSolve?: () => void };
          if (current.snapSolve) void Promise.resolve(current.snapSolve()).catch(fail);
          else if (useGlossStore.getState().screenState === "on")
            void Promise.resolve(meeting.captureScreen()).then(() => quickReply(meeting)).catch(fail);
          else toast.message(tr("请先开启读屏。", "Start screen reading first."));
        } else if (name === "cycleLayer") cycleFloatingLayer();
        else if (name === "scrollUp") scrollFloatingBy(-FLOATING_PAGE_RATIO);
        else if (name === "scrollDown") scrollFloatingBy(FLOATING_PAGE_RATIO);
        else if (name === "capture") void meeting.captureScreen();
        else if (name === "listen") onStart();
        else if (name === "clickthrough")
          setClickThrough(!useFloating.getState().clickThrough);
      }),
    [meeting, onStart],
  );
}

/**
 * The window's width in the page's own pixels (the interface size zooms the
 * page), followed as it changes: every layout, not only at breakpoints.
 */
export function useWindowWidth() {
  const scale = useAppearance((s) => s.uiScale);
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return effectiveWidth(width, scale);
}

/** A media query whose widths are the page's own, at any interface size. */
export function useMediaQuery(query: string) {
  const scale = useAppearance((s) => s.uiScale);
  const scaled = scaledQuery(query, scale);
  const [matches, setMatches] = useState(() => matchMedia(scaled).matches);
  useEffect(() => {
    const media = matchMedia(scaled);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [scaled]);
  return matches;
}
