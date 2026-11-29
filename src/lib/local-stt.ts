import { create } from "zustand";
import { tr } from "./i18n";
import { to16k, wavSamples } from "./voiceprint.mjs";

// Speech recognition on this computer (privacy mode): Whisper in a worker.

export const LOCAL_STT_MODELS = [
  {
    id: "onnx-community/whisper-tiny",
    label: "Tiny · 约 40 MB · 最快，准确度一般",
    labelEn: "Tiny · ~40 MB · Fastest, lower accuracy",
  },
  {
    id: "onnx-community/whisper-base",
    label: "Base · 约 80 MB · 推荐",
    labelEn: "Base · ~80 MB · Recommended",
  },
  {
    id: "onnx-community/whisper-small",
    label: "Small · 约 250 MB · 最准，需要较好的电脑",
    labelEn: "Small · ~250 MB · Most accurate, heavier CPU/GPU",
  },
];

// Whisper's names for the meeting languages.
const WHISPER_LANG: Record<string, string> = {
  en: "english",
  fr: "french",
  zh: "chinese",
  de: "german",
  es: "spanish",
  it: "italian",
  pt: "portuguese",
  nl: "dutch",
  ru: "russian",
  ja: "japanese",
  ko: "korean",
};

type Status = "idle" | "loading" | "ready" | "error";
export const useLocalStt = create<{
  status: Status;
  model: string;
  /** 0-100 while downloading. */
  progress: number;
  device: string;
  error: string;
}>()(() => ({ status: "idle", model: "", progress: 0, device: "", error: "" }));

type Pending = { resolve: (v: { text: string; totalMs: number }) => void; reject: (e: Error) => void };
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();
const files = new Map<string, number>();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./whisper-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event) => {
    const m = event.data as {
      id: number;
      type: string;
      text?: string;
      totalMs?: number;
      error?: string;
      device?: string;
      status?: string;
      file?: string;
      progress?: number;
    };
    if (m.type === "progress") {
      // Overall download progress across the model's files.
      if (m.file && typeof m.progress === "number") files.set(m.file, m.progress);
      const values = [...files.values()];
      const progress = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
      useLocalStt.setState((s) => (s.status === "ready" ? {} : { status: "loading", progress: Math.round(progress) }));
      return;
    }
    if (m.device) useLocalStt.setState({ device: m.device });
    const job = pending.get(m.id);
    if (!job) return;
    pending.delete(m.id);
    if (m.type === "error") {
      useLocalStt.setState((s) => (s.status === "ready" ? {} : { status: "error", error: m.error ?? tr("加载失败", "Load failed") }));
      job.reject(new Error(tr(`本机语音识别失败：${m.error}`, `Local STT failed: ${m.error}`)));
    } else {
      useLocalStt.setState({ status: "ready", progress: 100, error: "" });
      job.resolve({ text: m.text ?? "", totalMs: m.totalMs ?? 0 });
    }
  };
  worker.onerror = (event) => {
    const error = new Error(tr(`本机语音识别无法启动：${event.message}`, `Local STT failed to start: ${event.message}`));
    for (const job of pending.values()) job.reject(error);
    pending.clear();
    useLocalStt.setState({ status: "error", error: error.message });
    worker = null;
  };
  return worker;
}

function send(message: Record<string, unknown>, transfer: Transferable[] = []) {
  const id = ++seq;
  return new Promise<{ text: string; totalMs: number }>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...message, id }, transfer);
  });
}

/** Downloads (first time) and loads the model, reporting progress in useLocalStt. */
export function loadLocalStt(model: string, mirror?: string) {
  const state = useLocalStt.getState();
  if (state.model !== model) files.clear();
  // Loading again after a failure shows that it is loading, not the old error.
  if (state.model !== model || state.status !== "ready")
    useLocalStt.setState({ model, status: "loading", progress: state.model === model ? state.progress : 0, error: "" });
  return send({ type: "load", model, mirror });
}

/** Text of one speech segment (a 16-bit WAV). */
export async function transcribeLocally(wav: ArrayBuffer, model: string, lang?: string, mirror?: string) {
  const parsed = wavSamples(wav);
  if (!parsed) return { text: "", totalMs: 0 };
  const audio = to16k(parsed.samples, parsed.rate);
  if (useLocalStt.getState().model !== model) void loadLocalStt(model, mirror);
  return send(
    { type: "transcribe", model, mirror, audio, language: lang ? WHISPER_LANG[lang] : undefined },
    [audio.buffer],
  );
}
