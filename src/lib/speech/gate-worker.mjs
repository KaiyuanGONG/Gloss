// Gloss v1.2.0 — dedicated Web Worker running Silero VAD v5 + speech-gate policy.

import { createVadGate } from "./silero-vad.mjs";

/**
 * Attach message handlers onto a Web Worker-like endpoint (`postMessage` + `onmessage`).
 * Exported so unit tests can exercise worker orchestration in-process.
 * @param {{ postMessage: (msg: any) => void, onmessage?: ((ev: { data: any }) => void) | null }} endpoint
 * @param {{ createGate?: typeof createVadGate }} [deps]
 */
export function attachGateWorker(endpoint, deps = {}) {
  const createGate = deps.createGate ?? createVadGate;
  /** @type {ReturnType<typeof createVadGate> | null} */
  let vadGate = null;

  endpoint.onmessage = async (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "init") {
      if (vadGate) {
        await vadGate.dispose();
        vadGate = null;
      }
      vadGate = createGate({
        channel: msg.channel ?? "system",
        policy: msg.policy,
        privacy: Boolean(msg.privacy),
        modelUrl: msg.modelUrl,
        wasmPaths: msg.wasmPaths,
        healthIntervalMs: msg.healthIntervalMs,
        bus: null,
        onEvent: (gateEvent) => {
          endpoint.postMessage({ type: "gate", event: gateEvent });
        },
      });
      const info = await vadGate.init();
      endpoint.postMessage({
        type: "ready",
        channel: msg.channel ?? "system",
        vad: info.vad,
        fallbackReason: info.fallbackReason,
      });
      return;
    }

    if (msg.type === "frame") {
      if (!vadGate) return;
      try {
        await vadGate.pushFrame({
          channel: msg.channel,
          at: msg.at,
          samples: msg.samples,
        });
        // A running WebAssembly call can block this worker's own timers.
        // Acknowledge actual processing, not just receipt of a message.
        if (msg.seq && msg.seq % 25 === 0) {
          endpoint.postMessage({ type: "processed", seq: msg.seq });
        }
      } catch {
        /* Keep worker alive if an unexpected frame error slips past fallback. */
      }
      return;
    }

    if (msg.type === "flush") {
      if (vadGate) {
        await vadGate.flush(msg.at);
      }
      endpoint.postMessage({ type: "flushed", id: msg.id });
      return;
    }

    if (msg.type === "reset") {
      await vadGate?.reset();
      return;
    }

    if (msg.type === "dispose") {
      await vadGate?.dispose();
      vadGate = null;
    }
  };
}

const isWorkerContext =
  typeof globalThis.self !== "undefined" &&
  typeof globalThis.window === "undefined" &&
  typeof globalThis.self.postMessage === "function";

if (isWorkerContext) {
  attachGateWorker(globalThis.self);
}
