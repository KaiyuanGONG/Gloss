// Report the real bytes received by the stock Vosk worker, keeping its IndexedDB cache.
const originalFetch = self.fetch.bind(self);
self.fetch = async (input, init) => {
  const response = await originalFetch(input, init);
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, self.location.href);
  if (!response.ok || !response.body || url.origin !== self.location.origin ||
      !url.pathname.endsWith("/vosk-model-small-en-us-0.15.zip")) return response;
  const total = Number(response.headers.get("content-length")) || 41_205_931;
  let received = 0, last = -Infinity;
  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      const now = performance.now();
      if (now - last >= 200 || received >= total) {
        self.postMessage({ event: "download-progress", received, total });
        last = now;
      }
      controller.enqueue(chunk);
    },
  }));
  return new Response(stream, { status: response.status, headers: response.headers });
};
importScripts("./vosk-0.0.8-worker.js");
