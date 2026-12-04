// The trial page as an app on a phone's home screen. Only the page and its
// own files are kept, network first, so the shell still opens on a bad
// connection. Invitations, meetings, model requests, downloads and the speech
// preview model never pass through here.
const CACHE = "gloss-trial-v3";

function own(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname === "/v1" || url.pathname === "/v1/" || url.pathname === "/v1/manifest.webmanifest") return true;
  return url.pathname.startsWith("/v1/web/") && !url.pathname.startsWith("/v1/web/asr-preview/");
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("gloss-trial-") && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (!own(url)) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(url.pathname, copy)));
        }
        return response;
      })
      .catch(() => caches.match(url.pathname).then((hit) => hit || Response.error())),
  );
});
