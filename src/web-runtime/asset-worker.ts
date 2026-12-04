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

worker.addEventListener("install", (event) => event.waitUntil(worker.skipWaiting()));
worker.addEventListener("activate", (event) => event.waitUntil(worker.clients.claim()));
worker.addEventListener("fetch", (event) => {
  const { origin, pathname } = new URL(event.request.url);
  if (event.request.method === "GET" && origin === worker.location.origin && isBrowserAsset(pathname))
    event.respondWith(browserAsset(db, pathname).catch(() => new Response(null, { status: 503 })));
});
