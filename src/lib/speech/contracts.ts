// Gloss v1.2.0 — speech pipeline contracts (Track 0).
// Pure types plus a few constants. No runtime imports, so both `server/`
// (Node, via JSDoc `@typedef {import(...)}`) and `src/web-runtime/` (browser)
// can depend on it. Every Track codes against these names; changing one
// after Track 0 merges needs a PR that touches this file only, reviewed first.

export type SpeechPipeline = "v1" | "v2";
export type SttPlan = "auto" | "mai-hybrid" | "openai-only" | "chunked";

// ---------------------------------------------------------------- time ----
/** Milliseconds on the capture clock: performance.now() of the capture
 *  context, shared by every stage of one meeting. Never wall-clock. */
export type MonoMs = number;
/** Wall-clock epoch milliseconds (Date.now()), for storage and replay. */
export type WallMs = number;
export interface AudioSpan {
  start: MonoMs; // first sample of speech (after pre-roll trimming)
  end: MonoMs;   // last sample of speech
}

// ------------------------------------------------------------- capture ----
export type ChannelId = "mic" | "system";
export interface PcmFrame {
  channel: ChannelId;
  at: MonoMs;            // time of samples[0]
  sampleRate: 16000;     // capture is always resampled to 16 kHz mono
  samples: Int16Array;   // 20 ms = 320 samples
}

// ---------------------------------------------------------- speech gate ----
/** Output of the VAD (Silero ONNX; energy fallback). One per channel. */
export type GateEvent =
  | { type: "speech-start"; channel: ChannelId; at: MonoMs; prob: number }
  | { type: "speech-end"; channel: ChannelId; at: MonoMs; reason: "pause" | "soft-max" | "hard-max" | "flush" }
  | { type: "gate-health"; channel: ChannelId; vad: "silero" | "energy"; level: number };
export interface GatePolicy {
  onProb: number;
  offProb: number;
  minSilenceMs: number;      // ordinary end of utterance (500 ms)
  softMaxMs: number;         // after this, a softPauseMs pause ends the segment (12_000 ms)
  softPauseMs: number;
  hardMaxMs: number;         // cut at the least-voiced 32 ms frame of the last 4 s (20_000 ms)
  preRollMs: number;
  postRollMs: number;
}

// -------------------------------------------------------------- engines ----
export type EngineKind = "streaming" | "chunked" | "local";
export interface EngineCaps {
  kind: EngineKind;
  partials: boolean;           // emits revisable text before the segment ends
  wordTimes: boolean;
  diarization: boolean;        // engine returns speaker labels itself
  languageHints: "none" | "single" | "ordered-list";
  keywords: number;            // max bias terms accepted (0 = none)
  maxSessionMs?: number;       // e.g. Gemini Live 600_000: engine must resume
  billing: "audio-seconds-sent" | "session-duration" | "tokens";
}
/** What every engine emits. Partial text for a segment may be replaced any
 *  number of times; a final replaces it once and is never revised by the
 *  same engine (a refine pass emits a new revision with source "refine").
 *  `stableChars`: text.slice(0, stableChars) will not change in this engine's
 *  later partials (append-only streams such as OpenAI Realtime deltas:
 *  text.length; engines with revisable tokens: the length of their final
 *  tokens; 0 if unknown). The assembler closes sentences only inside it. */
export type EngineEvent =
  | { type: "partial"; segmentId: string; text: string; span: AudioSpan; rev: number; stableChars: number }
  | { type: "final"; segmentId: string; text: string; span: AudioSpan; rev: number;
      language?: string; words?: WordTiming[]; speaker?: EngineSpeaker; source: "stream" | "chunk" | "refine" | "local";
      confidence?: number }
  | { type: "engine-error"; segmentId?: string; error: SpeechError; reconnecting?: boolean; span?: AudioSpan; pause?: boolean; overflow?: boolean }
  | { type: "engine-wait"; segmentId: string; error: SpeechError; span: AudioSpan; waitMs: number }
  | { type: "engine-gap"; segmentId: string; span: AudioSpan }
  | { type: "usage"; audioMsSent: number; wireAudioMsSent?: number; requests: number; costUsd?: number };
export interface WordTiming { w: string; start: MonoMs; end: MonoMs; speaker?: string; lang?: string }
/** Engine-side speaker label: only meaningful within one engine session. */
export interface EngineSpeaker { label: string; sessionId: string }

export interface SpeechEngine {
  readonly id: string;              // "openai:gpt-live-transcribe", "or:microsoft/mai-transcribe-2.5", …
  readonly caps: EngineCaps;
  start(config: EngineConfig, emit: (e: EngineEvent) => void): Promise<void>;
  /** Streaming engines receive every speech frame; chunked engines only the
   *  frames between speech-start and speech-end. */
  push(frame: PcmFrame): void;
  gate(event: GateEvent): void;
  stop(reason: "user" | "budget" | "error"): Promise<void>;
}
export type SpeechEngineFactory = () => SpeechEngine;

export interface EngineConfig {
  meetingId: string;
  /** Request a new metered session at a live connection deadline, including in dual mode. */
  renewSession?: boolean;
  /** Queue a bounded number of finals during a temporary service cooldown. */
  deferOnRateLimit?: boolean;
  /** Shared by paired engines for one capture only. Never replaces the meeting ID on the wire. */
  captureId?: string;
  channel: ChannelId;
  /** Ordered by expected share of speech, dominant first. Never ["en","fr"]
   *  for a French-led meeting: gpt-transcribe answers in the first language. */
  languages: string[];
  keywords: string[];               // glossary terms; never people's names by default
  context?: string;                 // one-line topic, <= 400 chars
  credentials: EngineCredentials;
}
export type EngineCredentials =
  | { mode: "server-proxy" }                                   // desktop: local Node holds the key
  | { mode: "ephemeral"; token: string; expiresAt: WallMs }    // web + trial: minted by a backend
  | { mode: "byok-browser"; key: string };                     // web, user's own key, never persisted server-side

// --------------------------------------------------------- transcript ----
/** One speech segment as the gate cut it; the unit of STT and speaker id. */
export interface SpeechSegment {
  id: string;                       // `${captureId ?? meetingId}:${channel}:${seq}`
  channel: ChannelId;
  span: AudioSpan;
  wall: { start: WallMs; end: WallMs };
  text: string;                     // latest final text ("" until final)
  rev: number;
  source: "stream" | "chunk" | "refine" | "local";
  language?: string;
  speakerRef: SpeakerRef;
}
/** A caption row: one sentence (or a sentence still being spoken). Rows are
 *  built from segments by the sentence assembler, never 1:1 with segments.
 *  partial: still being spoken, never translated.
 *  closed:  a whole sentence inside the stable prefix of streaming text;
 *           triggers UI subtitle translation only (keeps latency at
 *           "sentence end + ~1 s" even when the gate segment runs 12 s).
 *  final:   text from the chunk/refine pass (or a closed row the refine left
 *           unchanged); downstream consumers (TTS, auto-answer, checkpoints,
 *           minutes) must only consume `final` rows. */
export interface CaptionRow {
  id: string;
  segmentIds: string[];             // a sentence may span segments, a segment may hold several sentences
  text: string;
  status: "partial" | "closed" | "final";
  textSource: "stream" | "chunk" | "refine" | "local";
  span: AudioSpan;
  wall: { start: WallMs; end: WallMs };
  speakerRef: SpeakerRef;
  translation?: TranslationState;
}

// ------------------------------------------------------------ speakers ----
export interface SpeakerRef {
  /** Meeting-scoped id ("S1", "S2", …), stable across relabels. */
  id: string | null;
  /** false until the user confirmed a name or the cluster passed the
   *  confidence bar. Downstream prompts never see unconfirmed ids. */
  confirmed: boolean;
  name?: string;
  source: "engine" | "embedding" | "channel" | "user";
  score?: number;                   // cosine similarity to the centroid
}
export interface SpeakerRelabel {
  from: string; to: string; segmentIds: string[];
  reason: "merge" | "offline-recluster" | "user";
  speakerRef?: SpeakerRef;
}

// ---------------------------------------------------------- translation ----
/** Sent when a row becomes `closed`, and again only for sentences whose
 *  refined text differs materially from the text already translated. */
export interface TranslationRequest {
  rowId: string;
  sentences: string[];              // whole sentences only, never a fragment; translated as an aligned array
  source: string; target: string;
  context: string[];                // up to 2 previous sentences, quoted data only
  glossary: { term: string; translation?: string }[];
  /** One sentence only. The cumulative display text is transient. Empty clears it. */
  onProgress?: (text: string) => void;
  // There is deliberately no previous/draft translation field (see report §3).
}
export interface TranslationState {
  status: "pending" | "streaming" | "final" | "incomplete" | "error";
  sourceText: string;               // the exact source the translation was made from
  text: string;
  perSentence: { source: string; target: string; cached: boolean }[];
  model?: string; firstTokenMs?: number; totalMs?: number;
  guard?: {
    ratio: number;                            // target chars / source words (zh)
    retried: boolean;
    reason?: "empty" | "truncated" | "runaway";  // cause of the initial quality failure
  };
}

// --------------------------------------------------------------- budget ----
export interface UsageLimits {
  maxUploadRatio: number;       // audio seconds sent ÷ wall seconds heard, rolling 5 min (default 1.3 / 2.3 dual)
  maxRequestsPerMin: number;
  maxBacklogSegments: number;
  maxReconnectsPer10Min: number;
  maxMeetingCostUsd?: number;   // per edition / trial tier
}
export type GovernorAction = "ok" | "drop-previews" | "degrade-engine" | "pause-capture";

export interface SpeechBusEvents {
  gate: GateEvent;
  engine: EngineEvent;
  speakerRelabel: SpeakerRelabel;
  governor: GovernorAction;
  caption: CaptionRow;
}

// --------------------------------------------------------------- errors ----
export interface SpeechError {
  kind: "auth" | "quota" | "config" | "rate" | "network" | "protocol" | "unsupported-param" | "timeout" | "server";
  sessionLimit?: boolean;
  paused?: boolean;
  retryAfterMs?: number;
  retryable: boolean;
  status?: number;
  vendor?: string;
  message: string;               // safe for the operator log, no audio or keys
}
