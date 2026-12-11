import { create } from "zustand";
import { LANGUAGES } from "./languages.mjs";
import { pickVoices } from "./voices.mjs";
import { useGlossStore } from "./store";
import { isWebOnly } from "./platform";

type VoiceStatus = {
  available: boolean;
  ready: boolean;
  downloading: boolean;
  bytes: number;
  total: number;
  error: string;
};

const initial: VoiceStatus = { available: false, ready: false, downloading: false, bytes: 0, total: 0, error: "" };
export const useLocalVoice = create<VoiceStatus>()(() => initial);
export const naturalVoiceCapable = !isWebOnly && typeof window !== "undefined" && typeof window.AudioContext === "function";
let reading: Promise<void> | undefined;
let preparing: Promise<void> | undefined;
let poll: ReturnType<typeof setTimeout> | undefined;
let context: AudioContext | undefined;

function watchDownload() {
  if (poll || !useLocalVoice.getState().downloading) return;
  poll = setTimeout(() => {
    poll = undefined;
    void refreshLocalVoice();
  }, 1000);
}

export function refreshLocalVoice(): Promise<void> {
  if (isWebOnly) {
    useLocalVoice.setState(initial);
    return Promise.resolve();
  }
  if (reading) return reading;
  reading = (async () => {
    try {
      const res = await fetch("/api/local-voice/status", { signal: AbortSignal.timeout(6000), cache: "no-store" });
      if (!res.ok) throw new Error();
      const data = await res.json();
      useLocalVoice.setState({
        available: data.available === true, ready: data.ready === true, downloading: data.downloading === true,
        bytes: Number(data.bytes) || 0, total: Number(data.total) || 0,
        error: typeof data.error === "string" ? data.error : "",
      });
    } catch {
      useLocalVoice.setState(initial);
    }
    watchDownload();
  })().finally(() => { reading = undefined; });
  return reading;
}

export function prepareLocalVoice(): Promise<void> {
  if (isWebOnly) return refreshLocalVoice();
  if (preparing) return preparing;
  preparing = (async () => {
    const state = useLocalVoice.getState();
    if (!state.ready && useGlossStore.getState().config?.privacy) return;
    useLocalVoice.setState({ downloading: !state.ready, error: "" });
    try {
      const res = await fetch("/api/local-voice/prepare", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error();
      if (reading) await reading;
      await refreshLocalVoice();
    } catch {
      useLocalVoice.setState({ downloading: false, error: "prepare" });
    }
  })().finally(() => { preparing = undefined; });
  return preparing;
}

// Resume inside the click that enables interpretation. Delayed audio may otherwise
// be suspended by the browser after the translation and speech requests finish.
export function unlockInterpreterAudio() {
  if (!naturalVoiceCapable) return;
  try {
    if (!context || context.state === "closed") context = new AudioContext();
    if (context.state === "suspended") void context.resume().catch(() => {});
  } catch { /* The system voice is still available when Web Audio is disabled. */ }
}

const localGender = (voice: string) => voice === "gloss-local:female" ? "female" : voice === "gloss-local:male" ? "male" : null;
const mandarin = (lang: string) => /^(?:zh|zh-CN|zh-Hans)$/i.test(lang);

export function systemVoicesFor(lang: string) {
  if (typeof window === "undefined" || !window.speechSynthesis) return [];
  return pickVoices(window.speechSynthesis.getVoices(), lang, { localOnly: !!useGlossStore.getState().config?.privacy });
}

export function interpretationBlocked(lang: string, voice: string) {
  const state = useLocalVoice.getState();
  if (mandarin(lang) && localGender(voice) && (!naturalVoiceCapable || !state.available))
    return !systemVoicesFor(lang).some(v => v.localService);
  if (naturalVoiceCapable && mandarin(lang) && state.available) {
    if (localGender(voice)) return false;
    if (state.ready && (!voice || !systemVoicesFor(lang).some(v => v.voiceURI === voice))) return false;
  }
  return typeof window === "undefined" || !window.speechSynthesis ||
    (!!useGlossStore.getState().config?.privacy && !systemVoicesFor(lang).length);
}

export function warmInterpreterVoice(lang: string, voice: string) {
  if (!naturalVoiceCapable || !mandarin(lang)) return;
  const state = useLocalVoice.getState();
  const systemSelected = voice && systemVoicesFor(lang).some(v => v.voiceURI === voice);
  if (state.available && (localGender(voice) || (!systemSelected && state.ready))) void prepareLocalVoice();
}

type Line = {
  text: string; lang: string; voice: string; rate: number;
  onStart: () => void; onEnd: () => void; onError: () => void;
};

/** Returns a stop function immediately, including while local synthesis is pending. */
export function playInterpreterLine(line: Line): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let playing: AudioBufferSourceNode | undefined;
  let speech: SpeechSynthesisUtterance | undefined;
  let done = false;
  const finish = (ok: boolean) => {
    if (done || signal.aborted) return;
    done = true;
    if (playing) playing.disconnect();
    if (ok) line.onEnd(); else line.onError();
  };
  const useSystem = (localOverride?: SpeechSynthesisVoice, onlyLocal = false) => {
    if (signal.aborted) return;
    if (!window.speechSynthesis) return finish(false);
    const voices = systemVoicesFor(line.lang).filter(v => !onlyLocal || v.localService);
    const first = localOverride ?? voices.find(v => v.voiceURI === line.voice) ?? voices[0];
    if (!first && (onlyLocal || useGlossStore.getState().config?.privacy)) return finish(false);
    // Some online voices are listed but reject the first synthesis request.
    // Only fall back before sound starts, and only to a local voice in the same language.
    const fallback = first && !first.localService ? voices.find(v => v.localService) : undefined;
    function speak(voice: SpeechSynthesisVoice | undefined, canRetry: boolean) {
      if (signal.aborted) return;
      if (useGlossStore.getState().config?.privacy && !voice?.localService) return finish(false);
      speech = new SpeechSynthesisUtterance(line.text);
      speech.lang = voice?.lang || LANGUAGES[line.lang]?.speech || line.lang;
      speech.voice = voice ?? null;
      speech.rate = line.rate;
      let started = false;
      speech.onstart = () => { if (!signal.aborted) { started = true; line.onStart(); } };
      speech.onend = () => finish(true);
      speech.onerror = () => {
        if (!started && canRetry && fallback && !signal.aborted) speak(fallback, false);
        else finish(false);
      };
      window.speechSynthesis.speak(speech);
    }
    speak(first, !!fallback);
  };

  const run = async () => {
    const requested = mandarin(line.lang) && localGender(line.voice);
    if (requested && !useLocalVoice.getState().available) await refreshLocalVoice();
    if (signal.aborted) return;
    const state = useLocalVoice.getState();
    if (requested && (!naturalVoiceCapable || !state.available)) return useSystem(undefined, true);
    const explicit = requested;
    const namedSystemVoice = line.voice && systemVoicesFor(line.lang).some(v => v.voiceURI === line.voice);
    const preferLocal = explicit || (!namedSystemVoice && mandarin(line.lang) && state.ready);
    if (!preferLocal) return useSystem();
    // The Mandarin model has no English lexicon. A local bilingual system voice
    // can pronounce product names in context instead of dropping those words.
    if (/[a-z]/i.test(line.text)) {
      const voiceLang = /\p{Script=Han}/u.test(line.text) ? "zh" : "en";
      const genderName = explicit === "male"
        ? /kangkang|康康|\b(?:david|mark)\b/i
        : /huihui|yaoyao|慧慧|瑶瑶|\b(?:zira|hazel)\b/i;
      const bilingual = systemVoicesFor(voiceLang).find(v => v.localService && genderName.test(v.name));
      if (bilingual) return useSystem(bilingual);
    }
    try {
      if (!naturalVoiceCapable || !state.ready) throw new Error();
      unlockInterpreterAudio();
      if (!context) throw new Error();
      const response = await fetch("/api/local-voice/speak", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: line.text, lang: "zh", gender: explicit || "female", rate: line.rate }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("audio/wav")) throw new Error();
      const audio = await context.decodeAudioData(await response.arrayBuffer());
      if (signal.aborted) return;
      if (context.state !== "running") throw new Error();
      playing = context.createBufferSource();
      playing.buffer = audio;
      playing.connect(context.destination);
      playing.onended = () => finish(true);
      playing.start();
      line.onStart();
    } catch {
      if (signal.aborted) return;
      if (!explicit) return useSystem();
      useLocalVoice.setState({ error: "playback" });
      finish(false);
    }
  };
  // Keep callbacks asynchronous even if the device has no voices.
  void Promise.resolve().then(run).catch(() => finish(false));
  return () => {
    controller.abort();
    if (playing) { playing.onended = null; try { playing.stop(); } catch { /* already stopped */ } playing.disconnect(); }
    if (speech && !done) window.speechSynthesis?.cancel();
  };
}
