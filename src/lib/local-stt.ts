import { create } from "zustand";
import { tr } from "./i18n";
import { to16k, wavSamples } from "./voiceprint.mjs";
import { createWhisperClient } from "./whisper-client";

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

const files = new Map<string, number>();
const localStt = createWhisperClient(
  () => new Worker(new URL("./whisper-worker.ts", import.meta.url), { type: "module" }),
  {
    loading(model) {
      files.clear();
      useLocalStt.setState({ model, status: "loading", progress: 0, device: "", error: "" });
    },
    progress({ file, progress }) {
      if (!file || typeof progress !== "number") return;
      files.set(file, progress);
      const values = [...files.values()];
      useLocalStt.setState({ progress: Math.round(values.reduce((a, b) => a + b, 0) / values.length) });
    },
    ready(device) {
      useLocalStt.setState({ status: "ready", device, progress: 100, error: "" });
    },
    error(message) {
      useLocalStt.setState({ status: "error", device: "", error: tr(`本机语音识别失败：${message}`, `Local STT failed: ${message}`) });
    },
  },
);

export function setLocalSttPrivacy(enabled: boolean) {
  localStt.setPrivacy(enabled);
  if (enabled) useLocalStt.setState({ status: "idle", model: "", progress: 0, device: "", error: "" });
}

/** Load a cached model, downloading on first use only outside privacy mode. */
export function loadLocalStt(model: string, mirror?: string, offline = false) {
  return localStt.load(model, mirror, offline);
}

/** Text of one speech segment (a 16-bit WAV). */
export async function transcribeLocally(wav: ArrayBuffer, model: string, lang?: string, mirror?: string, offline = false) {
  const parsed = wavSamples(wav);
  if (!parsed) return { text: "", totalMs: 0 };
  const audio = to16k(parsed.samples, parsed.rate);
  return localStt.transcribe(model, mirror, audio, lang ? WHISPER_LANG[lang] : undefined, offline);
}
