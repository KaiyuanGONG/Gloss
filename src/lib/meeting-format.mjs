// Shared meeting.json format v3 helpers & lossless migration from v1/v2.

/** @typedef {import("./speech/contracts.ts").SpeakerRef} SpeakerRef */
/** @typedef {import("./speech/contracts.ts").TranslationState} TranslationState */

export const MEETING_FORMAT_VERSION = 3;
export const TRANSLATION_STATUSES = Object.freeze(["pending", "streaming", "final", "incomplete", "error"]);
export const SPEAKER_REF_SOURCES = Object.freeze(["engine", "embedding", "channel", "user"]);

// Keep a tentative cluster ID for corrections. A name assigned to that
// cluster does not prove that this particular line belongs to it. Older
// meetings without per-line references retain their existing attribution.
/** @returns {string | undefined} */
export function attributedSpeaker(line) {
  if (line?.speakerUncertain || (line?.speakerRef && line.speakerRef.confirmed !== true)) return undefined;
  return line?.spk || undefined;
}

/** @returns {string | undefined} */
export function attributedName(line, speakers) {
  const spk = attributedSpeaker(line);
  if (!spk) return undefined;
  const saved = speakers?.[spk] ?? speakers?.[line.speakerRef?.id];
  if (saved?.confirmed === false) return undefined;
  return saved?.name || (line.speakerRef?.confirmed ? line.speakerRef.name : undefined);
}

/** @param {unknown} value */
export function cleanSegmentIds(value) {
  if (!Array.isArray(value)) return undefined;
  const ids = value
    .filter((id) => typeof id === "string" && id.trim())
    .map((id) => id.trim().slice(0, 100))
    .slice(0, 64);
  return ids.length ? ids : undefined;
}

/**
 * Sanitize an optional SpeakerRef without inventing absent objects.
 * @param {unknown} value
 * @returns {SpeakerRef | undefined}
 */
export function cleanSpeakerRef(value) {
  if (!value || typeof value !== "object") return undefined;
  const ref = /** @type {Record<string, any>} */ (value);
  if (!SPEAKER_REF_SOURCES.includes(ref.source)) return undefined;
  const id = ref.id === null ? null : (typeof ref.id === "string" && ref.id.trim() ? ref.id.trim().slice(0, 40) : undefined);
  if (id === undefined) return undefined;
  /** @type {SpeakerRef} */
  const cleaned = {
    id,
    confirmed: typeof ref.confirmed === "boolean" ? ref.confirmed : false,
    source: /** @type {SpeakerRef["source"]} */ (ref.source),
  };
  if (typeof ref.name === "string" && ref.name.trim()) {
    cleaned.name = ref.name.trim().slice(0, 80);
  }
  if (Number.isFinite(ref.score)) {
    cleaned.score = ref.score;
  }
  return cleaned;
}

/**
 * Sanitize an optional v3 translation status.
 * @param {unknown} value
 * @returns {TranslationState["status"] | undefined}
 */
export function cleanTranslationStatus(value) {
  return TRANSLATION_STATUSES.includes(/** @type {string} */ (value))
    ? /** @type {TranslationState["status"]} */ (value)
    : undefined;
}

/**
 * True when a session or saved utterances contain v3 speech pipeline fields.
 * Pure v1/v2 records remain at format 2 unless migrated or written with v3 fields.
 * @param {any} session
 * @param {any[]} [utterances]
 */
export function hasFormat3Fields(session, utterances) {
  if (session?.format === MEETING_FORMAT_VERSION || session?.speechPipeline === "v2") return true;
  if (!Array.isArray(utterances)) return false;
  return utterances.some((u) =>
    Boolean(u && (
      (Array.isArray(u.segmentIds) && u.segmentIds.length > 0) ||
      u.speakerRef ||
      u.translationStatus
    )),
  );
}

/**
 * Normalize an utterance line in place of reading/saving, preserving legacy fields
 * and removing invalid optional v3 fields without inserting absent keys.
 * @param {any} line
 * @param {Record<string, { name?: string }>} [_speakers]
 */
export function normalizeSavedLine(line, _speakers = {}) {
  if (!line || typeof line !== "object") return line;
  const next = { ...line };
  const segmentIds = cleanSegmentIds(line.segmentIds);
  if (segmentIds) next.segmentIds = segmentIds;
  else delete next.segmentIds;
  const speakerRef = cleanSpeakerRef(line.speakerRef);
  if (speakerRef) next.speakerRef = speakerRef;
  else delete next.speakerRef;
  const translationStatus = cleanTranslationStatus(line.translationStatus);
  if (translationStatus) next.translationStatus = translationStatus;
  else delete next.translationStatus;
  return next;
}

function deriveLegacySpeakerRef(line, speakers) {
  const spk = typeof line.spk === "string" && /^[A-H]$/.test(line.spk) ? line.spk : null;
  if (spk) {
    const named = speakers?.[spk]?.name;
    return {
      id: spk,
      confirmed: line.speakerUncertain !== true,
      ...(typeof named === "string" && named.trim() ? { name: named.trim().slice(0, 80) } : {}),
      source: "embedding",
    };
  }
  if (line.speaker === "me") return { id: "me", confirmed: true, source: "channel" };
  if (line.speaker === "them") return { id: null, confirmed: false, source: "channel" };
  return undefined;
}

/**
 * Losslessly upgrade a legacy (format 1/2/unversioned) or v3 meeting record to format 3
 * without mutating the input object.
 * @template {Record<string, any>} T
 * @param {T} meeting
 * @returns {T & { format: 3 }}
 */
export function migrateMeetingRecord(meeting) {
  if (!meeting || typeof meeting !== "object") return meeting;
  const speakers = meeting.speakers && typeof meeting.speakers === "object" ? meeting.speakers : {};
  const utterances = Array.isArray(meeting.utterances)
    ? meeting.utterances.map((line) => {
        if (!line || typeof line !== "object") return line;
        const next = normalizeSavedLine(line, speakers);
        if (!next.speakerRef) {
          const derived = deriveLegacySpeakerRef(next, speakers);
          if (derived) next.speakerRef = derived;
        }
        if (!next.translationStatus) {
          if (next.zh) next.translationStatus = "final";
          else if (next.draftZh) next.translationStatus = "streaming";
        }
        return next;
      })
    : [];
  return {
    ...meeting,
    format: MEETING_FORMAT_VERSION,
    utterances,
  };
}
