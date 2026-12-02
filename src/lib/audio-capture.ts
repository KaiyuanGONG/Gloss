import { AudioSegmenter, localDraftCapture } from "./audio-segmenter.mjs";

/** `overlap`: seconds at the start of a segment that repeat the previous one's end. */
export type SegmentInfo = { overlap: number; version?: number; draft?: boolean; localDrafts?: boolean; final?: boolean };

export async function captureAudio(
  stream: MediaStream,
  onChunk: (wav: ArrayBuffer, info: SegmentInfo) => void,
  strategy = "baseline",
  onNativeText?: (text: string) => void,
) {
  const context = new AudioContext({ sampleRate: 16000 });
  let prepTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all([
        context.audioWorklet.addModule("/pcm-worklet.js"),
        context.resume(),
      ]),
      new Promise<never>((_, reject) => {
        prepTimer = setTimeout(() => reject(new Error("音频上下文启动超时。")), 5000);
      }),
    ]);
    clearTimeout(prepTimer);
    const source = context.createMediaStreamSource(
      new MediaStream(stream.getAudioTracks()),
    );
    const worklet = new AudioWorkletNode(context, "pcm-capture");
    const silent = context.createGain();
    silent.gain.value = 0;
    let live: { push: (frame: Float32Array) => void; reset: () => void; close: () => void } | undefined;
    const loading = localDraftCapture(strategy) ? new AbortController() : undefined;
    let localDrafts = strategy === "native";
    const segmenter = new AudioSegmenter(context.sampleRate, (wav, info) => {
      if (!info.draft && localDrafts) live?.reset();
      onChunk(wav, info.draft ? { ...info, localDrafts } : info);
    }, strategy === "nativeAdaptive" ? "adaptive" : strategy);
    source.connect(worklet);
    worklet.connect(silent);
    silent.connect(context.destination);
    let stopped = false,
      closed = false;
    let flushed!: () => void;
    const finished = new Promise<void>((resolve) => { flushed = resolve; });
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(closeTimer);
      segmenter.flush();
      loading?.abort();
      live?.close(); live = undefined;
      worklet.disconnect();
      silent.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void context.close().catch(() => {});
      flushed();
    };
    worklet.port.onmessage = (event) => {
      if (closed) return;
      if (event.data === "flushed") finish();
      else {
        const frame = event.data as Float32Array;
        if (!stopped && live) {
          if (!localDrafts) localDrafts = segmenter.startLocalDrafts((carry: Float32Array) => live!.push(carry));
          if (localDrafts) live.push(frame);
        }
        segmenter.push(frame);
      }
    };
    if (loading && onNativeText) {
      void import("../../server/invite-web/live-preview.mjs")
        .then(({ openLivePreview }) => openLivePreview({ signal: loading.signal, onText: (text: string) => {
          if (!stopped && localDrafts && text) onNativeText(text);
        } }))
        .then(engine => { if (!stopped) live = engine; else engine.close(); })
        .catch(() => { /* Keep the cloud draft and final pipeline active. */ });
    }
    return () => {
      if (stopped) return finished;
      stopped = true;
      try {
        source.disconnect();
        worklet.port.postMessage("flush");
        closeTimer = setTimeout(finish, 500);
      } catch {
        finish();
      }
      return finished;
    };
  } catch (error) {
    clearTimeout(prepTimer);
    stream.getTracks().forEach((t) => t.stop());
    await context.close().catch(() => {});
    throw error;
  }
}

export function audioBase64(wav: ArrayBuffer) {
  const bytes = new Uint8Array(wav);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
