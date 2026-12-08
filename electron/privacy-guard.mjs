import fs from "node:fs";

const ALLOWED_LOCAL_SCHEMES = new Set(["file:", "devtools:", "data:", "blob:"]);
const ALLOWED_NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);
const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * Determine whether a request URL is strictly local/loopback and permitted in privacy mode.
 * @param {string} url
 * @returns {boolean}
 */
export function isAllowedInPrivacyMode(url) {
  if (typeof url !== "string" || !url.trim()) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (ALLOWED_LOCAL_SCHEMES.has(parsed.protocol)) return true;
  if (!ALLOWED_NETWORK_SCHEMES.has(parsed.protocol)) return false;
  return ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

/**
 * Evaluate Electron webRequest.onBeforeRequest decision under privacy mode.
 * @param {string} url
 * @param {boolean} privacyEnabled
 * @returns {{ cancel: boolean }}
 */
export function evaluatePrivacyRequest(url, privacyEnabled) {
  return { cancel: Boolean(privacyEnabled) && !isAllowedInPrivacyMode(url) };
}

/**
 * Create an Electron webRequest.onBeforeRequest listener enforcing privacy mode.
 * @param {boolean | (() => boolean)} isPrivacyEnabled
 * @param {(url: string) => void} [onBlocked]
 */
export function createPrivacyRequestHandler(isPrivacyEnabled, onBlocked) {
  return (details, callback) => {
    const enabled =
      typeof isPrivacyEnabled === "function" ? Boolean(isPrivacyEnabled()) : Boolean(isPrivacyEnabled);
    const decision = evaluatePrivacyRequest(details?.url, enabled);
    if (decision.cancel) onBlocked?.(details?.url);
    callback(decision);
  };
}

/**
 * Install the privacy outbound request guard on an Electron Session.webRequest.
 * @param {{ onBeforeRequest: (listener: any) => void }} webRequest
 * @param {boolean | (() => boolean)} isPrivacyEnabled
 * @param {(url: string) => void} [onBlocked]
 * @returns {() => void}
 */
export function installPrivacyRequestGuard(webRequest, isPrivacyEnabled, onBlocked) {
  const handler = createPrivacyRequestHandler(isPrivacyEnabled, onBlocked);
  webRequest.onBeforeRequest(handler);
  return () => webRequest.onBeforeRequest(null);
}

/**
 * Stat-cached reader for `settings.json` `privacy` boolean flag (fail-closed on read errors).
 * @param {{ settingsFile: string, fsMod?: typeof fs }} options
 * @returns {() => boolean}
 */
export function createPrivacyModeReader({ settingsFile, fsMod = fs }) {
  let cache = { mtimeMs: -1, size: -1, ino: -1, privacy: false };

  return () => {
    let stat;
    try {
      stat = fsMod.statSync(settingsFile);
    } catch (error) {
      if (error?.code === "ENOENT") {
        cache = { mtimeMs: -1, size: -1, ino: -1, privacy: false };
        return false;
      }
      return cache.privacy;
    }

    if (stat.mtimeMs === cache.mtimeMs && stat.size === cache.size && stat.ino === cache.ino) {
      return cache.privacy;
    }

    try {
      const parsed = JSON.parse(fsMod.readFileSync(settingsFile, "utf8"));
      cache = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        ino: stat.ino,
        privacy: Boolean(parsed?.privacy),
      };
      return cache.privacy;
    } catch {
      return cache.privacy;
    }
  };
}
