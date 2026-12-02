import zh from "../../scripts/fixtures/readme-meeting.zh.json";
import en from "../../scripts/fixtures/readme-meeting.en.json";
import { DEMO_SLIDES } from "./demo-slides";
import type { UiLang } from "./i18n";
import { sessionOf, useGlossStore, type Session } from "./store";
import { normalizeSpeechUsage } from "./speech-usage.mjs";

// The built-in example meeting: a finished meeting with its transcript,
// translations, screens, notes and answers, shown without a single request.
// It is the made-up meeting of the README screenshots.

/** The example in the interface's language, ending now. */
export function sampleSession(lang: UiLang): Session {
  const session = structuredClone((lang === "en" ? en : zh).session) as unknown as Session;
  const times = [...session.utterances, ...session.screens, ...session.answers].map((item) => item.at);
  const shift = Date.now() - Math.max(...times);
  const later = <T extends { at: number }>(item: T): T => ({ ...item, at: item.at + shift });
  return {
    ...session,
    meetingId: "sample_meeting",
    speechUsage: normalizeSpeechUsage(),
    utterances: session.utterances.map(later),
    screens: session.screens.map((screen) => ({ ...later(screen), readyAt: (screen.readyAt ?? screen.at) + shift })),
    answers: session.answers.map(later),
    checkpoints: session.checkpoints.map((note) => ({ ...note, from: note.from + shift, to: note.to + shift })),
  };
}

/** The slides of the example as pictures the page can show without the server. */
function slideUrls(session: Session) {
  return Object.fromEntries(
    session.screens.map((screen, i) => [
      screen.id,
      URL.createObjectURL(new Blob([DEMO_SLIDES[i % DEMO_SLIDES.length]], { type: "image/svg+xml" })),
    ]),
  );
}

let own: Session | null = null;
let timers: ReturnType<typeof setTimeout>[] = [];
const stopPlaying = () => {
  timers.forEach(clearTimeout);
  timers = [];
};
const EMPTY = { utterances: [], answers: [], screens: [], checkpoints: [], minutes: null, speakers: {}, brief: null };

/**
 * Puts the example meeting on screen, empty at first: the user's own meeting
 * is set aside (and not saved over) until `leaveSample`.
 */
export function enterSample(lang: UiLang) {
  const state = useGlossStore.getState();
  if (state.sample || state.listening || state.starting) return false;
  own = sessionOf(state);
  const session = sampleSession(lang);
  useGlossStore.setState({
    ...session,
    ...EMPTY,
    sample: true,
    thumbs: slideUrls(session),
    pinnedScreenId: null,
    focusScreenId: null,
    screensOpen: false,
    interim: "",
    interimZh: "",
    error: null,
    preflight: null,
  });
  return true;
}

/**
 * Plays the example: its lines, screens, notes and answers appear in the
 * order they happened, a few a second. Resolves when everything is shown.
 */
export function playSample(lang: UiLang, stepMs = 260) {
  stopPlaying();
  const session = sampleSession(lang);
  type Event = { at: number; show: () => void };
  const add = <K extends "utterances" | "screens" | "answers" | "checkpoints">(key: K, item: Session[K][number], front = false) =>
    useGlossStore.setState((s) => (s.sample ? ({ [key]: front ? [item, ...s[key]] : [...s[key], item] } as Partial<Session>) : {}));
  const events: Event[] = [
    ...session.utterances.map((u) => ({ at: u.at, show: () => add("utterances", u) })),
    ...session.screens.map((c) => ({ at: c.at, show: () => add("screens", c) })),
    ...session.checkpoints.map((n) => ({ at: n.to, show: () => add("checkpoints", n) })),
    // Answers are kept newest first.
    ...session.answers.map((a) => ({ at: a.at, show: () => add("answers", a, true) })),
  ].sort((a, b) => a.at - b.at);
  useGlossStore.setState((s) => (s.sample ? { ...EMPTY, speakers: session.speakers, minutes: session.minutes } : {}));
  return new Promise<void>((resolve) => {
    events.forEach((event, i) => timers.push(setTimeout(event.show, 60 + i * stepMs)));
    timers.push(setTimeout(resolve, 80 + events.length * stepMs));
  });
}

/** Takes the example away and brings back the user's own meeting. */
export function leaveSample() {
  stopPlaying();
  const state = useGlossStore.getState();
  if (!state.sample) return;
  Object.values(state.thumbs).forEach((url) => URL.revokeObjectURL(url));
  useGlossStore.setState({
    ...(own ?? {}),
    sample: false,
    thumbs: {},
    pinnedScreenId: null,
    focusScreenId: null,
    screensOpen: false,
    answersOpen: false,
  });
  own = null;
}
