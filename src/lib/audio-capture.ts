import { AudioSegmenter, localDraftCapture } from "./audio-segmenter.mjs";
import { monitorCapture } from "./capture-health.ts";
import { inputAudioContext } from "./platform.ts";
import { speechBus } from "./speech/bus.mjs";
import type {
  ChannelId,
  GateEvent,
  GatePolicy,
  MonoMs,
  PcmFrame,
  SpeechPipeline,
} from "./speech/contracts.ts";
import { createVadGate } from "./speech/silero-vad.mjs";

/** `overlap`: seconds at the start of a segment that repeat the previous one's end. */
export type SegmentInfo = { overlap: number; version?: number; draft?: boolean; localDrafts?: boolean; final?: boolean };

export type DualTrackDebugRecording = {
  raw: ArrayBuffer | null;
  processed: ArrayBuffer;
  sampleRate: 16000;
  startedAt: MonoMs;
  durationMs: number;
};

export type DualTrackDebugOptions = {
  enabled?: boolean;
  rawStream?: MediaStream;
  maxDurationSec?: number;
  echoCancellationRaw?: boolean;
  onComplete?: (recording: DualTrackDebugRecording) => void;
};

export type CaptureAudioOptions = {
  speechPipeline?: SpeechPipeline;
  channel?: ChannelId;
  policy?: Partial<GatePolicy>;
  privacy?: boolean;
  signal?: AbortSignal;
  modelUrl?: string;
  onFrame?: (frame: PcmFrame) => void;
  onInputLost?: () => void;
  onInputRestored?: () => void;
  onInputLag?: (cause: "stalled" | "slow" | null) => void;
  /** Optional, synchronous level monitor. It must not retain audio samples. */
  onSamples?: (samples: Int16Array | Float32Array) => void;
  onGateEvent?: (event: GateEvent) => void;
  dualTrackDebug?: boolean | DualTrackDebugOptions;
};

type ClockContextLike = {
  currentTime: number;
  getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number };
};

/**
 * Map AudioContext seconds onto the shared monotonic `performance.now()` capture clock (`MonoMs`).
 */
export function createAudioClock(
  context: ClockContextLike,
  nowFn: () => number = () => performance.now(),
) {
  let offsetMs = 0;
  let anchored = false;
  let lastContextTime = -Infinity;
  let lastMonoMs = -Infinity;

  function applySample(ctxTime: number, perfTime: number) {
    const measured = perfTime - ctxTime * 1000;
    if (!anchored) {
      offsetMs = measured;
      anchored = true;
    } else {
      const drift = measured - offsetMs;
      if (Math.abs(drift) > 250) offsetMs = measured;
      else offsetMs += drift * 0.05;
    }
    lastContextTime = ctxTime;
  }

  function calibrate() {
    const ts = context.getOutputTimestamp?.();
    if (
      ts &&
      typeof ts.contextTime === "number" &&
      typeof ts.performanceTime === "number" &&
      Number.isFinite(ts.contextTime) &&
      Number.isFinite(ts.performanceTime) &&
      ts.contextTime > 0 &&
      ts.performanceTime > 0
    ) {
      if (!anchored || ts.contextTime > lastContextTime) {
        applySample(ts.contextTime, ts.performanceTime);
      }
      return;
    }
    const ctxTime = Number.isFinite(context.currentTime) ? context.currentTime : 0;
    if (!anchored || ctxTime > lastContextTime) {
      applySample(ctxTime, nowFn());
    }
  }

  calibrate();

  function toMonoMs(audioTimeSec?: number): MonoMs {
    calibrate();
    const ctxSec = typeof audioTimeSec === "number" && Number.isFinite(audioTimeSec)
      ? audioTimeSec
      : (Number.isFinite(context.currentTime) ? context.currentTime : 0);
    const mapped = offsetMs + ctxSec * 1000;
    lastMonoMs = Math.max(lastMonoMs, mapped);
    return lastMonoMs;
  }

  return {
    toMonoMs,
    now(): MonoMs {
      return toMonoMs(context.currentTime);
    },
  };
}

export function isDualTrackDebugEnabled(option?: boolean | DualTrackDebugOptions): boolean {
  if (typeof option === "boolean") return option;
  if (option && typeof option.enabled === "boolean") return option.enabled;
  return Boolean((globalThis as { __GLOSS_DUAL_TRACK_DEBUG__?: boolean }).__GLOSS_DUAL_TRACK_DEBUG__);
}

export function dualTrackConstraints(deviceId?: string, rawEchoCancellation = false) {
  const device = deviceId ? { deviceId: { exact: deviceId } } : {};
  return {
    raw: {
      audio: {
        echoCancellation: rawEchoCancellation,
        noiseSuppression: false,
        autoGainControl: false,
        ...device,
      },
    } satisfies MediaStreamConstraints,
    processed: {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...device,
      },
    } satisfies MediaStreamConstraints,
  };
}

export function encodeInt16Wav(chunks: Int16Array[], sampleRate = 16000): ArrayBuffer {
  let totalSamples = 0;
  for (const chunk of chunks) totalSamples += chunk.length;
  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + totalSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, totalSamples * 2, true);
  let sampleIndex = 0;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(44 + sampleIndex * 2, chunk[i], true);
      sampleIndex++;
    }
  }
  return buffer;
}

export function createDualTrackRecorder(options: {
  sampleRate?: 16000;
  maxDurationSec?: number;
  startedAt?: MonoMs;
} = {}) {
  const sampleRate = options.sampleRate ?? 16000;
  const maxSamples = Math.max(sampleRate, Math.floor((options.maxDurationSec ?? 600) * sampleRate));
  const startedAt = options.startedAt ?? 0;
  const tracks = {
    raw: [] as Int16Array[],
    processed: [] as Int16Array[],
  };
  const counts = { raw: 0, processed: 0 };

  function push(track: "raw" | "processed", samples: Int16Array) {
    if (!samples.length) return;
    const remaining = maxSamples - counts[track];
    if (remaining <= 0) return;
    const slice = samples.length <= remaining ? new Int16Array(samples) : samples.slice(0, remaining);
    tracks[track].push(slice);
    counts[track] += slice.length;
  }

  function snapshot(): DualTrackDebugRecording {
    return {
      raw: counts.raw > 0 ? encodeInt16Wav(tracks.raw, sampleRate) : null,
      processed: encodeInt16Wav(tracks.processed, sampleRate),
      sampleRate,
      startedAt,
      durationMs: Math.round((counts.processed / sampleRate) * 1000),
    };
  }

  function clear() {
    tracks.raw.length = 0;
    tracks.processed.length = 0;
    counts.raw = 0;
    counts.processed = 0;
  }

  return { push, snapshot, clear };
}

let latestDualTrackDebug: DualTrackDebugRecording | null = null;

export function getLastDualTrackDebugRecording(): DualTrackDebugRecording | null {
  return latestDualTrackDebug;
}

export function clearDualTrackDebugRecording(): void {
  latestDualTrackDebug = null;
}

async function resolveOrtWasmPaths(): Promise<{ mjs: string; wasm: string } | undefined> {
  if (typeof window === "undefined") return undefined;
  try {
    const [{ default: mjs }, { default: wasm }] = await Promise.all([
      import("onnxruntime-web/ort-wasm-simd-threaded.mjs?url"),
      import("onnxruntime-web/ort-wasm-simd-threaded.wasm?url"),
    ]);
    const base = globalThis.location?.href;
    return {
      mjs: base ? new URL(mjs, base).href : mjs,
      wasm: base ? new URL(wasm, base).href : wasm,
    };
  } catch {
    return undefined;
  }
}

// The capture graph has a muted output. With a 10 ms output buffer Chromium
// on Windows can fall behind the microphone after ~30 s of silent output.
// Request one 20 ms PCM frame per buffer. The browser still chooses its
// supported size, and the worklet handles arbitrary render quantum lengths.
function captureContext() {
  return inputAudioContext({ sampleRate: 16000, latencyHint: 0.020 });
}

export async function captureAudioV2(stream: MediaStream, options: CaptureAudioOptions = {}) {
  const channel: ChannelId = options.channel ?? "system";
  const context = captureContext();
  let prepTimer: ReturnType<typeof setTimeout> | undefined;
  let ownedRawStream: MediaStream | undefined;
  let worker: Worker | undefined;
  let fallbackGate: ReturnType<typeof createVadGate> | undefined;

  try {
    await Promise.race([
      Promise.all([
        context.audioWorklet.addModule("/vad/pcm-frame-worklet.js"),
        context.resume(),
      ]),
      new Promise<never>((_, reject) => {
        prepTimer = setTimeout(() => reject(new Error("音频上下文启动超时。")), 5000);
      }),
    ]);
    clearTimeout(prepTimer);
    options.signal?.throwIfAborted();

    const source = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    const worklet = new AudioWorkletNode(context, "gloss-pcm-frame-v2");
    const silent = context.createGain();
    silent.gain.value = 0;
    source.connect(worklet);
    worklet.connect(silent);
    silent.connect(context.destination);

    const clock = createAudioClock(context);
    const debugOpts = typeof options.dualTrackDebug === "object" && options.dualTrackDebug
      ? options.dualTrackDebug
      : undefined;
    const recorder = isDualTrackDebugEnabled(options.dualTrackDebug)
      ? createDualTrackRecorder({
          sampleRate: 16000,
          maxDurationSec: debugOpts?.maxDurationSec,
          startedAt: clock.now(),
        })
      : null;

    let rawSource: MediaStreamAudioSourceNode | undefined;
    let rawWorklet: AudioWorkletNode | undefined;
    if (recorder) {
      let rawStream = debugOpts?.rawStream;
      if (!rawStream && channel === "mic" && typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
        try {
          const deviceId = stream.getAudioTracks()[0]?.getSettings?.().deviceId;
          rawStream = await navigator.mediaDevices.getUserMedia(
            dualTrackConstraints(deviceId, Boolean(debugOpts?.echoCancellationRaw)).raw,
          );
          ownedRawStream = rawStream;
        } catch {
          /* Raw debug stream is best-effort; processed capture keeps running. */
        }
      }
      if (rawStream && rawStream.getAudioTracks().length) {
        rawSource = context.createMediaStreamSource(new MediaStream(rawStream.getAudioTracks()));
        rawWorklet = new AudioWorkletNode(context, "gloss-pcm-frame-v2");
        rawSource.connect(rawWorklet);
        rawWorklet.connect(silent);
      }
    }

    let gateOpen = false;
    let lastBoundary = 0;
    const forwardGateEvent = (event: GateEvent) => {
      if (event.type !== "gate-health") {
        if (event.at < lastBoundary) event = { ...event, at: lastBoundary };
        lastBoundary = event.at;
        gateOpen = event.type === "speech-start";
      }
      speechBus.emit("gate", event);
      options.onGateEvent?.(event);
    };

    const startFallbackGate = () => {
      if (fallbackGate) return fallbackGate;
      fallbackGate = createVadGate({
        channel,
        policy: options.policy,
        privacy: true,
        cache: { get: async () => null, set: async () => {}, delete: async () => {} },
        bus: null,
        onEvent: forwardGateEvent,
      });
      void fallbackGate.init();
      return fallbackGate;
    };

    let closed = false;
    let workerClosed = false;
    let flushCounter = 0;
    const pendingFlushes = new Map<number, () => void>();
    let frameSeq = 0;
    const pendingFrames: PcmFrame[] = [];
    function retireWorker() {
      if (workerClosed) return;
      workerClosed = true;
      worker?.terminate();
      worker = undefined;
      for (const resolve of pendingFlushes.values()) resolve();
      pendingFlushes.clear();
      if (closed) return;
      // Close the processed prefix once. Re-analyze only the bounded tail
      // that the worker did not acknowledge, without re-sending PCM to STT.
      if (gateOpen) forwardGateEvent({
        type: "speech-end", channel, reason: "flush", at: pendingFrames[0]?.at ?? clock.now(),
      });
      const local = startFallbackGate();
      for (const frame of pendingFrames.splice(0)) {
        if (frame.at >= lastBoundary) void local.pushFrame(frame);
      }
    }

    const wasmPaths = await resolveOrtWasmPaths();
    // Privacy may have changed during worklet or WASM initialization.
    options.signal?.throwIfAborted();
    try {
      worker = new Worker(new URL("./speech/gate-worker.mjs", import.meta.url), { type: "module" });
      worker.onmessage = (event) => {
        const msg = event.data;
        if (workerClosed || !msg || typeof msg !== "object") return;
        if (msg.type === "gate" && msg.event) {
          forwardGateEvent(msg.event as GateEvent);
        } else if (msg.type === "processed") {
          const processed = msg.seq - (frameSeq - pendingFrames.length);
          if (processed > 0 && processed <= pendingFrames.length) pendingFrames.splice(0, processed);
        } else if (msg.type === "flushed" && typeof msg.id === "number") {
          const resolve = pendingFlushes.get(msg.id);
          if (resolve) {
            pendingFlushes.delete(msg.id);
            resolve();
          }
        }
      };
      worker.onerror = retireWorker;
      worker.postMessage({
        type: "init",
        channel,
        policy: options.policy,
        privacy: Boolean(options.privacy),
        modelUrl: options.modelUrl,
        wasmPaths,
      });
    } catch {
      workerClosed = true;
      worker?.terminate();
      worker = undefined;
      startFallbackGate();
    }

    let stopped = false;
    let mainFlushed = false;
    let rawFlushed = !rawWorklet;
    let flushed!: () => void;
    const finished = new Promise<void>((resolve) => { flushed = resolve; });
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    const health = monitorCapture(context, stream, options.onInputLost, undefined, options.onInputRestored, options.onInputLag);
    const finish = async () => {
      if (closed) return;
      closed = true;
      clearTimeout(closeTimer);
      pendingFrames.length = 0;

      const stopAt = clock.now();
      if (worker && !workerClosed) {
        const id = ++flushCounter;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            pendingFlushes.delete(id);
            resolve();
          }, 500);
          pendingFlushes.set(id, () => {
            clearTimeout(timer);
            resolve();
          });
          try {
            worker!.postMessage({ type: "flush", id, at: stopAt });
          } catch {
            clearTimeout(timer);
            pendingFlushes.delete(id);
            resolve();
          }
        });
        workerClosed = true;
        worker?.terminate();
        worker = undefined;
      } else if (fallbackGate) {
        await fallbackGate.flush(stopAt).catch(() => {});
        await fallbackGate.dispose().catch(() => {});
      }

      options.signal?.removeEventListener("abort", abort);
      if (recorder) {
        const recording = recorder.snapshot();
        latestDualTrackDebug = recording;
        debugOpts?.onComplete?.(recording);
        recorder.clear();
      }

      worklet.disconnect();
      rawWorklet?.disconnect();
      silent.disconnect();
      ownedRawStream?.getTracks().forEach((t) => t.stop());
      stream.getTracks().forEach((t) => t.stop());
      void context.close().catch(() => {});
      flushed();
    };

    const maybeFinish = () => {
      if (mainFlushed && rawFlushed) void finish();
    };

    worklet.port.onmessage = (event) => {
      if (closed) return;
      const msg = event.data;
      if (msg === "flushed" || msg?.type === "flushed") {
        mainFlushed = true;
        maybeFinish();
        return;
      }
      if (msg?.type !== "frame" || !(msg.samples instanceof Int16Array)) return;
      if (msg.samples.length) health.frame(msg.samples.length, 16000);
      const at = clock.toMonoMs(msg.audioTimeSec);
      const frame: PcmFrame = {
        channel,
        at,
        sampleRate: 16000,
        samples: msg.samples,
      };
      recorder?.push("processed", msg.samples);
      options.onSamples?.(msg.samples);
      options.onFrame?.(frame);
      if (worker && !workerClosed) {
        pendingFrames.push(frame);
        // 125 worklet frames = 2.5 seconds of PCM (five missed replies).
        if (pendingFrames.length >= 125) return retireWorker();
        const copy = new Int16Array(msg.samples);
        try {
          worker.postMessage(
            { type: "frame", seq: ++frameSeq, channel, at, sampleRate: 16000, samples: copy },
            [copy.buffer],
          );
        } catch {
          retireWorker();
        }
      } else if (fallbackGate) {
        void fallbackGate.pushFrame(frame);
      }
    };

    if (rawWorklet) {
      rawWorklet.port.onmessage = (event) => {
        if (closed) return;
        const msg = event.data;
        if (msg === "flushed" || msg?.type === "flushed") {
          rawFlushed = true;
          maybeFinish();
          return;
        }
        if (msg?.type === "frame" && msg.samples instanceof Int16Array) {
          recorder?.push("raw", msg.samples);
        }
      };
    }

    const stop = () => {
      if (stopped) return finished;
      stopped = true;
      health.dispose();
      try {
        source.disconnect();
        rawSource?.disconnect();
        worklet.port.postMessage("flush");
        rawWorklet?.port.postMessage("flush");
        closeTimer = setTimeout(() => { void finish(); }, 500);
      } catch {
        void finish();
      }
      return finished;
    };
    // A privacy change also interrupts an ordinary stop waiting for a flush.
    const abort = () => {
      workerClosed = true;
      worker?.terminate();
      worker = undefined;
      for (const resolve of pendingFlushes.values()) resolve();
      pendingFlushes.clear();
      void stop();
      void finish();
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    return stop;
  } catch (error) {
    clearTimeout(prepTimer);
    worker?.terminate();
    await fallbackGate?.dispose().catch(() => {});
    ownedRawStream?.getTracks().forEach((t) => t.stop());
    stream.getTracks().forEach((t) => t.stop());
    await context.close().catch(() => {});
    throw error;
  }
}

export async function captureAudio(
  stream: MediaStream,
  onChunk: (wav: ArrayBuffer, info: SegmentInfo) => void,
  strategy = "baseline",
  onNativeText?: (text: string) => void,
  options?: CaptureAudioOptions,
) {
  if (options?.speechPipeline === "v2") {
    return captureAudioV2(stream, options);
  }
  const context = captureContext();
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
    const health = monitorCapture(context, stream, options?.onInputLost, undefined, options?.onInputRestored, options?.onInputLag);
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
        if (frame.length) health.frame(frame.length, context.sampleRate);
        options?.onSamples?.(frame);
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
      health.dispose();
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
