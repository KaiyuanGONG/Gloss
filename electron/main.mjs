// Gloss desktop app: the local server and the web UI in one window, plus what
// a browser tab cannot do: computer audio from any shared window (loopback),
// Windows screen-share exclusion, an always-on-top floating window and
// global shortcuts.
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  session,
  shell,
  systemPreferences,
} from "electron";
import { acceleratorMap, resolveGlobalShortcuts } from "../src/lib/shortcut-config.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPrivacyModeReader, installPrivacyRequestGuard } from "./privacy-guard.mjs";
import {
  isMainFrame,
  macShareSources,
  macWindowControls,
  mediaAccessStatus,
  mediaSettingsURL,
  microphoneAccess,
  startupMessage,
} from "./mac-desktop.mjs";
import { deviceInfo, probeLibraries } from "./mac-device.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const isMac = process.platform === "darwin";
const macPreview = isMac && Boolean(app.isPackaged);
const macSmoke = macPreview && process.env.GLOSS_MAC_SMOKE === "1";
const hideAtStartup = macSmoke || process.env.GLOSS_HIDE_WINDOWS === "1";
// Never fall through to a real profile if the smoke flag was set by hand.
if (macSmoke) {
  const profile = app.commandLine.getSwitchValue("user-data-dir");
  const dirs = [profile, process.env.GLOSS_DATA_DIR, process.env.GLOSS_LIBRARY_DIR, process.env.GLOSS_DOCUMENTS_DIR];
  if (!dirs.every((dir) => dir && path.isAbsolute(dir) && path.dirname(dir) === process.env.TMPDIR)) {
    console.error("GLOSS_MAC_SMOKE_FAILED isolated profile required");
    process.exit(1);
  }
  app.setPath("userData", profile);
}
// Window and taskbar icon; Windows takes the multi-size .ico, other platforms the PNG.
const appIcon = path.join(here, process.platform === "win32" ? "icon.ico" : "icon.png");

// An installed app keeps meetings, documents and keys in the user's profile;
// run from the project folder, it shares the web version's data folder.
if (app.isPackaged)
  process.env.GLOSS_DATA_DIR ??= path.join(app.getPath("userData"), "data");
// library.mjs appends "Gloss". Give the preview its own default without
// locking the user out of choosing a different folder in Settings.
process.env.GLOSS_DOCUMENTS_DIR ??= macPreview
  ? path.join(app.getPath("documents"), "Gloss Preview")
  : app.getPath("documents");

if (!app.requestSingleInstanceLock()) app.quit();

/** @type {BrowserWindow | null} */
let main = null;
/** @type {BrowserWindow | null} */
let floating = null;
let clickThroughKey = "";
let unavailableShortcuts = [];
let registeredBindings;
let clickThroughKeyReady = false;
let clickThrough = false;
let floatingLayout = "full";
const DEFAULT_FULL_SIZE = { width: 500, height: 640 };
const DEFAULT_COMPACT_SIZE = { width: 500, height: 154, locked: false };
let fullSize = { ...DEFAULT_FULL_SIZE };
let compactWidth = DEFAULT_COMPACT_SIZE.width;
let compactHeight = DEFAULT_COMPACT_SIZE.height;
let compactHeightLocked = DEFAULT_COMPACT_SIZE.locked;
let programmaticResize = false;
let saveFloatingTimer = null;
let origin = "";
const macWindows = isMac ? macWindowControls(() => ({ main, floating })) : null;
let smokeStage = "startup";
let pickerGeneration = 0;

if (isMac) {
  const trusted = (event) => !macSmoke && isMainFrame(event, main, origin);
  let libraries;
  ipcMain.handle("mac-preview-device", (event) => {
    if (!trusted(event)) return null;
    return deviceInfo(process.getSystemVersion(), process.arch, app.runningUnderARM64Translation);
  });
  ipcMain.handle("mac-preview-libraries", (event) => {
    if (!trusted(event)) return null;
    return libraries ??= probeLibraries(process.resourcesPath).catch(() => null);
  });
  ipcMain.on("mac-preview-cancel-pick", (event) => {
    if (!trusted(event)) return;
    // Permission prompts and OS window enumeration can outlive a preflight.
    pickerGeneration++;
    for (const finish of picks.values()) finish(null);
    picks.clear();
  });
  ipcMain.handle("mac-media-access", (event, type) =>
    trusted(event) ? mediaAccessStatus(systemPreferences, type) : "unknown");
  ipcMain.handle("mac-request-mic", (event) =>
    trusted(event) && !macWindows.isHidden() ? microphoneAccess(systemPreferences) : "denied");
  ipcMain.handle("mac-media-settings", async (event, type) => {
    const url = mediaSettingsURL(type);
    if (!url || !trusted(event)) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle("mac-unavailable-shortcuts", (event) => trusted(event) ? [...unavailableShortcuts] : []);
  ipcMain.on("mac-hide-windows", (event) => {
    if (trusted(event)) macWindows.hide();
  });
}

function floatingStatePath() {
  return path.join(app.getPath("userData"), "floating-window.json");
}

function finiteMin(value, min, fallback) {
  return Number.isFinite(value) && value >= min ? Math.round(value) : fallback;
}

function loadFloatingState() {
  try {
    const raw = fs.readFileSync(floatingStatePath(), "utf8");
    const parsed = JSON.parse(raw);
    fullSize = {
      width: finiteMin(parsed?.full?.width, 320, DEFAULT_FULL_SIZE.width),
      height: finiteMin(parsed?.full?.height, 360, DEFAULT_FULL_SIZE.height),
    };
    compactWidth = finiteMin(parsed?.compact?.width, 320, DEFAULT_COMPACT_SIZE.width);
    compactHeight = finiteMin(parsed?.compact?.height, 100, DEFAULT_COMPACT_SIZE.height);
    compactHeightLocked = Boolean(parsed?.compact?.locked);
  } catch {
    fullSize = { ...DEFAULT_FULL_SIZE };
    compactWidth = DEFAULT_COMPACT_SIZE.width;
    compactHeight = DEFAULT_COMPACT_SIZE.height;
    compactHeightLocked = DEFAULT_COMPACT_SIZE.locked;
  }
}

function saveFloatingState() {
  if (saveFloatingTimer) {
    clearTimeout(saveFloatingTimer);
    saveFloatingTimer = null;
  }
  try {
    const file = floatingStatePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          full: { width: fullSize.width, height: fullSize.height },
          compact: {
            width: compactWidth,
            height: compactHeight,
            locked: compactHeightLocked,
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  } catch {
    /* ignore persistence failures */
  }
}

function scheduleSaveFloatingState() {
  if (saveFloatingTimer) clearTimeout(saveFloatingTimer);
  saveFloatingTimer = setTimeout(saveFloatingState, 250);
}

function sendFloatingState() {
  if (main && !main.isDestroyed())
    main.webContents.send("floating-state", { compactHeightLocked });
}

function applyFloatingBounds(bounds, minSize) {
  if (!floating || floating.isDestroyed()) return;
  programmaticResize = true;
  try {
    if (minSize) floating.setMinimumSize(minSize.width, minSize.height);
    floating.setBounds(bounds);
  } finally {
    programmaticResize = false;
  }
}

// Someone addressed the user: flash every window that is not in front.
ipcMain.on("attention", () => {
  if (macWindows?.isHidden()) return;
  for (const win of [main, floating])
    if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
});
// Never let a renderer enable click-through without a working escape key.
// Restoring the mouse must work even when that key is no longer registered.
function setFloatingClickThrough(on) {
  if (!floating || floating.isDestroyed()) return false;
  const enable = on && clickThroughKeyReady && globalShortcut.isRegistered(clickThroughKey);
  floating.setIgnoreMouseEvents(enable, { forward: true });
  clickThrough = enable;
  return enable;
}
ipcMain.handle("floating-click-through", (event, on) =>
  event.sender === main?.webContents && setFloatingClickThrough(on === true),
);
function restoreFloatingMouse() {
  setFloatingClickThrough(false);
  if (main && !main.isDestroyed()) main.webContents.send("floating-mouse-restored");
}
// Choosing where saved meetings go, with the system's own folder dialog.
ipcMain.handle("pick-folder", async (event, current) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const options = {
    properties: ["openDirectory", "createDirectory"],
    ...(typeof current === "string" && current ? { defaultPath: current } : {}),
  };
  const result = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
  return result.canceled ? null : (result.filePaths[0] ?? null);
});
ipcMain.on("floating-opacity", (_, value) => {
  const v = Number(value);
  if (floating && !floating.isDestroyed() && v >= 0.3 && v <= 1) floating.setOpacity(v);
});

ipcMain.handle("floating-get-state", (event) =>
  event.sender === main?.webContents
    ? { compactHeightLocked }
    : { compactHeightLocked: false },
);
ipcMain.on("floating-unlock-height", (event) => {
  if (event.sender !== main?.webContents) return;
  compactHeightLocked = false;
  saveFloatingState();
  sendFloatingState();
});

// Keep a window near the same edge when a slide opens or the layout changes.
// Electron display work areas and window bounds both use device-independent pixels.
ipcMain.on("floating-layout", (event, layout, requestedHeight) => {
  if (event.sender !== main?.webContents || !floating || floating.isDestroyed()) return;
  if (layout !== "compact" && layout !== "full") return;
  const compact = layout === "compact";
  if (compact && !compactHeightLocked && !Number.isFinite(requestedHeight)) return;
  const bounds = floating.getBounds();
  const work = screen.getDisplayMatching(bounds).workArea;
  const minWidth = Math.min(work.width, 320);
  const minHeight = Math.min(work.height, compact ? 100 : 360);
  const switching = floatingLayout !== layout;
  floatingLayout = layout;
  const right = work.x + work.width;
  const bottom = work.y + work.height;
  if (compact && compactHeightLocked && !switching) {
    const width = Math.min(work.width, Math.max(minWidth, bounds.width));
    const height = Math.min(work.height, Math.max(minHeight, bounds.height));
    const x = Math.max(work.x, Math.min(bounds.x, right - width));
    const y = Math.max(work.y, Math.min(bounds.y, bottom - height));
    if (x !== bounds.x || y !== bounds.y || width !== bounds.width || height !== bounds.height) {
      applyFloatingBounds({ x, y, width, height }, { width: minWidth, height: minHeight });
    }
    return;
  }
  const width = Math.min(work.width, Math.max(minWidth, compact ? compactWidth : fullSize.width));
  const targetHeight = compact
    ? (compactHeightLocked ? compactHeight : Math.ceil(requestedHeight))
    : fullSize.height;
  const height = Math.min(work.height, Math.max(minHeight, targetHeight));
  const x = right - (bounds.x + bounds.width) <= 24 ? bounds.x + bounds.width - width : bounds.x;
  const y = bottom - (bounds.y + bounds.height) <= 24 ? bounds.y + bounds.height - height : bounds.y;
  applyFloatingBounds(
    {
      x: Math.max(work.x, Math.min(x, right - width)),
      y: Math.max(work.y, Math.min(y, bottom - height)),
      width,
      height,
    },
    { width: minWidth, height: minHeight },
  );
});

async function isGloss(url) {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) });
    return (await res.json()).app === "gloss-local";
  } catch {
    return false;
  }
}

/** Reuses a Gloss server that is already running, or starts one in-process. */
async function startServer() {
  // Keep the Mac preview's origin stable for IndexedDB without ever attaching
  // its privileged bridge to another Gloss server (or to an older release).
  const preferred = macPreview ? 3221 : Number(process.env.PORT || 3210);
  if (!macPreview && await isGloss(`http://127.0.0.1:${preferred}`)) return `http://127.0.0.1:${preferred}`;
  // Imported only now, after GLOSS_DATA_DIR is set.
  const [{ createApp }, { default: express }, { modelCatalog }] = await Promise.all([
    import("../server/app.mjs"),
    import("express"),
    import("../server/llm.mjs"),
  ]);
  const server = createApp();
  server.use(express.static(path.join(root, "dist")));
  server.get("/{*path}", (_, res) => res.sendFile(path.join(root, "dist", "index.html")));
  const ports = macSmoke ? [0] : macPreview ? [preferred, 0] : [preferred, 3219, 0];
  for (const port of ports) {
    try {
      const listening = await new Promise((resolve, reject) => {
        const s = server.listen(port, "127.0.0.1", (error) => error ? reject(error) : resolve(s));
        s.on("error", reject);
      });
      if (!macPreview) modelCatalog().catch(() => {});
      return `http://127.0.0.1:${listening.address().port}`;
    } catch {
      /* port taken: try the next one */
    }
  }
  throw new Error("No free port for the Gloss server.");
}

// The screen/window picker is drawn by the app itself (themed, with
// thumbnails); the main process waits for the choice.
const picks = new Map();
let pickSeq = 0;
ipcMain.on("source-picked", (event, { id, choice }) => {
  if (isMac && !isMainFrame(event, main, origin)) return;
  picks.get(id)?.(choice);
  picks.delete(id);
});
function askForSource(sources, audio) {
  if (!main || macWindows?.isHidden() || !sources.length) return Promise.resolve(null);
  const id = ++pickSeq;
  main.show();
  main.focus();
  return new Promise((resolve) => {
    picks.set(id, resolve);
    main.webContents.send("pick-source", { id, sources, audio });
  });
}

function setupSession() {
  const ses = session.defaultSession;
  const settingsFile = path.join(process.env.GLOSS_DATA_DIR || path.join(root, "data"), "settings.json");
  installPrivacyRequestGuard(ses.webRequest, macSmoke ? true : createPrivacyModeReader({ settingsFile }));
  ses.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      !macSmoke && sameOrigin(details.requestingUrl ?? "") &&
        ["media", "display-capture", "clipboard-sanitized-write", "clipboard-read"].includes(permission),
    ),
  );
  ses.setDisplayMediaRequestHandler(
    async (request, callback) => {
      if (macSmoke || macWindows?.isHidden() || (isMac && !sameOrigin(request.securityOrigin))) {
        return callback({});
      }
      try {
        const generation = pickerGeneration;
        const sources = await desktopCapturer.getSources({
          types: ["screen", "window"],
          thumbnailSize: { width: 320, height: 180 },
        });
        if (generation !== pickerGeneration) return callback({});
        const selectable = isMac ? macShareSources(sources, [main, floating]) : sources.filter((s) => !/^Gloss/.test(s.name));
        const choices = selectable
          .map((s) => ({
            id: s.id,
            name: s.name,
            kind: s.id.startsWith("screen") ? "screen" : "window",
            thumbnail: s.thumbnail.toDataURL(),
          }));
        const chosen = await askForSource(choices, request.audioRequested);
        const source = selectable.find((s) => s.id === chosen);
        if (generation !== pickerGeneration || !source || macWindows?.isHidden()) return callback({});
        // "loopback" is everything the computer plays, whichever window is shared.
        callback({ video: source, ...(request.audioRequested ? { audio: "loopback" } : {}) });
      } catch {
        callback({});
      }
    },
    { useSystemPicker: false },
  );
}

function sameOrigin(target) {
  return URL.canParse(target) && new URL(target).origin === origin;
}

function openExternalLink(target) {
  if (URL.canParse(target) && ["https:", "http:"].includes(new URL(target).protocol) && !sameOrigin(target))
    void shell.openExternal(target).catch(() => {});
}

function guardNavigation(contents, allowFloating = false) {
  const checkDestination = (event) => {
    if (sameOrigin(event.url)) return;
    event.preventDefault();
    openExternalLink(event.url);
  };
  contents.on("will-navigate", checkDestination);
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame) checkDestination(event);
  });
  contents.setWindowOpenHandler(({ url: target, frameName, features }) => {
    if (allowFloating && frameName === "gloss-floating" && target === "about:blank") {
      const compact = (process.platform === "win32" || isMac) && /\bglosscompact=1\b/i.test(features);
      // An interview: top centre, under a laptop's webcam.
      const camera = compact && /\bglosscamera=1\b/i.test(features);
      floatingLayout = compact ? "compact" : "full";
      const work = screen.getDisplayMatching(main.getBounds()).workArea;
      const minWidth = Math.min(320, work.width);
      const minHeight = Math.min(work.height, compact ? 100 : 360);
      const width = Math.min(work.width, Math.max(minWidth, compact ? compactWidth : fullSize.width));
      const targetHeight = compact ? (compactHeightLocked ? compactHeight : 154) : fullSize.height;
      const height = Math.min(work.height, Math.max(minHeight, targetHeight));
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width, height,
          ...(compact && {
            x: camera ? Math.round(work.x + (work.width - width) / 2) : Math.max(work.x, work.x + work.width - width - 16),
            y: work.y + Math.max(0, Math.min(camera ? 4 : 16, work.height - height)),
          }),
          minWidth,
          minHeight,
          frame: false,
          alwaysOnTop: true,
          // Shown without taking focus from the meeting app (see below).
          show: false,
          title: app.getLocale().toLowerCase().startsWith("zh") ? "Gloss 悬浮窗" : "Gloss Floating Window",
          icon: appIcon,
          backgroundColor: nativeTheme.shouldUseDarkColors ? "#141416" : "#f5f5f7",
          webPreferences: { backgroundThrottling: false },
        },
      };
    }
    openExternalLink(target);
    return { action: "deny" };
  });
}

function createWindow(url) {
  main = new BrowserWindow({
    // Automated checks run without putting a window on the screen.
    show: !hideAtStartup,
    width: 1440,
    height: 900,
    minWidth: 380,
    minHeight: 560,
    title: "Gloss",
    icon: appIcon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#141416" : "#f5f5f7",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      ...(isMac && !macSmoke && { additionalArguments: ["--gloss-preview-check"] }),
      contextIsolation: true,
      sandbox: true,
      // Keep transcription and screen watching running behind the meeting app.
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  // Exclude the app from screen sharing and its own screen recognition on Windows.
  main.setContentProtection(true);
  guardNavigation(main.webContents, true);
  main.webContents.on("did-create-window", (child) => {
    guardNavigation(child.webContents);
    child.setAlwaysOnTop(true, "screen-saver");
    child.setContentProtection(true);
    if (isMac) child.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // Typing in the meeting app's chat must not end up in Gloss.
    if (!hideAtStartup && !macWindows?.isHidden()) child.showInactive();
    floating = child;
    clickThrough = false;
    sendFloatingState();
    let dragChangedCompactHeight = false;
    child.on("focus", () => child.flashFrame(false));
    child.on("will-resize", (_, newBounds, details) => {
      if (programmaticResize) return;
      const width = Math.max(320, Math.round(newBounds.width));
      const height = Math.round(newBounds.height);
      if (floatingLayout === "compact") {
        compactWidth = width;
        const currentHeight = child.getBounds().height;
        const edge = typeof details?.edge === "string" ? details.edge : "";
        const verticalEdge = edge.includes("top") || edge.includes("bottom");
        const heightChanged = verticalEdge ? height !== currentHeight : Math.abs(height - currentHeight) > 1;
        if (compactHeightLocked || heightChanged) {
          compactHeight = Math.max(100, height);
          dragChangedCompactHeight = true;
          if (!compactHeightLocked) {
            compactHeightLocked = true;
            sendFloatingState();
          }
        }
      } else {
        fullSize = { width, height: Math.max(360, height) };
      }
      scheduleSaveFloatingState();
    });
    child.on("resized", () => {
      if (programmaticResize) return;
      const { width, height } = child.getBounds();
      if (floatingLayout === "compact") {
        compactWidth = Math.max(320, width);
        if (compactHeightLocked || dragChangedCompactHeight) {
          compactHeight = Math.max(100, height);
          if (!compactHeightLocked) {
            compactHeightLocked = true;
            sendFloatingState();
          }
        }
        dragChangedCompactHeight = false;
      } else {
        fullSize = { width: Math.max(320, width), height: Math.max(360, height) };
      }
      saveFloatingState();
    });
    if (process.platform !== "win32" && process.platform !== "darwin") {
      child.on("resize", () => {
        if (programmaticResize) return;
        const { width, height } = child.getBounds();
        fullSize = { width: Math.max(320, width), height: Math.max(360, height) };
        scheduleSaveFloatingState();
      });
    }
    child.on("closed", () => {
      if (saveFloatingTimer) saveFloatingState();
      if (floating === child) {
        floating = null;
        clickThrough = false;
      }
    });
  });
  main.on("focus", () => main?.flashFrame(false));
  main.on("closed", () => {
    main = null;
  });
  return main.loadURL(url);
}

function getShortcutStatus() {
  return { unavailable: [...unavailableShortcuts], clickThroughAvailable: clickThroughKeyReady };
}

function dispatchShortcut(name) {
  // Recover natively even if the page ignores shortcut events.
  if (name === "clickthrough" && clickThrough) return restoreFloatingMouse();
  if (name === "hide") {
    if (isMac) return macWindows.toggle();
    const hide = main?.isVisible() || floating?.isVisible();
    for (const win of [main, floating]) {
      if (!win || win.isDestroyed()) continue;
      if (hide) win.hide();
      else win.showInactive();
    }
    return;
  }
  main?.webContents.send("shortcut", name);
}

function syncGlobalShortcuts(overrides) {
  const resolved = resolveGlobalShortcuts(overrides, process.platform);
  const signature = JSON.stringify(resolved.bindings);
  if (signature === registeredBindings && !unavailableShortcuts.length &&
      (!clickThroughKeyReady || globalShortcut.isRegistered(clickThroughKey))) return getShortcutStatus();
  clickThroughKeyReady = false;
  if (registeredBindings) globalShortcut.unregisterAll();
  registeredBindings = signature;
  clickThroughKey = resolved.bindings.clickthrough || "";
  unavailableShortcuts = [];
  for (const [accelerator, name] of Object.entries(acceleratorMap(resolved.bindings))) {
    try {
      if (globalShortcut.register(accelerator, () => dispatchShortcut(name))) continue;
    } catch {
      // A refused accelerator must not prevent registration of the others.
    }
    unavailableShortcuts.push(name);
  }
  clickThroughKeyReady = resolved.clickThroughAvailable && !unavailableShortcuts.includes("clickthrough");
  if (clickThrough && !clickThroughKeyReady) restoreFloatingMouse();
  return getShortcutStatus();
}

ipcMain.handle("sync-global-shortcuts", (event, overrides) =>
  event.sender === main?.webContents ? syncGlobalShortcuts(overrides) : null,
);
ipcMain.handle("get-shortcut-status", (event) =>
  event.sender === main?.webContents ? getShortcutStatus() : null,
);

app.on("second-instance", () => {
  if (!main) return;
  if (isMac) return macWindows.show();
  if (main.isMinimized()) main.restore();
  main.focus();
});
if (isMac && !hideAtStartup) app.on("activate", () => macWindows.show());

async function startDesktop() {
  const isZh = app.getLocale().toLowerCase().startsWith("zh");
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Gloss",
        submenu: [
          ...(isMac ? [
            { label: isZh ? "隐藏 Gloss" : "Hide Gloss", accelerator: "Command+H", click: macWindows.hide },
            { label: isZh ? "显示 Gloss" : "Show Gloss", click: macWindows.show },
            {
              label: isZh ? "检查这台 Mac…" : "Check this Mac…",
              click: () => {
                macWindows.show();
                main?.webContents.send("open-mac-check");
              },
            },
            { type: "separator" },
          ] : []),
          { label: isZh ? "恢复悬浮窗鼠标操作" : "Restore floating window interaction", click: restoreFloatingMouse },
          ...(!app.isPackaged ? [
            { role: "reload", label: isZh ? "重新加载" : "Reload" },
            { role: "toggleDevTools", label: isZh ? "开发者工具" : "Toggle Developer Tools" },
            { type: "separator" },
          ] : []),
          { role: "quit", label: isZh ? "退出" : "Quit" },
        ],
      },
      { role: "editMenu", label: isZh ? "编辑" : "Edit" },
    ]),
  );
  smokeStage = "server";
  const url = await startServer();
  origin = new URL(url).origin;
  loadFloatingState();
  setupSession();
  if (!macSmoke) {
    // A separate Gloss process may own the server. Use its saved preferences
    // before the renderer loads, then follow subsequent changes over IPC.
    const config = await fetch(`${origin}/api/config`, { signal: AbortSignal.timeout(2000), redirect: "error" })
      .then((response) => response.json()).catch(() => null);
    // Servers predating rebinds serve a renderer with only the original actions.
    // Leave newer chords free until a capable renderer syncs its own bindings.
    if (config || isMac) {
      syncGlobalShortcuts(config?.globalShortcuts ?? (isMac ? {} : {
        assistSnap: "", cycleLayer: "", scrollUp: "", scrollDown: "", hide: "",
      }));
    }
  }
  smokeStage = "window";
  await createWindow(url);
  if (macSmoke) {
    const { verifyMacPreview } = await import("./mac-smoke.mjs");
    await verifyMacPreview(main.webContents, url, (stage) => { smokeStage = stage; });
    process.stdout.write("GLOSS_MAC_SMOKE_OK\n", () => app.exit(0));
  }
}

app.whenReady().then(startDesktop).catch((error) => {
  if (macPreview && !macSmoke) {
    dialog.showErrorBox("Gloss Preview", startupMessage(smokeStage, app.getLocale().toLowerCase().startsWith("zh")));
    app.exit(1);
    return;
  }
  if (!macSmoke) throw error;
  console.error("GLOSS_MAC_SMOKE_FAILED", smokeStage, error?.code || error?.name);
  app.exit(1);
});
app.on("will-quit", () => {
  if (saveFloatingTimer) saveFloatingState();
  globalShortcut.unregisterAll();
});
app.on("window-all-closed", () => app.quit());
