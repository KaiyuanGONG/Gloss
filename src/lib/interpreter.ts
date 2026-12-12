import { create } from "zustand";
import { toast } from "sonner";
import { tr } from "./i18n";
import { detectLang } from "./detect-lang.mjs";
import { isEcho } from "./echo.mjs";
import { playInterpreterLine } from "./interpreter-playback";
import { nextSpeechChunk, TranslationSpeechCursor } from "./interpreter-segments.mjs";
import { LANGUAGES } from "./languages.mjs";
import { useGlossStore } from "./store";

// Headphone interpretation shares the formal translation stream. Device
// and voice choices live in this browser's storage.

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

type ActivePlayback = { cancel?: () => void; mark?: { text: string; until: number } };

class Interpreter {
  private queue: { id: string; text: string; lang: string }[] = [];
  private active?: ActivePlayback;
  private cursors = new Map<string, TranslationSpeechCursor>();
  private since = Date.now();
  /** What was read lately, to recognize it coming back through computer audio. */
  private spoken: { text: string; until: number }[] = [];

  /** Reads new translations while the switch is on. Returns the unsubscribe. */
  watch() {
    const stopStore = useGlossStore.subscribe((s, prev) => {
      if (s.meetingId !== prev.meetingId || (prev.config && (
        s.config?.privacy !== prev.config.privacy || s.config?.targetLang !== prev.config.targetLang ||
        s.config?.translateMode !== prev.config.translateMode))) {
        this.stop();
        this.cursors.clear();
        this.since = Date.now();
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
      this.cursors.clear();
    };
  }

  /**
   * A row's translation now continues in the next row's, which retranslates
   * both. Nothing more of the first is spoken, and the second starts after
   * what was already said (or queued) of the first.
   */
  continueIn(fromId: string, toId: string) {
    const state = useGlossStore.getState();
    const row = state.utterances.find(u => u.id === toId);
    const lang = row?.tl ?? state.config?.targetLang ?? "zh";
    const said = this.cursors.get(`${fromId}/${lang}`);
    const next = new TranslationSpeechCursor();
    if (said) {
      next.prefix = said.prefix;
      next.count = said.count;
      said.finished = true;
    } else {
      const done = new TranslationSpeechCursor();
      done.finished = true;
      this.cursors.set(`${fromId}/${lang}`, done);
    }
    this.cursors.set(`${toId}/${lang}`, next);
  }

  translationProgress(id: string, text: string, final = false) {
    const { on, onlyThem } = useInterpreter.getState();
    if (!on || !text.trim()) return;
    const state = useGlossStore.getState();
    const row = state.utterances.find(u => u.id === id);
    if (!row || row.at < this.since || (onlyThem && row.speaker === "me")) return;
    // When auto-detection returns the original words, the transcript suppresses
    // that translation. Do not speak the still-matching prefix either.
    const normalize = (value: string) => value.replace(/[\s\p{P}]/gu, "").toLowerCase();
    const source = normalize(row.en), translation = normalize(text);
    if (final ? source === translation : source.startsWith(translation)) return;
    const lang = row.tl ?? state.config?.targetLang ?? "zh";
    const key = `${id}/${lang}`;
    let cursor = this.cursors.get(key);
    if (!cursor) {
      cursor = new TranslationSpeechCursor();
      this.cursors.set(key, cursor);
      if (this.cursors.size > 3000) this.cursors.delete(this.cursors.keys().next().value!);
    }
    const phrases = cursor.take(text, final);
    if (!phrases.length) return;
    const separator = LANGUAGES[lang]?.cjk ? "" : " ";
    const pending = this.queue.find(item => item.id === key);
    if (pending) pending.text += separator + phrases.join(separator);
    else this.queue.push({ id: key, text: phrases.join(separator), lang });
    // Let a burst of short clauses finish without building an unbounded delay.
    if (this.queue.length > 6) {
      this.queue.shift();
      toast.info(tr(
        "朗读跟不上说话速度，已跳过较早的译文。完整内容仍在字幕中。",
        "Playback fell behind and skipped an earlier translation. The captions keep the full text.",
      ), { id: "interpreter-backlog" });
    }
    this.pump();
  }

  /** A settings preview should switch to the chosen voice immediately. */
  say(text: string, lang: string) {
    if (!text.trim()) return;
    this.stop();
    this.queue.push({ id: "preview", text, lang });
    this.pump();
  }

  stop() {
    this.queue = [];
    const active = this.active;
    this.active = undefined;
    if (active?.mark) active.mark.until = Date.now() + 4000;
    active?.cancel?.();
    useInterpreter.setState({ speaking: false });
  }

  private pump() {
    if (this.active) return;
    const next = this.queue.shift();
    if (!next) {
      useInterpreter.setState({ speaking: false });
      return;
    }
    const { first, rest } = nextSpeechChunk(next.text);
    if (rest) this.queue.unshift({ ...next, text: rest });
    const { voice, rate } = useInterpreter.getState();
    const playback: ActivePlayback = {};
    this.active = playback;
    const done = () => {
      if (this.active !== playback) return;
      if (playback.mark) playback.mark.until = Date.now() + 4000;
      this.active = undefined;
      this.pump();
    };
    try {
      playback.cancel = playInterpreterLine({
        text: first, lang: next.lang, voice,
        rate: Math.min(2, rate * (this.queue.length ? 1.15 : 1)),
        onStart: () => {
          if (this.active !== playback || playback.mark) return;
          playback.mark = { text: first, until: Infinity };
          this.spoken = [...this.spoken.slice(-11), playback.mark];
          useInterpreter.setState({ speaking: true });
        },
        onEnd: done, onError: done,
      });
    } catch { done(); }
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
