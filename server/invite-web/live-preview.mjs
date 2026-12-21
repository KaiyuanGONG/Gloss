// Optional streaming drafts used by the full app's audio capture.
export async function openLivePreview({ onText, signal }) {
  signal?.throwIfAborted();
  const base = "/asr-preview/";
  const worker = new Worker(base + "draft-worker.js");
  const progress = (phase, percent) => globalThis.dispatchEvent(new CustomEvent("gloss-live-preview-progress", { detail: { phase, percent } }));
  let recognizer, committed = "", closed = false;
  const reset = () => {
    if (closed) return;
    if (recognizer) worker.postMessage({ action: "remove", recognizerId: recognizer });
    committed = "";
    recognizer = crypto.randomUUID();
    worker.postMessage({ action: "create", recognizerId: recognizer, sampleRate: 16_000 });
  };
  try {
    await new Promise((resolve, reject) => {
      let timer, poll, finished = false, clientBytes = false, lastServerBytes = -1;
      const statusFetch = new AbortController();
      const deadline = setTimeout(() => settle(reject, new Error("Speech preview initialization timed out")), 360_000);
      const watch = () => {
        clearTimeout(timer);
        timer = setTimeout(() => settle(reject, new Error("Speech preview download stalled")), 90_000);
      };
      const update = (kind, received, total) => {
        watch();
        progress(kind, Math.max(0, Math.min(100, Math.floor(100 * received / total))));
      };
      // The server may first be fetching the archive into its verified local cache.
      async function serverProgress() {
        if (finished || clientBytes) return;
        try {
          const response = await fetch(base + "status", { cache: "no-store", signal: statusFetch.signal });
          if (response.ok && !finished && !clientBytes) {
            const s = await response.json();
            if (!finished && !clientBytes && s.phase === "downloading" && s.received !== lastServerBytes && s.total > 0) {
              lastServerBytes = s.received;
              update("preparing", s.received, s.total);
            }
          }
        } catch { /* The worker reports its own load result. */ }
        if (!finished && !clientBytes) poll = setTimeout(serverProgress, 1000);
      }
      function settle(finish, value) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearTimeout(deadline);
        clearTimeout(poll);
        statusFetch.abort();
        signal?.removeEventListener("abort", cancel);
        finish(value);
      }
      const cancel = () => settle(reject, signal.reason);
      watch();
      progress("loading");
      poll = setTimeout(serverProgress, 1000);
      signal?.addEventListener("abort", cancel, { once: true });
      worker.onerror = () => settle(reject, new Error("Speech preview worker unavailable"));
      worker.onmessage = ({ data }) => {
        if (!data) return;
        if (data.event === "download-progress" && data.total > 0) {
          clientBytes = true;
          update("downloading", data.received, data.total);
          return;
        }
        if (data.event !== "load" && data.event !== "error") return;
        if (data.event === "load" && data.result) settle(resolve);
        else settle(reject, new Error("Speech preview model unavailable"));
      };
      worker.postMessage({ action: "set", key: "logLevel", value: -2 });
      worker.postMessage({ action: "load", modelUrl: new URL(base + "vosk-model-small-en-us-0.15.zip", location.origin).href });
    });
  } catch (error) {
    worker.terminate();
    progress(signal?.aborted ? "hidden" : "unavailable");
    if (!signal?.aborted) globalThis.dispatchEvent(new Event("gloss-live-preview-error"));
    throw error;
  }
  reset();
  progress("hidden");
  worker.onmessage = ({ data }) => {
    // The bundled worker posts an empty acknowledgement on create/reset.
    if (closed || !data || data.recognizerId !== recognizer) return;
    if (data.event === "result" && data.result?.text) committed = [committed, data.result.text].filter(Boolean).join(" ");
    const text = [committed, data.result?.partial].filter(Boolean).join(" ");
    if (text) onText(text);
  };
  globalThis.dispatchEvent(new Event("gloss-live-preview-ready"));
  return {
    push(samples) {
      if (closed || !samples?.length) return;
      const data = samples.map(value => value * 32768);
      worker.postMessage({ action: "audioChunk", recognizerId: recognizer, data, sampleRate: 16_000 }, [data.buffer]);
    },
    reset,
    close() { closed = true; worker.terminate(); },
  };
}
