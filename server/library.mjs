// Where saved meetings are kept: a folder the user chooses, one subfolder per
// meeting. Settings, keys, documents and the meeting in progress stay in the
// data folder.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { patchSettings, settings } from "./config.mjs";
import { fail } from "./errors.mjs";

/** The system's Documents folder (the desktop app passes its own), else the home folder. */
export function defaultLibraryDir() {
  const given = process.env.GLOSS_DOCUMENTS_DIR?.trim();
  if (given) return path.join(given, "Gloss");
  const documents = path.join(os.homedir(), "Documents");
  return path.join(existsSync(documents) ? documents : os.homedir(), "Gloss");
}
// Two separators of either kind ("\\\\server", "//server", "/\\server") name a
// network share on Windows; nobody keeps a local folder under such a name.
const hasNetworkPrefix = (dir) => typeof dir === "string" && /^[\\/]{2}/.test(dir.trim());
const isNetworkPath = (dir) => {
  if (typeof dir !== "string") return false;
  const trimmed = dir.trim();
  return hasNetworkPrefix(trimmed) || hasNetworkPrefix(path.normalize(trimmed));
};
const fromEnv = () => process.env.GLOSS_LIBRARY_DIR?.trim();
export function libraryDir() {
  const env = fromEnv();
  if (env) return path.resolve(env);
  const chosen = settings({ raw: true }).libraryDir;
  return typeof chosen === "string" && path.isAbsolute(chosen) && !isNetworkPath(chosen) ? chosen : defaultLibraryDir();
}

// Folders that sync services keep in step with their servers.
const SYNCED = /OneDrive|Dropbox|iCloud|Nutstore|坚果云|Nextcloud/i;
export function libraryInfo() {
  const dir = libraryDir();
  return {
    dir,
    defaultDir: defaultLibraryDir(),
    // Set by GLOSS_LIBRARY_DIR: the app cannot change it.
    fixed: !!fromEnv(),
    custom: !!fromEnv() || dir !== defaultLibraryDir(),
    synced: SYNCED.test(dir),
  };
}

/**
 * Whether `dir` names a folder completely on `platform`: on Windows a drive
 * ("C:\\…") or a network share ("\\\\server\\share…"); "/meetings" there
 * would quietly mean the root of whichever drive is current. Elsewhere it
 * starts at "/". Takes the platform so it can be checked on any system.
 */
export function isFullPath(dir, platform = process.platform) {
  if (platform === "win32") return /^[a-zA-Z]:[\\/]/.test(dir) || /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.test(dir);
  return path.posix.isAbsolute(dir);
}
/**
 * Whether a path relative to the library leads out of it: "..", or ".."
 * followed by a separator, or another drive. "..notes" is a folder inside.
 */
export function leavesRoot(relative, paths = path) {
  return relative === ".." || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative);
}

/** Makes `dir` the place for saved meetings, after checking it can be written to. */
export function setLibraryDir(value) {
  if (fromEnv()) throw fail("config", "保存位置由环境变量 GLOSS_LIBRARY_DIR 指定，不能在这里更改。");
  const dir = typeof value === "string" ? value.trim() : "";
  // "" goes back to the default place.
  if (dir && isNetworkPath(dir))
    throw new Error("会议库不支持网络共享路径，请选择本机文件夹。");
  if (dir && (!isFullPath(dir) || dir.length > 1000 || dir.includes("\0")))
    throw new Error("请填写完整的文件夹路径（从盘符或 / 开始）。");
  const target = dir ? path.normalize(dir) : defaultLibraryDir();
  if (dir && isNetworkPath(target))
    throw new Error("会议库不支持网络共享路径，请选择本机文件夹。");
  try {
    mkdirSync(target, { recursive: true });
  } catch (error) {
    throw new Error(`这个文件夹建不出来：${error.message}`);
  }
  const probe = path.join(target, `.gloss-write-test-${process.pid}`);
  try {
    writeFileSync(probe, "");
    rmSync(probe, { force: true });
  } catch (error) {
    throw new Error(`这个文件夹不能写入：${error.message}`);
  }
  patchSettings({ libraryDir: dir ? target : "" });
  return libraryInfo();
}

/**
 * Shows a folder of the library in the system's file manager. The program is
 * started with the path as its only argument, never through a shell, and
 * only for folders inside the library.
 */
export async function openFolder(folder) {
  const root = libraryDir();
  mkdirSync(root, { recursive: true });
  const target = folder ?? root;
  if (!existsSync(target)) throw new Error("这个文件夹已经不在了。");
  if (leavesRoot(path.relative(realpathSync(root), realpathSync(target)))) throw fail("input", "只能打开会议库里的文件夹。");
  const program =
    process.env.GLOSS_FILE_MANAGER?.trim() ||
    (process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open");
  return new Promise((resolve, reject) => {
    const child = spawn(program, [realpathSync(target)], { detached: true, stdio: "ignore", shell: false });
    child.once("error", () => reject(fail("config", "打不开文件管理器，请手动打开这个文件夹。")));
    child.once("spawn", () => {
      child.unref();
      resolve(target);
    });
  });
}
