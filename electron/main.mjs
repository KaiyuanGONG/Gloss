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
} from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
// Window and taskbar icon; Windows takes the multi-size .ico, other platforms the PNG.
const appIcon = path.join(here, process.platform === "win32" ? "icon.ico" : "icon.png");

// An installed app keeps meetings, documents and keys in the user's profile;
// run from the project folder, it shares the web version's data folder.
if (app.isPackaged)
  process.env.GLOSS_DATA_DIR ??= path.join(app.getPath("userData"), "data");
// Saved meetings go to a Gloss folder in the system's Documents by default.
process.env.GLOSS_DOCUMENTS_DIR ??= app.getPath("documents");

if (!app.requestSingleInstanceLock()) app.quit();

/** @type {BrowserWindow | null} */
let main = null;
/** @type {BrowserWindow | null} */
let floating = null;
let floatingLayout = "full";
let fullSize = { width: 500, height: 640 };
let compactWidth = 500;
let origin = "";

// Someone addressed the user: flash every window that is not in front.
ipcMain.on("attention", () => {
  for (const win of [main, floating])
    if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
});
// Click-through: the mouse reaches the meeting app under the floating window
// (moves still arrive, so hovering works). Ctrl+Alt+Shift+T turns it off.
ipcMain.on("floating-click-through", (_, on) => {
  if (floating && !floating.isDestroyed()) floating.setIgnoreMouseEvents(!!on, { forward: true });
});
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

// Keep a window near the same edge when a slide opens or the layout changes.
// Electron display work areas and window bounds both use device-independent pixels.
ipcMain.on("floating-layout", (event, layout, requestedHeight) => {
  if (event.sender !== main?.webContents || !floating || floating.isDestroyed()) return;
  if (layout !== "compact" && layout !== "full") return;
  if (layout === "compact" && !Number.isFinite(requestedHeight)) return;
  const bounds = floating.getBounds();
  const work = screen.getDisplayMatching(bounds).workArea;
  const compact = layout === "compact";
  const minHeight = Math.min(work.height, compact ? 100 : 360);
  const width = Math.min(work.width, compact ? compactWidth : fullSize.width);
  const height = Math.min(work.height, Math.max(minHeight, compact ? Math.min(Math.floor(work.height * 0.8), Math.ceil(requestedHeight)) : fullSize.height));
  const right = work.x + work.width, bottom = work.y + work.height;
  const x = right - (bounds.x + bounds.width) <= 24 ? bounds.x + bounds.width - width : bounds.x;
  const y = bottom - (bounds.y + bounds.height) <= 24 ? bounds.y + bounds.height - height : bounds.y;
  floating.setMinimumSize(Math.min(work.width, 320), minHeight);
  floatingLayout = layout;
  floating.setBounds({
    x: Math.max(work.x, Math.min(x, right - width)),
    y: Math.max(work.y, Math.min(y, bottom - height)),
    width, height,
  });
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
  const preferred = Number(process.env.PORT || 3210);
  if (await isGloss(`http://127.0.0.1:${preferred}`)) return `http://127.0.0.1:${preferred}`;
  // Imported only now, after GLOSS_DATA_DIR is set.
  const [{ createApp }, { default: express }, { modelCatalog }] = await Promise.all([
    import("../server/app.mjs"),
    import("express"),
    import("../server/llm.mjs"),
  ]);
  const server = createApp();
  server.use(express.static(path.join(root, "dist")));
  server.get("/{*path}", (_, res) => res.sendFile(path.join(root, "dist", "index.html")));
  for (const port of [preferred, 3219, 0]) {
    try {
      const listening = await new Promise((resolve, reject) => {
        const s = server.listen(port, "127.0.0.1", () => resolve(s));
        s.on("error", reject);
      });
      modelCatalog().catch(() => {});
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
ipcMain.on("source-picked", (_, { id, choice }) => {
  picks.get(id)?.(choice);
  picks.delete(id);
});
function askForSource(sources, audio) {
  if (!main) return Promise.resolve(null);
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
  ses.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      sameOrigin(details.requestingUrl ?? "") &&
        ["media", "display-capture", "clipboard-sanitized-write", "clipboard-read"].includes(permission),
    ),
  );
  ses.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({
          types: ["screen", "window"],
          thumbnailSize: { width: 320, height: 180 },
        });
        const choices = sources
          .filter((s) => !/^Gloss/.test(s.name))
          .map((s) => ({
            id: s.id,
            name: s.name,
            kind: s.id.startsWith("screen") ? "screen" : "window",
            thumbnail: s.thumbnail.toDataURL(),
          }));
        const chosen = await askForSource(choices, request.audioRequested);
        const source = sources.find((s) => s.id === chosen);
        if (!source) return callback({});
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
      const compact = process.platform === "win32" && /\bglosscompact=1\b/i.test(features);
      // An interview: top centre, under a laptop's webcam.
      const camera = compact && /\bglosscamera=1\b/i.test(features);
      floatingLayout = compact ? "compact" : "full";
      const work = screen.getDisplayMatching(main.getBounds()).workArea;
      const width = Math.min(work.width, compact ? compactWidth : fullSize.width);
      const height = Math.min(work.height, compact ? 154 : fullSize.height);
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width, height,
          ...(compact && {
            x: camera ? Math.round(work.x + (work.width - width) / 2) : Math.max(work.x, work.x + work.width - width - 16),
            y: work.y + Math.min(camera ? 4 : 16, work.height - height),
          }),
          minWidth: Math.min(320, work.width),
          minHeight: Math.min(work.height, compact ? 100 : 360),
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
    show: process.env.GLOSS_HIDE_WINDOWS !== "1",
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
    // Typing in the meeting app's chat must not end up in Gloss.
    if (process.env.GLOSS_HIDE_WINDOWS !== "1") child.showInactive();
    floating = child;
    child.on("focus", () => child.flashFrame(false));
    child.on("will-resize", (_, { width, height }) => {
      if (floatingLayout === "compact") compactWidth = width;
      else fullSize = { width, height };
    });
    child.on("closed", () => {
      if (floating === child) floating = null;
    });
  });
  main.on("focus", () => main?.flashFrame(false));
  main.on("closed", () => {
    main = null;
  });
  void main.loadURL(url);
}

// Global shortcuts use Ctrl+Alt+Shift so they never take a key from the
// meeting app (Teams and Zoom use Ctrl+Shift and Alt combinations).
const SHORTCUTS = {
  "CommandOrControl+Alt+Shift+G": "floating",
  "CommandOrControl+Alt+Shift+H": "assist",
  "CommandOrControl+Alt+Shift+S": "capture",
  "CommandOrControl+Alt+Shift+L": "listen",
  "CommandOrControl+Alt+Shift+T": "clickthrough",
};

app.on("second-instance", () => {
  if (!main) return;
  if (main.isMinimized()) main.restore();
  main.focus();
});
app.whenReady().then(async () => {
  const isZh = app.getLocale().toLowerCase().startsWith("zh");
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Gloss",
        submenu: [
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
  const url = await startServer();
  origin = new URL(url).origin;
  setupSession();
  createWindow(url);
  for (const [accelerator, name] of Object.entries(SHORTCUTS))
    globalShortcut.register(accelerator, () => main?.webContents.send("shortcut", name));
});
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => app.quit());
