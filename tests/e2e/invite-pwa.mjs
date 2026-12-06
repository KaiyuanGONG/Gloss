import { once } from "node:events";
import { access } from "node:fs/promises";
import path from "node:path";
import express from "express";
import { root } from "./helpers.mjs";

export const webappUrl = "https://app.meetgloss.test/";

/** Use a real secure context on loopback so Chromium can load AudioWorklets. */
export async function startInvitePwa(t) {
  const directory = path.join(root, "dist-web");
  await access(path.join(directory, "manifest.webmanifest"));
  const app = express();
  app.use(express.static(directory));
  const assets = app.listen(0, "127.0.0.1");
  await once(assets, "listening");
  t.after(() => {
    assets.closeAllConnections();
    return new Promise(resolve => assets.close(resolve));
  });
  return "http://127.0.0.1:" + assets.address().port;
}

export async function connectInvitePwa(context, gateway, pwa) {
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === pwa || url.origin === gateway) return route.continue();
    if (url.origin === new URL(webappUrl).origin && route.request().isNavigationRequest()) {
      return route.fulfill({ status: 302, headers: { Location: pwa + url.pathname + url.search } });
    }
    if (url.origin !== "https://try.meetgloss.com") return route.abort();
    const response = await route.fetch({ url: gateway + url.pathname + url.search, maxRedirects: 0 });
    await route.fulfill({ response });
    await response.dispose();
  });
}
