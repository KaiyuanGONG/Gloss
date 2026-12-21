import type { UiLang } from "./i18n";

type Translate = (zh: string, en: string) => string;

const keys = {
  floating: "G", assist: "H", capture: "S", listen: "L", clickthrough: "T", hide: "B",
};
type Shortcut = keyof typeof keys;

/** Only advertise a global shortcut once the native app confirms registration. */
export function macKey(action: Shortcut, unavailable: readonly string[] | null) {
  return unavailable && !unavailable.includes(action) ? `⌘⌥⇧${keys[action]}` : null;
}

export function globalKeys(lang: UiLang, mac: boolean, unavailable: readonly string[] | null): [string, string][] {
  const en = lang === "en";
  const items: [Shortcut, string][] = [
    ["floating", en ? "Show / hide floating window" : "显示 / 隐藏悬浮窗"],
    ["assist", en ? "Quick assist: What should I say?" : "一键求助：我现在该怎么说？"],
    ["capture", en ? "Capture screen now" : "立即识别屏幕"],
    ["listen", en ? "Start / stop listening" : "开始 / 停止聆听"],
    ["clickthrough", en ? "Toggle floating click-through" : "悬浮窗鼠标穿透 开 / 关"],
  ];
  if (mac) items.unshift(["hide", en ? "Hide / restore Gloss windows" : "隐藏 / 恢复 Gloss 窗口"]);
  return items.map(([action, label]) => {
    if (!mac) return [`Ctrl+Alt+Shift+${keys[action]}`, label];
    const key = `⌘⌥⇧${keys[action]}`;
    return [key, macKey(action, unavailable) ? label : label + (en ? " (unavailable)" : "（不可用）")];
  });
}

export function macShareHint(t: Translate) {
  return t(
    "共享整屏时，其他人可能看到 Gloss 主窗口和悬浮窗。建议只共享要展示的窗口，并检查共享预览。",
    "Sharing your entire screen may show both Gloss windows to others. Share just the window you want to present and check the preview.",
  );
}

export function macHideHint(t: Translate, unavailable: readonly string[] | null) {
  const key = macKey("hide", unavailable);
  return key
    ? t(`按 ${key} 隐藏或恢复 Gloss。隐藏不会暂停聆听。`, `Press ${key} to hide or restore Gloss. Hiding does not pause listening.`)
    : t("从「更多」隐藏 Gloss。点程序坞中的 Gloss 图标恢复。隐藏不会暂停聆听。", "Hide Gloss from More and click its Dock icon to restore it. Hiding does not pause listening.");
}

export function macClicksHint(t: Translate, unavailable: readonly string[] | null) {
  const key = macKey("clickthrough", unavailable);
  return key
    ? t(`按 ${key} 恢复悬浮窗操作`, `Press ${key} to restore clicks`)
    : t("在 Gloss 菜单中选「恢复悬浮窗鼠标操作」", "Choose Gloss → Restore floating window interaction");
}
