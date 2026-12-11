import { create } from "zustand";
import { toast } from "sonner";
import { langHeader, tr } from "./i18n";
import { sceneDefaults } from "./scenes.mjs";
import { uid } from "./utils";
import { isQuestion } from "./detect-question";
import { api, type AiConfig, type AppError, type Timing, type SourceHit, type SearchService, type WebResult } from "./ai";
import type { GlossaryEntry } from "./glossary.mjs";
import type { Checkpoint as CheckpointBase } from "./checkpoints.mjs";
import type { MinutesData } from "./minutes.mjs";
import type { SlideCue, SlideNotice } from "./slide-cues.mjs";
import type { HardWord } from "./hard-words.mjs";
import { captionLanguage } from "./detect-lang.mjs";
import { normalizeSpeechUsage, addSpeechUsage } from "./speech-usage.mjs";
import { isDownstreamReady } from "./speech/defaults.mjs";
import { speakerLetter } from "./speech/speaker-cluster.mjs";
import type { CaptionRow, GovernorAction, SpeakerRef, SpeakerRelabel, SttPlan, TranslationState } from "./speech/contracts.ts";
import { isWebOnly, screenCaptureSupported } from "./platform";
import { presetSessionOptions } from "./meeting-preset-client";
import { mergeSession, sessionChanges } from "./session-merge.mjs";
import { watchHistoryWindow } from "./history";

export type { GlossaryEntry };
/** A running note: what was said between `from` and `to`, summarized. */
export type Checkpoint = CheckpointBase & Timing;
/** Minutes after the meeting; `coveredTo` is the last sentence they include. */
export type Minutes = Timing & {
  status: "pending" | "ready" | "error";
  at: number;
  coveredTo: number;
  data?: MinutesData;
  error?: string;
  /** The session mode they were written for (their section titles follow it). */
  scene?: string;
};
/**
 * Presenting (src/lib/slide-cues.mjs): the cues the user wrote, when they did
 * (otherwise they come from the deck in the documents), the slide on screen
 * and since when, and the cues already said ("n|point").
 */
export type Presentation = {
  cues?: SlideCue[];
  source?: string;
  slide?: number;
  since?: number;
  covered?: string[];
};
type GlossaryState = { entries: GlossaryEntry[]; version: number };
export type GlossaryCandidate = {
  key: string;
  term: string;
  translation: string;
  aliases: string[];
  definition: string;
  docId?: string;
  docName?: string;
  selected: boolean;
};
export type GlossaryReview = {
  candidates: GlossaryCandidate[];
  cost?: number;
  presetId: string;
  sourceLabel?: string;
};

/** "tab" is computer audio (a shared screen or tab); "both" adds the microphone. */
export type CaptureSource = "mic" | "tab" | "both" | "demo";
export type MeetingSetup = "in-person" | "online-audio" | "online-slides" | "demo";
/** Set only when microphone and computer audio are captured together. */
export type Origin = { channel: "mic" | "system"; speaker: "me" | "them" };
/** Part of the shared screen to watch, as fractions of its width and height. */
export type Crop = { x: number; y: number; w: number; h: number };
export type KnowledgeDoc = {
  id: string;
  name: string;
  text: string;
  addedAt: number;
  builtin?: boolean;
  /** "meeting": added for the meeting in progress only, and filed with it when it ends. */
  scope?: "meeting";
  /** The meeting a "meeting" document belongs to. */
  meetingId?: string;
  scan?: { pages: number[]; local: number[]; available: number[]; refined: number[] };
  scanChecked?: boolean;
  indexWarning?: string;
  /** Indexed by another embedding model than the one in use: searched by keywords until indexed again. */
  indexStale?: boolean;
};
/** The documents this meeting uses: every meeting's, and its own (one left from a meeting before is not). */
const ofThisMeeting = (docs: KnowledgeDoc[], meetingId: string) =>
  docs.filter((d) => d.scope !== "meeting" || !d.meetingId || d.meetingId === meetingId);
export type Utterance = Timing &
  Partial<Origin> & {
    id: string;
    /** Recognized speech, in the meeting language (named before Gloss was multilingual). */
    en: string;
    /** Translation into the user's language. */
    zh?: string;
    joinedFrom?: string;
    translationLead?: string;
    translatedWithNext?: boolean;
    /** When capture completed, before transcription or retries. */
    heardAt?: number;
    /**
     * When its audio segment began (wall clock): where the meeting's recording
     * plays it from. Only lines cut from captured audio have it.
     */
    spokenAt?: number;
    /** Meeting language when recognized ("auto" when detected per segment). */
    lang?: string;
    /** Language of the translation. */
    tl?: string;
    status: "final" | "translating" | "incomplete" | "error";
    error?: string;
    at: number;
    isQuestion: boolean;
    answered?: boolean;
    /** Said to the user: their name, or "what do you think?". */
    addressed?: boolean;
    /**
     * In a language the user understands: glosses for its hard words instead
     * of a translation, until the user asks for the translation.
     */
    glossed?: boolean;
    notes?: HardWord[];
    /** Which voice on the other side (A, B, …), told apart by voiceprint. */
    spk?: string;
    /** Short segment whose voiceprint could not confirm the speaker (inherited only). */
    speakerUncertain?: boolean;
    /** v1.2.0 segment IDs contributing to this utterance row. */
    segmentIds?: string[];
    /** v1.2.0 speaker reference metadata. */
    speakerRef?: SpeakerRef;
    /** v1.2.0 per-utterance translation status. */
    translationStatus?: TranslationState["status"];
    /** v1.2.0 caption assembly lifecycle (`partial` / `closed` drafts vs `final`). */
    captionStatus?: CaptionRow["status"];
    /** v1.2.0 text source (`stream`, `chunk`, `refine`, or `local`). */
    textSource?: CaptionRow["textSource"];
  };

/** True when an utterance is safe for downstream consumers (v1 rows or v2 `final` rows). */
export const isUtteranceDownstreamReady = (
  u: Pick<Utterance, "captionStatus"> | null | undefined,
): boolean => u?.captionStatus === undefined || isDownstreamReady({ status: u.captionStatus });

export type V2SpeechMetrics = {
  active: boolean;
  uploadRatio: number;
  estimatedCostUsd: number;
  governorAction: GovernorAction;
  plan: SttPlan;
  mode?: string;
  primaryEngine?: string | null;
  refineEngine?: string | null;
};
/** Prepared before the meeting from earlier meetings and the documents. */
export type Brief = Timing & {
  topic: string;
  participants?: string;
  text: string;
  at: number;
  status: "pending" | "ready" | "error";
  error?: string;
  sources?: SourceHit[];
};
/** Voices told apart in this meeting, with the names the user gave them. */
export type Speakers = Record<
  string,
  { name?: string; centroid?: number[]; count?: number; featureVersion?: string }
>;
/** "addressed": someone turned to the user; a quick recap and a reply. */
export type AnswerMode = "reply" | "explain" | "addressed";
/** The latest "you were addressed" alert, for the flash and the floating window. */
export type Alert = { at: number; answerId: string; name?: string };
export type AnswerCard = Timing & {
  id: string;
  utteranceId?: string;
  completedAt?: number;
  question: string;
  raw: string;
  sources: SourceHit[];
  truncated?: boolean;
  at: number;
  status: "pending" | "ready" | "error" | "cancelled";
  error?: string;
  retrievalMode?: string;
  /** "reply" drafts what to say; "explain" helps the user follow. Missing on old cards. */
  mode?: AnswerMode;
  deep?: boolean;
  /** Typed into the question box rather than heard in the meeting. */
  typed?: boolean;
  /** Screen the question was about, and whether its screenshot was sent. */
  screenId?: string;
  screenN?: number;
  screenLabel?: string;
  imageAttached?: boolean;
  notice?: string;
  /** Retry a question with the same search choice and funding source. */
  searchKind?: SearchService["kind"];
  /** Addressed answers: the user's name that was said, if any. */
  name?: string;
  /** Searched the web for this question: the query, the service and the results (cited as [W1]…). */
  web?: { query: string; service: string; results: WebResult[] };
};
export type ScreenCard = Timing & {
  id: string;
  /** 1-based number shown as "Screen 3". */
  n: number;
  /** When it was captured. */
  at: number;
  /** When its description finished; memory is ordered by this. */
  readyAt?: number;
  status: "pending" | "ready" | "error" | "skipped";
  raw: string;
  title: string;
  summary: string;
  points: string[];
  error?: string;
  /** Going back to an earlier screen reuses its description. */
  repeatOf?: string;
  source: "screen" | "demo" | "paste";
  /** How it was read: OCR text only, the screenshot, or on this computer only. */
  route?: "text" | "image" | "local";
  routeReason?: string;
  /** Text read by local OCR, one row per line. */
  ocr?: string;
};
/** One check made between the click on Start and listening. */
export type PreflightItem = {
  id: "audio" | "stt" | "ai";
  status: "waiting" | "checking" | "ok" | "failed";
  label: string;
  /** Why it failed. */
  detail?: string;
  /** Where to fix it: a settings section and the link's text. */
  fix?: { section: string; label: string };
};
export type ScreenState = "off" | "starting" | "on";

export type Session = {
  speechUsage: ReturnType<typeof normalizeSpeechUsage>;
  utterances: Utterance[];
  answers: AnswerCard[];
  screens: ScreenCard[];
  checkpoints: Checkpoint[];
  minutes: Minutes | null;
  speakers: Speakers;
  /** This meeting, as it will be kept in the library. */
  meetingId: string;
  title?: string;
  brief: Brief | null;
  source: CaptureSource;
  onlineMic?: boolean;
  minutesTemplate?: string;
  qaMode: boolean;
  /** Recognize the screen whenever listening starts. */
  screenOn: boolean;
  crop: Crop | null;
  presentation: Presentation;
};
type State = Session & {
  loaded: boolean;
  /**
   * Names heard in a voice's self-introduction ("je m'appelle Marc"), waiting
   * for the user to confirm them. Only a confirmed name labels the voice, so a
   * misheard word never reaches notes, answers or minutes. Not kept in the
   * session: an unanswered suggestion is gone after a reload.
   */
  nameSuggestions: Record<string, { name: string; rowId: string }>;
  /** Names the user turned down, per voice, so they are not suggested again. */
  dismissedNames: Record<string, string[]>;
  /**
   * The built-in example meeting is on screen (the first-run guide). It is
   * never saved, and the user's own meeting comes back when it is left.
   */
  sample: boolean;
  listening: boolean;
  starting: boolean;
  startedAt: number | null;
  interim: string;
  cloudDraft: string;
  cloudDraftZh: string;
  interimZh: string;
  docs: KnowledgeDoc[];
  glossary: GlossaryEntry[];
  glossaryOpen: boolean;
  glossaryReview: GlossaryReview | null;
  minutesOpen: boolean;
  /** The pre-meeting brief is open. */
  briefOpen: boolean;
  /** The meeting in progress, or the library of saved ones over it. */
  view: "meeting" | "library";
  /** The saved meeting being read again in the library, and the moment to show first. */
  /** A saved meeting being read again, opened at a moment (a sentence, or a screen when `kind` says so). */
  replay: { id: string; at?: number; kind?: string } | null;
  /** Counts changes of where meetings are saved, so the library reads it again. */
  libraryVersion: number;
  aiAvailable: boolean | null;
  config: AiConfig | null;
  /** The checks of the current (or last failed) start; null when there is nothing to show. */
  preflight: PreflightItem[] | null;
  /** Something that needs the user, shown as a banner under the toolbar. */
  error: AppError | null;
  /** Narrow windows: the answers sheet is up. */
  answersOpen: boolean;
  /** The list of every screen is open over the right-hand column. */
  screensOpen: boolean;
  /** The local server stopped answering. */
  serviceDown: boolean;
  knowledgeOpen: boolean;
  settingsOpen: boolean;
  /** Settings section to show when the settings open. */
  settingsSection: string | null;
  /** What the settings should start doing when they open. */
  settingsIntent: "add-service" | null;
  memoryOpen: boolean;
  cropOpen: boolean;
  screenState: ScreenState;
  /** The shared screen, for the live preview. */
  screenStream: MediaStream | null;
  /** Local previews of screenshots until the server has them. */
  thumbs: Record<string, string>;
  /** The screen the question box is about; the latest one when unset. */
  pinnedScreenId: string | null;
  /** Screen card to scroll to (from a transcript marker). */
  focusScreenId: string | null;
  /** Sentence to scroll to (from an action item or a citation). */
  focusUtteranceId: string | null;
  alert: Alert | null;
  /** Moving to another slide: key points left unsaid, slides skipped. Shown for a while, never as a popup. */
  slideNotice: (SlideNotice & { at: number }) | null;
  /** The slide cue editor is open. */
  cuesOpen: boolean;
  /** Transient v2 speech runtime metrics for StatusBar (not persisted in Session). */
  v2Metrics: V2SpeechMetrics | null;
  setSource: (source: CaptureSource) => void;
  setMeetingSetup: (setup: MeetingSetup) => void;
  setListening: (listening: boolean) => void;
  setQaMode: (qaMode: boolean) => void;
  setInterim: (interim: string) => void;
  setInterimZh: (interimZh: string) => void;
  recordSpeechUsage: (seconds: number, cost?: number) => void;
  setError: (error: AppError | string | null) => void;
  setKnowledgeOpen: (knowledgeOpen: boolean) => void;
  addFinal: (en: string, origin?: Origin, spk?: string, previousTranslation?: string, heardAt?: number, spokenAt?: number) => Utterance;
  updateUtterance: (id: string, patch: Partial<Utterance>) => void;
  startAnswer: (card: Omit<AnswerCard, "id" | "raw" | "sources" | "at" | "status">) => string;
  updateAnswer: (id: string, patch: Partial<AnswerCard>) => void;
  addScreen: (card: ScreenCard) => void;
  updateScreen: (id: string, patch: Partial<ScreenCard>) => void;
  addCheckpoint: (note: Checkpoint) => void;
  updateCheckpoint: (id: string, patch: Partial<Checkpoint>) => void;
  /** Gives a voice a name (empty clears it). */
  nameSpeaker: (id: string, name: string) => void;
  /** Offers a heard name for an unnamed voice; false when it was turned down or is already offered. */
  suggestSpeakerName: (id: string, name: string, rowId: string) => boolean;
  acceptSpeakerName: (id: string) => void;
  dismissSpeakerName: (id: string) => void;
  /** Every line of `from` becomes `into`'s (one person heard as two voices). */
  mergeSpeaker: (from: string, into: string) => void;
  clearSession: () => void;
  reloadDocs: () => Promise<void>;
  setGlossary: (state: GlossaryState) => void;
  setGlossaryReview: (review: GlossaryReview | null) => void;
  upsertV2CaptionRow: (
    row: CaptionRow,
    meta?: { origin?: Origin; lang?: string; tl?: string; farField?: boolean },
  ) => void;
  removeV2CaptionRow: (id: string) => void;
  applyV2SpeakerRelabel: (relabel: SpeakerRelabel) => void;
  setV2Metrics: (metrics: V2SpeechMetrics | null) => void;
};
export const useGlossStore = create<State>()((set, get) => ({
  loaded: false,
  sample: false,
  source: "mic",
  onlineMic: true,
  listening: false,
  starting: false,
  startedAt: null,
  qaMode: false,
  screenOn: false,
  crop: null,
  presentation: {},
  slideNotice: null,
  cuesOpen: false,
  v2Metrics: null,
  utterances: [],
  speechUsage: normalizeSpeechUsage(),
  answers: [],
  screens: [],
  checkpoints: [],
  minutes: null,
  speakers: {},
  nameSuggestions: {},
  dismissedNames: {},
  meetingId: uid("mtg"),
  brief: null,
  interim: "",
  cloudDraft: "",
  cloudDraftZh: "",
  interimZh: "",
  docs: [],
  glossary: [],
  glossaryOpen: false,
  glossaryReview: null,
  minutesOpen: false,
  briefOpen: false,
  view: "meeting",
  replay: null,
  libraryVersion: 0,
  aiAvailable: null,
  config: null,
  error: null,
  preflight: null,
  answersOpen: false,
  screensOpen: false,
  serviceDown: false,
  knowledgeOpen: false,
  settingsOpen: false,
  settingsSection: null,
  settingsIntent: null,
  memoryOpen: false,
  cropOpen: false,
  screenState: "off",
  screenStream: null,
  thumbs: {},
  pinnedScreenId: null,
  focusScreenId: null,
  focusUtteranceId: null,
  alert: null,
  setSource: (source) => set({ source, ...((source === "both" || source === "tab") && { onlineMic: source === "both" }) }),
  setMeetingSetup: (setup) => set((s) => {
    if (setup === "in-person") return { source: "mic", screenOn: false, crop: null };
    if (setup === "demo") return { source: "demo", screenOn: false, crop: null };
    return { source: s.onlineMic !== false ? "both" : "tab", screenOn: setup === "online-slides" };
  }),
  setListening: (listening) =>
    set((s) => ({
      listening,
      starting: false,
      startedAt: listening ? (s.startedAt ?? Date.now()) : null,
    })),
  setQaMode: (qaMode) => set({ qaMode }),
  setInterim: (interim) => set(interim ? { interim } : { interim, interimZh: "" }),
  setInterimZh: (interimZh) => set({ interimZh }),
  recordSpeechUsage: (seconds, cost) =>
    set((state) => ({ speechUsage: addSpeechUsage(state.speechUsage, seconds, cost) })),
  setError: (error) => set({ error: typeof error === "string" ? { message: error } : error }),
  setKnowledgeOpen: (knowledgeOpen) => set({ knowledgeOpen }),
  addFinal: (en, origin, spk, previousTranslation, heardAt, spokenAt) => {
    const config = get().config;
    const meeting = config?.meetingLang ?? "en";
    // "auto" meetings: each sentence's own language, when it can be told.
    const lang = captionLanguage(en, meeting);
    const row: Utterance = {
      id: uid("utt"),
      en,
      lang,
      tl: config?.targetLang ?? "zh",
      status: "final",
      at: Date.now(),
      // Detection can be wrong; "auto" checks the patterns of every language.
      isQuestion: isQuestion(en, meeting),
      ...(previousTranslation && { zh: previousTranslation }),
      ...(heardAt !== undefined && { heardAt }),
      ...(spokenAt !== undefined && Number.isFinite(spokenAt) && { spokenAt }),
      ...origin,
      ...(spk ? { spk } : {}),
    };
    set((s) => ({
      utterances: [...s.utterances, row].slice(-3000),
      // The live caption is the microphone's; computer audio has none.
      ...(origin?.channel === "system" ? {} : { interim: "", interimZh: "" }),
    }));
    return row;
  },
  updateUtterance: (id, patch) =>
    set((s) => ({
      utterances: s.utterances.map((u) =>
        u.id === id ? { ...u, ...patch } : u,
      ),
    })),
  startAnswer: (card) => {
    const id = uid("ans");
    set((s) => ({
      answers: [
        {
          ...card,
          id,
          raw: "",
          sources: [],
          at: Date.now(),
          status: "pending" as const,
        },
        ...s.answers,
      ].slice(0, 100),
    }));
    return id;
  },
  updateAnswer: (id, patch) =>
    set((s) => ({
      answers: s.answers.map((a) => a.id === id ? { ...a, ...patch,
        ...(a.status === "pending" && patch.status && patch.status !== "pending" ? { completedAt: Date.now() } : {}),
      } : a),
    })),
  addScreen: (card) =>
    set((s) => ({ screens: [...s.screens, card].slice(-400) })),
  updateScreen: (id, patch) =>
    set((s) => ({
      screens: s.screens.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    })),
  addCheckpoint: (note) =>
    set((s) => ({ checkpoints: [...s.checkpoints, note].slice(-300) })),
  updateCheckpoint: (id, patch) =>
    set((s) => ({
      checkpoints: s.checkpoints.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    })),
  nameSpeaker: (id, name) =>
    set((s) => {
      const clean = name.trim().slice(0, 40) || undefined;
      const { [id]: _answered, ...nameSuggestions } = s.nameSuggestions;
      const letter = speakerLetter(id) || (/^[A-H]$/.test(id) ? id : "");
      return {
        nameSuggestions,
        speakers: {
          ...s.speakers,
          [id]: { ...s.speakers[id], name: clean },
          ...(letter && letter !== id ? { [letter]: { ...s.speakers[letter], name: clean } } : {}),
        },
        utterances: s.utterances.map((u) => {
          const matchesId = u.spk === id || (letter && u.spk === letter) || u.speakerRef?.id === id;
          if (!matchesId || !u.speakerRef) return u;
          return {
            ...u,
            speakerRef: {
              ...u.speakerRef,
              confirmed: Boolean(clean),
              ...(clean ? { name: clean } : {}),
              source: clean ? ("user" as const) : u.speakerRef.source,
            },
          };
        }),
      };
    }),
  suggestSpeakerName: (id, name, rowId) => {
    const s = get();
    const key = name.toLocaleLowerCase();
    if (s.speakers[id]?.name || s.nameSuggestions[id]?.name.toLocaleLowerCase() === key ||
        s.dismissedNames[id]?.includes(key)) return false;
    set({ nameSuggestions: { ...s.nameSuggestions, [id]: { name: name.slice(0, 40), rowId } } });
    return true;
  },
  acceptSpeakerName: (id) => {
    const suggestion = get().nameSuggestions[id];
    if (suggestion) get().nameSpeaker(id, suggestion.name);
  },
  dismissSpeakerName: (id) =>
    set((s) => {
      const { [id]: suggestion, ...nameSuggestions } = s.nameSuggestions;
      if (!suggestion) return {};
      const turnedDown = [...(s.dismissedNames[id] ?? []), suggestion.name.toLocaleLowerCase()].slice(-20);
      return { nameSuggestions, dismissedNames: { ...s.dismissedNames, [id]: turnedDown } };
    }),
  mergeSpeaker: (from, into) =>
    set((s) => {
      const { [from]: gone, ...rest } = s.speakers;
      const target = rest[into] ?? {};
      const { [from]: _merged, ...nameSuggestions } = s.nameSuggestions;
      return {
        nameSuggestions,
        utterances: s.utterances.map((u) => (u.spk === from ? { ...u, spk: into } : u)),
        speakers: { ...rest, [into]: { ...target, name: target.name ?? gone?.name } },
      };
    }),
  clearSession: () => {
    Object.values(get().thumbs).forEach((url) => URL.revokeObjectURL(url));
    set({
      utterances: [],
      speechUsage: normalizeSpeechUsage(),
      answers: [],
      screens: [],
      checkpoints: [],
      minutes: null,
      minutesTemplate: undefined,
      speakers: {},
      nameSuggestions: {},
      dismissedNames: {},
      // A new meeting starts (the brief was for the one that ended).
      meetingId: uid("mtg"),
      source: "mic",
      screenOn: false,
      crop: null,
      presentation: {},
      slideNotice: null,
      title: undefined,
      brief: null,
      thumbs: {},
      pinnedScreenId: null,
      focusScreenId: null,
      alert: null,
      v2Metrics: null,
      interim: "",
      cloudDraft: "",
      cloudDraftZh: "",
      interimZh: "",
      error: null,
    });
  },
  reloadDocs: async () => {
    const docs = await api<KnowledgeDoc[]>("/api/documents");
    set({ docs: ofThisMeeting(docs, get().meetingId) });
  },
  setGlossary: (state) => set({ glossary: state.entries }),
  setGlossaryReview: (glossaryReview) => set({ glossaryReview }),
  upsertV2CaptionRow: (row, meta) =>
    set((s) => {
      const config = s.config;
      const meetingLang = meta?.lang ?? config?.meetingLang ?? "en";
      const tl = meta?.tl ?? config?.targetLang ?? "zh";
      const isMe = meta?.origin?.speaker === "me" || row.speakerRef?.id === "me";
      const spkId = row.speakerRef?.id && row.speakerRef.id !== "me" ? row.speakerRef.id : null;
      const letter = !isMe && spkId ? (speakerLetter(spkId) || undefined) : undefined;
      const savedSpeaker = (spkId && s.speakers[spkId]) || (letter && s.speakers[letter]);
      const knownName = (savedSpeaker && !("confirmed" in savedSpeaker && savedSpeaker.confirmed === false) && savedSpeaker.name)
        || (row.speakerRef?.confirmed ? row.speakerRef.name : undefined);
      const nextSpeakerRef: SpeakerRef | undefined = row.speakerRef
        ? {
            ...row.speakerRef,
            ...(knownName ? { name: knownName, confirmed: true } : { name: undefined }),
          }
        : undefined;
      const tStatus = row.translation?.status;
      const uttStatus: Utterance["status"] =
        tStatus === "pending" || tStatus === "streaming"
          ? "translating"
          : tStatus === "error"
            ? "error"
            : tStatus === "incomplete"
              ? "incomplete"
              : "final";
      let idx = s.utterances.length - 1;
      while (idx >= 0 && s.utterances[idx].id !== row.id) idx--;
      const existing = idx >= 0 ? s.utterances[idx] : undefined;
      const nextZh = row.translation?.text
        ? row.translation.text
        : tStatus === "pending" || tStatus === "streaming"
          ? existing?.zh
          : undefined;
      const nextQuestion = row.status === "final"
        ? isQuestion(row.text, meetingLang)
        : (existing?.isQuestion ?? false);
      const updated: Utterance = existing
        ? {
            ...existing,
            en: row.text,
            lang: captionLanguage(row.text, meetingLang),
            ...(nextZh !== undefined ? { zh: nextZh } : { zh: undefined }),
            status: uttStatus,
            captionStatus: row.status,
            textSource: row.textSource,
            segmentIds: row.segmentIds,
            ...(nextSpeakerRef ? { speakerRef: nextSpeakerRef } : {}),
            ...(tStatus !== undefined ? { translationStatus: tStatus } : {}),
            isQuestion: nextQuestion,
            ...(letter && !isMe ? { spk: letter } : {}),
            ...(row.translation?.firstTokenMs !== undefined ? { firstTokenMs: row.translation.firstTokenMs } : {}),
            ...(row.translation?.totalMs !== undefined ? { totalMs: row.translation.totalMs } : {}),
            ...(row.translation?.model !== undefined ? { model: row.translation.model } : {}),
            ...(row.wall?.start ? { spokenAt: row.wall.start, at: row.wall.start } : {}),
            ...(row.wall?.end ? { heardAt: row.wall.end } : {}),
          }
        : {
            id: row.id,
            en: row.text,
            ...(nextZh !== undefined ? { zh: nextZh } : {}),
            lang: captionLanguage(row.text, meetingLang),
            tl,
            status: uttStatus,
            captionStatus: row.status,
            textSource: row.textSource,
            segmentIds: row.segmentIds,
            ...(nextSpeakerRef ? { speakerRef: nextSpeakerRef } : {}),
            ...(tStatus !== undefined ? { translationStatus: tStatus } : {}),
            at: row.wall?.start || Date.now(),
            heardAt: row.wall?.end || Date.now(),
            ...(row.wall?.start ? { spokenAt: row.wall.start } : {}),
            isQuestion: nextQuestion,
            channel: meta?.origin?.channel ?? (isMe ? "mic" : "system"),
            speaker: meta?.origin?.speaker ?? (isMe ? "me" : "them"),
            ...(letter && !isMe ? { spk: letter } : {}),
          };

      // Concurrent channels and refinement can deliver earlier speech after a later row.
      const nextUtterances = s.utterances.slice();
      if (existing && existing.at === updated.at) nextUtterances[idx] = updated;
      else {
        if (existing) nextUtterances.splice(idx, 1);
        let after = nextUtterances.length - 1;
        while (after >= 0 && nextUtterances[after].at > updated.at) after--;
        nextUtterances.splice(after + 1, 0, updated);
        if (nextUtterances.length > 3000) nextUtterances.shift();
      }

      let nextSpeakers = s.speakers;
      if (letter && !isMe && !s.speakers[letter]) {
        nextSpeakers = {
          ...s.speakers,
          [letter]: { ...(knownName ? { name: knownName } : {}) },
        };
      }
      return {
        utterances: nextUtterances,
        speakers: nextSpeakers,
      };
    }),
  removeV2CaptionRow: (id) =>
    set((s) => ({
      utterances: s.utterances.filter((u) => u.id !== id),
    })),
  applyV2SpeakerRelabel: (relabel) =>
    set((s) => {
      if (!relabel || !Array.isArray(relabel.segmentIds) || !relabel.segmentIds.length) return {};
      const segSet = new Set(relabel.segmentIds);
      const fromLetter = speakerLetter(relabel.from) || undefined;
      const toLetter = speakerLetter(relabel.to) || undefined;
      const toName = s.speakers[relabel.to]?.name ?? (toLetter ? s.speakers[toLetter]?.name : undefined)
        ?? s.speakers[relabel.from]?.name ?? (fromLetter ? s.speakers[fromLetter]?.name : undefined);
      let nextSpeakers = s.speakers;
      if (toLetter && toName && s.speakers[toLetter]?.name !== toName) {
        nextSpeakers = {
          ...s.speakers,
          [toLetter]: { ...s.speakers[toLetter], name: toName },
        };
      }
      return {
        speakers: nextSpeakers,
        utterances: s.utterances.map((u) => {
          const matchesSeg = u.segmentIds?.some((id) => segSet.has(id));
          const matchesId = u.speakerRef?.id === relabel.from || (fromLetter && u.spk === fromLetter);
          if (!matchesSeg && !matchesId) return u;
          return {
            ...u,
            ...(toLetter ? { spk: toLetter } : {}),
            ...(u.speakerRef
              ? {
                  speakerRef: {
                    ...u.speakerRef,
                    id: relabel.to,
                    confirmed: true,
                    ...(toName ? { name: toName } : {}),
                  },
                }
              : {}),
          };
        }),
      };
    }),
  setV2Metrics: (v2Metrics) => set({ v2Metrics }),
}));

/**
 * Whether the meeting has begun: listening, or something was heard or shown.
 * Answers do not count; a question can be typed before anything is said.
 */
export const meetingStarted = (s: State) =>
  s.listening || s.starting || !!s.interim || s.utterances.length + s.screens.length > 0;

/** The latest described screen (not a skipped one). */
export function currentScreen(screens: ScreenCard[]) {
  for (let i = screens.length - 1; i >= 0; i--)
    if (screens[i].status !== "skipped" && screens[i].status !== "error")
      return screens[i];
  return undefined;
}
/** A repeated screen shows the description of the one it repeats. */
export function describedScreen(screens: ScreenCard[], card: ScreenCard) {
  return card.repeatOf
    ? (screens.find((s) => s.id === card.repeatOf) ?? card)
    : card;
}

const recoveryPrefix = `gloss-session-recovery-${isWebOnly ? "web" : "local"}:`;
async function openDraft() {
  // A large unload write can outlive its tab. Replaying a writer/sequence is idempotent.
  const opened = await api<Session>("/api/session/open", {
    method: "POST", body: JSON.stringify({ meetingId: useGlossStore.getState().meetingId }),
  });
  let recovered = false;
  try {
    for (const key of Object.keys(localStorage).filter(key => key.startsWith(recoveryPrefix))) {
      const body = localStorage.getItem(key);
      if (!body) continue;
      await api("/api/session/flush", { method: "POST", body });
      if (localStorage.getItem(key) === body) localStorage.removeItem(key);
      recovered = true;
    }
  } catch { /* The unacknowledged copy is kept for the next opening. */ }
  return recovered ? api<Session>("/api/session") : opened;
}

let hydratedBaseline: Session | undefined;
let prepareArchive: ((state: Session) => unknown) | undefined;
export const archiveDraftWrite = (state: State) => prepareArchive?.(sessionOf(state)) ?? null;

export async function hydrateGlossStore() {
  const [config, docs, session, glossary] = await Promise.all([
    api<AiConfig>("/api/config"),
    api<KnowledgeDoc[]>("/api/documents"),
    openDraft(),
    api<GlossaryState>("/api/glossary"),
  ]);
  const preset = config.presets.find(({ id }) => id === config.activePresetId);
  const sceneAutoAnswer = sceneDefaults(config.scene).autoAnswer;
  const idlePresetSetup = preset && !session?.utterances?.length && !session?.screens?.length
    ? presetSessionOptions({
        source: session?.source ?? preset.source,
        screenOn: session?.screenOn ?? preset.screenOn,
        autoAnswer: session?.qaMode ?? preset.autoAnswer,
      }, screenCaptureSupported)
    : undefined;
  hydratedBaseline = session ? sessionOf({ ...useGlossStore.getState(), ...session }) : undefined;
  useGlossStore.setState((current) => {
    const sessionAnswerIds = new Set((session?.answers ?? []).map((a) => a.id));
    const localAnswers = current.answers.filter((a) => !sessionAnswerIds.has(a.id));
    return {
      config,
      aiAvailable: config.available,
      docs: session?.meetingId ? ofThisMeeting(docs, session.meetingId) : docs,
      glossary: glossary.entries,
      loaded: true,
      qaMode: sceneAutoAnswer,
      ...(session
        ? {
            source: session.source || "mic",
            speechUsage: normalizeSpeechUsage(session.speechUsage),
            onlineMic: session.onlineMic ?? session.source !== "tab",
            minutesTemplate: session.minutesTemplate,
            qaMode: session.qaMode ?? sceneAutoAnswer,
            // Resuming a saved meeting keeps its notes and audio source. Reading
            // a new screen needs a fresh choice for this browser session.
            screenOn: false,
            crop: session.crop ?? null,
            presentation: session.presentation ?? {},
            utterances: session.utterances.map((u) => {
              const promoted =
                u.captionStatus === "partial" || u.captionStatus === "closed"
                  ? { ...u, captionStatus: "final" as const }
                  : u;
              return promoted.status === "translating"
                ? {
                    ...promoted,
                    status: "error" as const,
                    error: tr("上次翻译被中断，可重试。", "Translation interrupted; click retry."),
                  }
                : promoted;
            }),
            answers: [
              ...localAnswers,
              ...session.answers.map((a) =>
                a.status === "pending" ? { ...a, status: "cancelled" as const } : a,
              ),
            ],
            screens: (session.screens ?? []).map((c) =>
              c.status === "pending"
                ? { ...c, status: "error" as const, error: tr("上次识别被中断。", "Screen recognition interrupted.") }
                : c,
            ),
            // An interrupted note is dropped; the next one covers its stretch.
            checkpoints: (session.checkpoints ?? []).filter(
              (c) => c.status !== "pending",
            ),
            minutes:
              session.minutes?.status === "pending"
                ? {
                    ...session.minutes,
                    status: "error" as const,
                    error: tr("上次整理被中断，可重新生成。", "Minutes interrupted; regenerate anytime."),
                  }
                : (session.minutes ?? null),
            speakers: session.speakers ?? {},
            meetingId: session.meetingId || uid("mtg"),
            title: session.title,
            brief:
              session.brief?.status === "pending"
                ? { ...session.brief, status: "error" as const, error: tr("上次生成被中断，可重新生成。", "Brief interrupted; generate it again anytime.") }
                : (session.brief ?? null),
          }
        : {}),
      ...idlePresetSetup,
    };
  });
}

export const sessionOf = (s: State): Session => ({
  speechUsage: s.speechUsage,
  utterances: s.utterances,
  answers: s.answers,
  screens: s.screens,
  checkpoints: s.checkpoints,
  minutes: s.minutes,
  speakers: s.speakers,
  meetingId: s.meetingId,
  title: s.title,
  brief: s.brief,
  source: s.source,
  onlineMic: s.onlineMic,
  minutesTemplate: s.minutesTemplate,
  qaMode: s.qaMode,
  screenOn: s.screenOn,
  crop: s.crop,
  presentation: s.presentation,
});

export function watchGlossStore() {
  const writer = uid("tab"), recoveryKey = recoveryPrefix + writer;
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(recoveryPrefix) : undefined;
  let baseline = hydratedBaseline ?? sessionOf(useGlossStore.getState()), sequence = 0, remoteRead = 0;
  hydratedBaseline = undefined;
  let localStart: Session | undefined, deferredRefresh = false, reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving = false, queued = false, applying = false, disposed = false, warned = false;

  function pending(current: Session) {
    const switched = baseline.meetingId !== current.meetingId;
    const edits = switched ? current : sessionChanges(baseline, current);
    if (!Object.keys(edits).length) return null;
    return { ...edits, meetingId: current.meetingId, write: {
      writer, seq: ++sequence, ...(switched && { replaces: baseline.meetingId }),
    } };
  }
  prepareArchive = pending;
  async function refresh(force = false) {
    if (saving && !force) { deferredRefresh = true; return; }
    const n = ++remoteRead;
    reading = true;
    const remote = await api<Session>("/api/session").catch(() => null);
    if (n !== remoteRead) return;
    reading = false;
    const state = useGlossStore.getState();
    if (!remote || disposed || state.sample) return;
    if (state.meetingId !== baseline.meetingId && !force) return;
    const local = state.meetingId === baseline.meetingId
      ? remote.meetingId === baseline.meetingId ? sessionChanges(baseline, sessionOf(state)) : {}
      : localStart ? sessionChanges(localStart, sessionOf(state)) : {};
    // Keep defaults for older session formats; clear optional values removed by a different tab.
    const next = Object.fromEntries(Object.keys(baseline).map(key => [key, remote[key as keyof Session]])) as Session;
    next.source ??= state.source; next.qaMode ??= state.qaMode; next.speechUsage ??= normalizeSpeechUsage();
    next.screens ??= []; next.checkpoints ??= []; next.speakers ??= {}; next.presentation ??= {};
    const merged = mergeSession(next, local);
    baseline = next;
    localStart = undefined;
    applying = true;
    try { useGlossStore.setState(merged); } finally { applying = false; }
    if (Object.keys(local).length) schedule(0);
  }
  if (channel) channel.onmessage = () => { void refresh(); };

  async function save() {
    if (disposed || applying || useGlossStore.getState().sample) return;
    if (saving) { queued = true; return; }
    const current = sessionOf(useGlossStore.getState()), edits = pending(current);
    if (!edits) return;
    if (reading) { remoteRead++; reading = false; deferredRefresh = true; }
    saving = true;
    try {
      const { active } = await api<{ active: boolean }>("/api/session", { method: "PUT", body: JSON.stringify(edits) });
      if (active) {
        baseline = (edits.write.replaces || baseline.meetingId !== current.meetingId)
          ? current : mergeSession(baseline, edits);
        // Keep only actual session fields in the baseline for diffing.
        baseline = sessionOf(baseline as State);
        warned = false;
        if (!disposed) channel?.postMessage(current.meetingId);
      } else await refresh(true);
    } catch {
      if (!warned) toast.error(tr("会议记录未能保存，正在等待重试。", "Meeting changes could not be saved. Waiting to retry."));
      warned = true;
      if (!disposed) schedule(2000);
    } finally {
      saving = false;
      if (deferredRefresh) { deferredRefresh = false; void refresh(); }
      if (queued) { queued = false; if (!warned) void save(); }
    }
  }
  function schedule(ms: number) {
    if (timer !== undefined && ms !== 0) return;
    clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; void save(); }, ms);
  }
  const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
  const unsub = useGlossStore.subscribe((s, prev) => {
    if (s.listening !== prev.listening) {
      if (s.listening) window.addEventListener("beforeunload", beforeUnload);
      else window.removeEventListener("beforeunload", beforeUnload);
    }
    if (!s.loaded || applying) return;
    if (s.sample) {
      if (!prev.sample) persistOnLeave(prev);
      return;
    }
    if (prev.sample) { void refresh(); return; }
    if (s.meetingId !== prev.meetingId) localStart = sessionOf(s);
    watchHistoryWindow(s, prev);
    const changed = Object.keys(baseline).some(key => s[key as keyof Session] !== prev[key as keyof Session]);
    if (!changed) return;
    const discrete = s.meetingId !== prev.meetingId || s.title !== prev.title ||
      s.speakers !== prev.speakers || s.utterances.length !== prev.utterances.length;
    schedule(discrete ? 0 : 600);
  });
  function persistOnLeave(state: State) {
    if (!state.loaded || state.sample) return;
    const edits = pending(sessionOf(state));
    if (!edits) return;
    const body = JSON.stringify(edits);
    try { localStorage.setItem(recoveryKey, body); } catch { /* Try the network when browser storage is full. */ }
    const small = new Blob([body]).size <= 48 * 1024;
    void api("/api/session/flush", { method: "POST", body, keepalive: small }).then(() => {
      try { if (localStorage.getItem(recoveryKey) === body) localStorage.removeItem(recoveryKey); } catch { /* Storage is optional. */ }
      channel?.postMessage(state.meetingId);
    }).catch(() => {});
  }
  const flush = () => persistOnLeave(useGlossStore.getState());
  const visibility = () => { if (document.visibilityState === "hidden") flush(); else void refresh(); };
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", flush);
  schedule(0);
  return () => {
    flush();
    disposed = true;
    if (prepareArchive === pending) prepareArchive = undefined;
    clearTimeout(timer);
    unsub();
    channel?.close();
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("beforeunload", beforeUnload);
    window.removeEventListener("pagehide", flush);
  };
}

/** Opens the list of every screen, at one of them if given. */
export function showScreens(id?: string) {
  useGlossStore.setState({ screensOpen: true, ...(id ? { focusScreenId: id } : {}) });
}
/** Brings the answers forward: over the screens list, and up on narrow windows. */
export function showAnswers() {
  useGlossStore.setState({ answersOpen: true, screensOpen: false });
}

/** The list of saved meetings. */
export function showLibrary() {
  useGlossStore.setState({ view: "library", replay: null, briefOpen: false });
}
/** Reads a saved meeting again, at a moment in it when one is given. */
export function openReplay(id: string, at?: number, kind?: string) {
  useGlossStore.setState({ view: "library", replay: { id, at, kind }, briefOpen: false });
}
/** Back to the meeting in progress, which went on underneath. */
export function showMeeting() {
  useGlossStore.setState({ view: "meeting" });
}

/** Opens the settings at one section ("ai", "privacy", …). */
export function openSettings(section?: string) {
  useGlossStore.setState({ settingsOpen: true, settingsSection: section ?? null, settingsIntent: null });
}
/** Opens the settings on the first step of adding an AI service. */
export function addService() {
  useGlossStore.setState({ settingsOpen: true, settingsSection: "ai", settingsIntent: "add-service" });
}
