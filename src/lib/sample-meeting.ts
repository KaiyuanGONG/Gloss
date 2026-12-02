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
 * Shows the whole example at once: every line, screen, note and answer. The
 * tour lights parts of it one after another and each must already be there,
 * however quickly the stops are clicked through.
 */
export function showSample(lang: UiLang) {
  const session = sampleSession(lang);
  useGlossStore.setState((s) =>
    s.sample
      ? {
          utterances: session.utterances,
          screens: session.screens,
          checkpoints: session.checkpoints,
          // Answers are kept newest first.
          answers: [...session.answers].sort((a, b) => b.at - a.at),
          speakers: session.speakers,
          minutes: session.minutes,
        }
      : {},
  );
}

/** Takes the example away and brings back the user's own meeting. */
export function leaveSample() {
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
