// Optional local streaming drafts. The cloud recognizer owns the saved text.
export async function openLivePreview({ onText, signal }) {
  signal?.throwIfAborted();
  const base = location.pathname.startsWith("/v1") ? "/v1/web/asr-preview/" : "/asr-preview/";
  const worker = new Worker(base + "vosk-0.0.8-worker.js");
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
      function settle(finish, value) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        finish(value);
      }
      const cancel = () => settle(reject, signal.reason);
      const timer = setTimeout(() => settle(reject, new Error("Speech preview initialization timed out")), 45000);
      signal?.addEventListener("abort", cancel, { once: true });
      worker.onerror = () => settle(reject, new Error("Speech preview worker unavailable"));
      worker.onmessage = ({ data }) => {
        if (data.event !== "load" && data.event !== "error") return;
        if (data.event === "load" && data.result) settle(resolve);
        else settle(reject, new Error("Speech preview model unavailable"));
      };
      worker.postMessage({ action: "set", key: "logLevel", value: -2 });
      worker.postMessage({ action: "load", modelUrl: new URL(base + "en-us-0.15.tar.gz", location.origin).href });
    });
  } catch (error) {
    worker.terminate();
    if (!signal?.aborted) globalThis.dispatchEvent(new Event("gloss-live-preview-error"));
    throw error;
  }
  reset();
  worker.onmessage = ({ data }) => {
    if (closed || data.recognizerId !== recognizer) return;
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
