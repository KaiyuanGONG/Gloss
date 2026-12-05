import { browserAsset, isBrowserAsset } from "./assets.ts";
import { createIndexedStorage } from "./storage.ts";

const worker = globalThis as unknown as {
  location: Location;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  addEventListener(type: "install" | "activate", handler: (event: { waitUntil(task: Promise<unknown>): void }) => void): void;
  addEventListener(type: "fetch", handler: (event: { request: Request; respondWith(task: Promise<Response>): void }) => void): void;
};
const db = createIndexedStorage();

async function fetchWasm(request: Request) {
  const response = await fetch(request);
  if (!response.ok || response.status === 206 || !response.body) return response;

  // Peek on a clone so WASM that Fetch already decoded keeps its original response.
  const reader = response.clone().body!.getReader();
  const magic = new Uint8Array(2);
  let length = 0;
  try {
    while (length < magic.length) {
      const { done, value } = await reader.read();
      if (done) break;
      const prefix = value.subarray(0, magic.length - length);
      magic.set(prefix, length);
      length += prefix.length;
    }
  } finally {
    // The tee's cancellation can wait until the original stream finishes.
    void reader.cancel().catch(() => {});
  }
  if (length < magic.length || magic[0] !== 0x1f || magic[1] !== 0x8b) return response;

  const headers = new Headers(response.headers);
  headers.delete("Content-Encoding");
  headers.delete("Content-Length");
  headers.set("Content-Type", "application/wasm");
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip")), {
    headers, status: response.status, statusText: response.statusText,
  });
}

worker.addEventListener("install", (event) => event.waitUntil(worker.skipWaiting()));
worker.addEventListener("activate", (event) => event.waitUntil(worker.clients.claim()));
worker.addEventListener("fetch", (event) => {
  const { origin, pathname } = new URL(event.request.url);
  if (event.request.method !== "GET" || origin !== worker.location.origin) return;
  if (isBrowserAsset(pathname))
    event.respondWith(browserAsset(db, pathname).catch(() => new Response(null, { status: 503 })));
  else if (pathname.endsWith(".wasm"))
    event.respondWith(fetchWasm(event.request));
});
