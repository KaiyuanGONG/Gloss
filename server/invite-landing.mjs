import { statSync } from "node:fs";
import path from "node:path";
import express from "express";

import { fileURLToPath } from "node:url";
import { renderInvitePage } from "./invite-web/page.mjs";
import { attachVoskRoutes, createVoskCache, voskDirectory } from "./vosk-model.mjs";

// sendFile with the folder as its root, so an install under a folder whose
// name starts with a dot (such as ~/.local) still serves its files.
/** @returns {[string, { root: string }]} */
const fromFolder = (file) => [path.basename(file), { root: path.dirname(file) }];

// Only these browser assets are public. The meeting server, store, and operator
// files live outside this list.
const webAssets = {
  "app.mjs": "./invite-web/app.mjs",
  "identity.mjs": "./invite-web/identity.mjs",
  "capture.mjs": "./invite-web/capture.mjs",
  "live-preview.mjs": "./invite-web/live-preview.mjs",
  "meeting.mjs": "./invite-web/meeting.mjs",
  "invite-model-errors.mjs": "../src/lib/invite-model-errors.mjs",
  "photo.mjs": "./invite-web/photo.mjs",
  "styles.css": "./invite-web/styles.css",
  "audio-segmenter.mjs": "../src/lib/audio-segmenter.mjs",
  "openrouter-budget.mjs": "../src/lib/openrouter-budget.mjs",
  "stream-events.mjs": "../src/lib/stream-events.mjs",
  "pcm-worklet.js": "../public/pcm-worklet.js",
};

// Icons for the tab and for installing the page on a phone's home screen.
const iconAssets = [
  ["icon-192.png", "image/png"], ["icon-512.png", "image/png"], ["icon-maskable-512.png", "image/png"],
  ["apple-touch-icon.png", "image/png"], ["favicon.svg", "image/svg+xml"],
];

export function attachInviteLanding(app, { store, windowsExe, windowsZip, webappUrl, showGitHub, providerLabel, allowApplications } = {}) {
  const fullWebapp = webappUrl ? new URL(webappUrl) : null;
  if (fullWebapp && (fullWebapp.protocol !== "https:" || fullWebapp.username || fullWebapp.password))
    throw new Error("GLOSS_INVITE_WEBAPP_URL must be an HTTPS address.");
  const previewAssets = [
    ["vosk-0.0.8-worker.js", "text/javascript"],
    ["draft-worker.js", "text/javascript"],
    ["COPYING.txt", "text/plain"], ["NOTICE.txt", "text/plain"], ["MODEL-NOTICE.txt", "text/plain"],
  ];
  attachVoskRoutes(app, "/v1/web/asr-preview", createVoskCache({ dir: voskDirectory({ gateway: true }) }));
  for (const [asset, mime] of previewAssets) {
    const file = fileURLToPath(new URL("../public/asr-preview/" + asset, import.meta.url));
    app.get("/v1/web/asr-preview/" + asset, (_req, res) => {
      res.set({ "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" })
        .type(mime).sendFile(...fromFolder(file));
    });
  }
  const windowsPackage = windowsExe || windowsZip;
  const downloadFormat = windowsExe ? "exe" : "zip";
  if (windowsPackage) {
    const file = path.resolve(windowsPackage);
    if (path.extname(file).toLowerCase() !== "." + downloadFormat || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      const format = downloadFormat.toUpperCase();
      throw new Error(`GLOSS_INVITE_WINDOWS_${format} must point to a Windows client ${format} file.`);
    }
    const filename = windowsExe ? path.basename(file) : "Gloss-Windows-x64.zip";
    app.post("/v1/download/windows", express.urlencoded({ extended: false, limit: "1kb", parameterLimit: 1, inflate: false }), (req, res) => {
      store.authorizeDownload(req.body?.code);
      res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
      res.download(file, filename, { cacheControl: false }, (error) => {
        if (!error || res.destroyed) return;
        if (res.headersSent) return res.destroy();
        res.removeHeader("Content-Disposition");
        res.status(503).type("text").send("暂时无法下载 Windows 试用版。请联系邀请方。");
      });
    });
  }
  for (const [name, mime] of iconAssets) {
    const file = fileURLToPath(new URL("./invite-web/icons/" + name, import.meta.url));
    app.get("/v1/web/" + name, (_req, res) => {
      res.set({ "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" }).type(mime).sendFile(...fromFolder(file));
    });
  }
  // The app manifest and the service worker cover /v1, where invitation links
  // open, as well as /v1/, where the installed app starts.
  const manifest = fileURLToPath(new URL("./invite-web/manifest.webmanifest", import.meta.url));
  app.get("/v1/manifest.webmanifest", (_req, res) => {
    res.set({ "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" }).type("application/manifest+json").sendFile(...fromFolder(manifest));
  });
  const worker = fileURLToPath(new URL("./invite-web/sw.js", import.meta.url));
  app.get("/v1/sw.js", (_req, res) => {
    res.set({ "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", "Service-Worker-Allowed": "/v1" })
      .type("text/javascript").sendFile(...fromFolder(worker));
  });
  for (const [name, source] of Object.entries(webAssets)) {
    const file = fileURLToPath(new URL(source, import.meta.url));
    app.get("/v1/web/" + name, (_req, res) => {
      res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" })
        .type(name.endsWith(".css") ? "text/css" : "text/javascript").sendFile(...fromFolder(file));
    });
  }
  const content = renderInvitePage({
    downloadFormat: windowsPackage ? downloadFormat : undefined,
    providerLabel, webappUrl: fullWebapp?.href, allowApplications, showGitHub,
  });
  const securityPolicy = [
    "default-src 'none'", "base-uri 'none'", windowsPackage ? "form-action 'self'" : "form-action 'none'", "frame-ancestors 'none'",
    "style-src 'self'", "script-src 'self'", "connect-src 'self'", "worker-src 'self'",
    // Its own icons, and the thumbnails of photos taken in the meeting.
    "img-src 'self' blob:", "manifest-src 'self'",
  ].join("; ");
  app.get("/", (_req, res) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).redirect(302, "/v1");
  });
  app.get(["/v1", "/v1/"], (_req, res) => {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": securityPolicy,
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Permissions-Policy": "microphone=(self), camera=(), display-capture=()",
    }).type("html").send(content);
  });
}
