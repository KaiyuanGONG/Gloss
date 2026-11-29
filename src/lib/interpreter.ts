import { create } from "zustand";
import { detectLang } from "./detect-lang.mjs";
import { isEcho } from "./echo.mjs";
import { LANGUAGES } from "./languages.mjs";
import { useGlossStore } from "./store";
import { pickVoices } from "./voices.mjs";

// "Simultaneous interpretation" in the headphones: each finished translation
// of what the other side said is read aloud by a system voice. Voices differ
// per computer, so the choices live in this browser's storage.

type Prefs = {
  on: boolean;
  /** voiceURI; "" picks the first voice for the language. */
  voice: string;
  rate: number;
  /** Read only the other side, not the user's own sentences. */
  onlyThem: boolean;
};
const KEY = "gloss-interpreter";
const defaults: Prefs = { on: false, voice: "", rate: 1.1, onlyThem: true };
function load(): Partial<Prefs> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}
export const useInterpreter = create<Prefs & { speaking: boolean; set: (p: Partial<Prefs>) => void }>()(
  (set, get) => ({
    ...defaults,
    ...load(),
    speaking: false,
    set: (patch) => {
      set(patch);
      const { on, voice, rate, onlyThem } = get();
      try {
        localStorage.setItem(KEY, JSON.stringify({ on, voice, rate, onlyThem }));
      } catch {
        /* storage blocked: keep it for this session */
      }
    },
  }),
);

export const speechSupported = typeof window !== "undefined" && "speechSynthesis" in window;

/**
 * System voices for a language, best first. In privacy mode only voices that
 * run on this computer: an online voice would send the text out.
 */
export function voicesFor(lang: string) {
  if (!speechSupported) return [];
  return pickVoices(speechSynthesis.getVoices(), lang, { localOnly: !!useGlossStore.getState().config?.privacy });
}
/** Privacy mode and no voice on this computer for the language: nothing can be read aloud. */
export const readAloudBlocked = (lang: string) =>
  speechSupported && !!useGlossStore.getState().config?.privacy && voicesFor(lang).length === 0;

class Interpreter {
  private queue: { id: string; text: string; lang: string }[] = [];
  private busy = false;
  private seen = new Set<string>();
  private since = Date.now();
  /** What was read lately, to recognize it coming back through computer audio. */
  private spoken: { text: string; until: number }[] = [];

  /** Reads new translations while the switch is on. Returns the unsubscribe. */
  watch() {
    const stopStore = useGlossStore.subscribe((s, prev) => {
      if (s.utterances === prev.utterances || !useInterpreter.getState().on) return;
      const { onlyThem } = useInterpreter.getState();
      for (const u of s.utterances.slice(-8)) {
        if (this.seen.has(u.id) || u.at < this.since) continue;
        if (u.status !== "final" || !u.zh) continue;
        if (onlyThem && u.speaker === "me") continue;
        this.seen.add(u.id);
        this.say(u.zh, u.tl ?? s.config?.targetLang ?? "zh", u.id);
      }
    });
    const stopPrefs = useInterpreter.subscribe((s, prev) => {
      if (s.on && !prev.on) this.since = Date.now();
      if (!s.on && prev.on) this.stop();
    });
    return () => {
      stopStore();
      stopPrefs();
      this.stop();
    };
  }

  /** Reads one text now (or after the current one); the oldest waiting text gives way. */
  say(text: string, lang: string, id = String(Date.now())) {
    if (!speechSupported || !text.trim()) return;
    this.queue.push({ id, text, lang });
    // Falling behind the meeting is worse than skipping a sentence.
    while (this.queue.length > 2) this.queue.shift();
    this.pump();
  }

  stop() {
    this.queue = [];
    if (speechSupported) speechSynthesis.cancel();
    this.busy = false;
    useInterpreter.setState({ speaking: false });
  }

  private pump() {
    if (this.busy) return;
    const next = this.queue.shift();
    if (!next) {
      useInterpreter.setState({ speaking: false });
      return;
    }
    const { voice, rate } = useInterpreter.getState();
    const chosen = voicesFor(next.lang);
    // Without a voice of its own the browser would pick one, maybe an online one.
    if (!chosen.length && useGlossStore.getState().config?.privacy) {
      this.pump();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(next.text);
    utterance.lang = LANGUAGES[next.lang]?.speech ?? next.lang;
    utterance.voice = chosen.find((v) => v.voiceURI === voice) ?? chosen[0] ?? null;
    // A little faster while more is waiting.
    utterance.rate = Math.min(2, rate * (this.queue.length ? 1.15 : 1));
    // Counts as ours while it plays and a few seconds after (recognition lags).
    const mark = { text: next.text, until: Infinity };
    this.spoken = [...this.spoken.slice(-11), mark];
    const done = () => {
      mark.until = Date.now() + 4000;
      this.busy = false;
      this.pump();
    };
    utterance.onend = done;
    utterance.onerror = done;
    this.busy = true;
    useInterpreter.setState({ speaking: true });
    speechSynthesis.speak(utterance);
  }

  /**
   * Whether a sentence recognized from computer audio is our own reading
   * coming back (computer audio includes what Gloss itself plays).
   */
  isOwnVoice(text: string, meetingLang: string) {
    const now = Date.now();
    const recent = this.spoken.filter((s) => s.until > now);
    if (!recent.length && !useInterpreter.getState().speaking) return false;
    const target = useGlossStore.getState().config?.targetLang ?? "zh";
    if (target !== meetingLang && detectLang(text) === target) return true;
    return recent.some((s) => isEcho(text, s.text));
  }
}

export const interpreter = new Interpreter();
