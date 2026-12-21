// The renderer can choose a permission category, never an arbitrary URL.
// Both screen capture and system audio controls live in the recording pane.
export function mediaSettingsURL(type) {
  const privacy = "x-apple.systempreferences:com.apple.preference.security";
  if (type === "microphone") return privacy + "?Privacy_Microphone";
  if (type === "screen" || type === "audio") return privacy + "?Privacy_ScreenCapture";
  return null;
}

export function mediaAccessStatus(preferences, type) {
  // Electron cannot query the Core Audio tap permission. A live track and
  // samples must be checked separately after the user starts sharing.
  if (type !== "microphone" && type !== "screen") return "unknown";
  try {
    return preferences.getMediaAccessStatus(type);
  } catch {
    return "unknown";
  }
}

// Only called from a requested microphone test or a listening action. After
// a denial macOS requires the user to change access in its settings.
export async function microphoneAccess(preferences) {
  const status = mediaAccessStatus(preferences, "microphone");
  if (status !== "not-determined") return status;
  try {
    return await preferences.askForMediaAccess("microphone") ? "granted" : "denied";
  } catch {
    return "unknown";
  }
}

export function startupMessage(stage, zh) {
  const part = ["startup", "server", "window", "renderer"].includes(stage) ? stage : "startup";
  const code = "MAC-" + part.toUpperCase();
  return zh
    ? `Gloss Preview 未能启动（${code}）。请退出后重试一次。若仍失败，将此代码、芯片和 macOS 版本填入随包清单。无需发送完整日志。`
    : `Gloss Preview could not start (${code}). Quit and try again once. If it still fails, enter this code, your chip and macOS version in the included guide. No full logs needed.`;
}

export function isMainFrame(event, main, origin) {
  if (!main || main.isDestroyed() || event.sender !== main.webContents) return false;
  const frame = event.senderFrame;
  return !!frame && frame === main.webContents.mainFrame &&
    URL.canParse(frame.url) && new URL(frame.url).origin === origin;
}

// The checklist can be named "Gloss Preview" in Safari. Compare the native
// CGWindowID, not a document title or the per-tab suffix of a source ID.
export function macShareSources(sources, windows) {
  const windowID = id => /^window:(\d+):/.exec(id)?.[1];
  const own = new Set();
  for (const win of windows) {
    if (!win || win.isDestroyed()) continue;
    const id = windowID(win.getMediaSourceId());
    if (id) own.add(id);
  }
  return sources.filter(source => !own.has(windowID(source.id)));
}

// Keep the meeting and the renderer alive. A keyboard shortcut, the Dock,
// and the app menu must all be able to recover the same windows.
export function macWindowControls(windows) {
  let hidden = false;
  const live = (win) => win && !win.isDestroyed();
  function hide() {
    hidden = true;
    const { main, floating } = windows();
    if (live(floating)) floating.hide();
    if (live(main)) main.hide();
  }
  function show() {
    const { main, floating } = windows();
    hidden = false;
    if (live(main)) {
      if (main.isMinimized()) main.restore();
      main.show();
    }
    if (live(floating)) floating.showInactive();
  }
  return { hide, show, isHidden: () => hidden, toggle: () => hidden ? show() : hide() };
}

export function registerShortcuts(globalShortcut, bindings, run) {
  const unavailable = [];
  for (const [accelerator, action] of Object.entries(bindings)) {
    try {
      if (globalShortcut.register(accelerator, () => run(action))) continue;
    } catch {
      // Registration may throw or return false. Keep the remaining keys usable.
    }
    unavailable.push(action);
  }
  return unavailable;
}
