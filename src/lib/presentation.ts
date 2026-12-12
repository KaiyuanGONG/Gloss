import { useEffect, useMemo } from "react";
import { normalizeScene } from "./scenes.mjs";
import {
  coverKey,
  deckFromDocs,
  matchSlide,
  newlyCovered,
  slideTransition,
  type CuePoint,
  type SlideCue,
} from "./slide-cues.mjs";
import { describedScreen, useGlossStore, type KnowledgeDoc, type Presentation, type ScreenCard, type Utterance } from "./store";

// Presenting: which slide is on screen, which of its cues were said, and what
// to point out when the talk moves on. The cues and the matching are in
// slide-cues.mjs; this follows the meeting as it happens.

/** How long a notice about the slide left behind stays up. */
export const NOTICE_MS = 15_000;

export type Deck = { source: string; slides: SlideCue[]; edited: boolean };
type Slice = { docs: KnowledgeDoc[]; presentation: Presentation };

let cache: { docs: KnowledgeDoc[] | null; deck: { source: string; slides: SlideCue[] } } = {
  docs: null,
  deck: { source: "", slides: [] },
};
/** The cues the user wrote, else the newest deck in the documents (read once per change of the documents). */
export function currentDeck({ docs, presentation }: Slice): Deck {
  if (presentation.cues?.length) return { source: presentation.source ?? "", slides: presentation.cues, edited: true };
  if (cache.docs !== docs) cache = { docs, deck: deckFromDocs(docs) };
  return { ...cache.deck, edited: false };
}
export function useDeck(): Deck {
  const docs = useGlossStore((s) => s.docs);
  const presentation = useGlossStore((s) => s.presentation);
  return useMemo(() => currentDeck({ docs, presentation }), [docs, presentation]);
}

/** The slide being presented: the one followed or chosen, else the first. */
export function currentSlide(deck: Deck, presentation: Presentation) {
  return deck.slides.find((s) => s.n === presentation.slide) ?? deck.slides[0];
}

export const isPresenting = (scene?: string) => normalizeScene(scene) === "presentation";

/** The slide a question is about, for the answer to tie into ("紧扣当前页"). */
export function slideForQuestion(state: Slice & { config: { scene: string } | null }) {
  if (!isPresenting(state.config?.scene)) return undefined;
  const deck = currentDeck(state);
  const slide = currentSlide(deck, state.presentation);
  return slide ? { n: slide.n, total: deck.slides.length, title: slide.title, points: slide.points } : undefined;
}

/**
 * Moves the cues to slide `next`: followed from the screen (`how` "screen"),
 * or chosen by the user. Moving on points out key points left unsaid on the
 * slide behind, and, when the screen jumped ahead, the slides skipped.
 */
export function goToSlide(next: number, how: "screen" | "manual" = "manual") {
  const state = useGlossStore.getState();
  const deck = currentDeck(state);
  if (!deck.slides.some((s) => s.n === next)) return;
  // Until a slide was followed or chosen, there is nothing to have skipped.
  const from = state.presentation.slide;
  if (next === from) return;
  const notice = from === undefined ? null : slideTransition(deck.slides, from, next, new Set(state.presentation.covered ?? []));
  // Choosing the next slide by hand is no jump; what was left unsaid still is worth a word.
  const shown = how === "screen" ? notice : notice?.missed ? { missed: notice.missed } : null;
  useGlossStore.setState((s) => ({
    presentation: { ...s.presentation, slide: next, since: Date.now() },
    slideNotice: shown ? { ...shown, at: Date.now() } : null,
  }));
}

/** The next or the previous slide of the deck. */
export function stepSlide(step: 1 | -1) {
  const state = useGlossStore.getState();
  const deck = currentDeck(state);
  const current = currentSlide(deck, state.presentation);
  const target = current && deck.slides[deck.slides.indexOf(current) + step];
  if (!target) return;
  // The first slide shown by default counts as the one being presented.
  if (state.presentation.slide === undefined)
    useGlossStore.setState((s) => ({ presentation: { ...s.presentation, slide: current.n } }));
  goToSlide(target.n, "manual");
}

/** Ticks a cue as said, or takes the tick back. */
export function toggleCovered(slide: SlideCue, point: CuePoint) {
  const key = coverKey(slide.n, point);
  useGlossStore.setState((s) => {
    const covered = s.presentation.covered ?? [];
    return {
      presentation: {
        ...s.presentation,
        covered: covered.includes(key) ? covered.filter((k) => k !== key) : [...covered, key],
      },
    };
  });
}

/** The latest screen that was described (a repeat counts as the screen it repeats). */
function latestScreen(screens: ScreenCard[]) {
  for (let i = screens.length - 1; i >= 0; i--) if (screens[i].status === "ready") return screens[i];
  return undefined;
}

/** What the presenter said on the current slide (from 10 s before it came up): the user's own lines. */
function saidOnSlide(utterances: Utterance[], since = 0, microphoneOnly = false) {
  return utterances
    .filter((u) => (microphoneOnly || u.speaker !== "them") && u.at >= since - 10_000 &&
      (!u.captionStatus || u.captionStatus === "final"))
    .slice(-60)
    .map((u) => u.en)
    .join(" ");
}

/**
 * Follows the talk while the mode is a presentation: a newly described
 * screen moves the cues to the slide it shows, and what the presenter says
 * ticks off the cues of that slide. Mounted once, in the meeting.
 */
export function usePresentationTracker() {
  useEffect(() => {
    let lastScreen = "";
    return useGlossStore.subscribe((s, prev) => {
      if (!isPresenting(s.config?.scene) || s.sample) return;
      if (s.screens !== prev.screens) {
        const latest = latestScreen(s.screens);
        if (latest && latest.id !== lastScreen) {
          lastScreen = latest.id;
          const deck = currentDeck(s);
          const shown = describedScreen(s.screens, latest);
          const text = shown.ocr || [shown.title, shown.summary, ...shown.points].join("\n");
          const hit = deck.slides.length ? matchSlide(deck.slides, text, s.presentation.slide) : null;
          if (hit && hit.n !== s.presentation.slide) goToSlide(hit.n, "screen");
        }
      }
      if (s.utterances !== prev.utterances && s.utterances.some((u, i) => {
        const old = prev.utterances[i];
        return (!u.captionStatus || u.captionStatus === "final") &&
          (u.id !== old?.id || u.en !== old.en || u.captionStatus !== old.captionStatus);
      })) {
        const state = useGlossStore.getState();
        const deck = currentDeck(state);
        const slide = currentSlide(deck, state.presentation);
        if (!slide?.points.length) return;
        const fresh = newlyCovered(slide, saidOnSlide(state.utterances, state.presentation.since, state.source === "mic"), new Set(state.presentation.covered ?? []));
        if (fresh.length)
          useGlossStore.setState((x) => ({ presentation: { ...x.presentation, covered: [...(x.presentation.covered ?? []), ...fresh] } }));
      }
    });
  }, []);
}
