import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { readEmail } from "./invite-admin-applications.mjs";
import { renderInvitePage } from "./invite-web/page.mjs";

// sendFile with the folder as its root, so an install under a folder whose
// name starts with a dot (such as ~/.local) still serves its files.
/** @returns {[string, { root: string }]} */
const fromFolder = (file) => [path.basename(file), { root: path.dirname(file) }];

const webAssets = {
  "app.mjs": ["./invite-web/app.mjs", "text/javascript"],
  "styles.css": ["./invite-web/styles.css", "text/css"],
  "favicon.svg": ["./invite-web/icons/favicon.svg", "image/svg+xml"],
};

// Existing installations update through this URL. Remove their offline shell
// so the retired meeting page cannot be opened from its service-worker cache.
const retireWorker = `
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("gloss-trial-")).map((name) => caches.delete(name)));
    await self.registration.unregister();
  })());
});
`;

function optionalHttps(value, name) {
  if (!value) return null;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password)
    throw new Error(name + " must be an HTTPS address.");
  return url;
}

export function attachInviteLanding(app, {
  store, windowsExe, windowsZip, webappUrl, showGitHub, allowApplications,
  douyinUrl, xiaohongshuUrl, contactEmail = "trial@meetgloss.com",
} = {}) {
  const fullWebapp = optionalHttps(webappUrl, "GLOSS_INVITE_WEBAPP_URL");
  if (fullWebapp) fullWebapp.hash = "";
  const douyin = optionalHttps(douyinUrl, "GLOSS_INVITE_DOUYIN_URL");
  const xiaohongshu = optionalHttps(xiaohongshuUrl, "GLOSS_INVITE_XIAOHONGSHU_URL");
  const contact = readEmail(contactEmail);
  if (!contact) throw new Error("GLOSS_INVITE_CONTACT_EMAIL must be an email address.");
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
  app.get("/v1/sw.js", (_req, res) => {
    res.set({ "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", "Service-Worker-Allowed": "/v1" })
      .type("text/javascript").send(retireWorker);
  });
  for (const [name, [source, mime]] of Object.entries(webAssets)) {
    const file = fileURLToPath(new URL(source, import.meta.url));
    app.get(["/invite-assets/" + name, "/v1/web/" + name], (_req, res) => {
      res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).type(mime).sendFile(...fromFolder(file));
    });
  }
  const content = renderInvitePage({
    downloadFormat: windowsPackage ? downloadFormat : undefined,
    webappUrl: fullWebapp?.href, allowApplications, showGitHub,
    douyinUrl: douyin?.href, xiaohongshuUrl: xiaohongshu?.href, contactEmail: contact,
  });
  const securityPolicy = [
    "default-src 'none'", "img-src 'self' data:", "style-src 'self'", "script-src 'self'",
    "connect-src 'self'", "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
  ].join("; ");
  app.get(["/", "/v1", "/v1/"], (_req, res) => {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": securityPolicy,
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Permissions-Policy": "microphone=(), camera=(), display-capture=()",
    }).type("html").send(content);
  });
}
