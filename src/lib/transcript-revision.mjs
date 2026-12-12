import { attributedName, attributedSpeaker } from "./meeting-format.mjs";

// A comparison key for local revision tracking. This is not an authentication
// token. Avoid storing a second copy of the transcript in every running note.
function fingerprint(value) {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ value.charCodeAt(i), 0x85ebca6b);
  }
  return (a >>> 0).toString(36) + "." + (b >>> 0).toString(36);
}

export const finalSpeech = row => typeof row?.en === "string" && !!row.en.trim() &&
  (!row.captionStatus || row.captionStatus === "final");

// A "closed" caption is already a sentence, but its exact wording can change.
// Only an explicit question may use it. Notes and minutes require final text.
export function questionSpeech(rows, automatic = false) {
  const speech = [];
  for (const row of rows) {
    if (finalSpeech(row)) speech.push(row);
    else if (!automatic && row.captionStatus === "closed" && row.en?.trim())
      speech.push({ ...row, en: "[Provisional transcript, awaiting confirmation] " + row.en });
  }
  return speech;
}

export function wordKey(text) {
  // Retain internal punctuation (3.5 / 35, can't / cant), case and negation.
  return (text ?? "").normalize("NFC").trim().replace(/\s+/gu, " ").replace(/[,.!?，。！？、…]+$/u, "").trimEnd();
}

export function sourceKey(row, speakers = {}) {
  return fingerprint(JSON.stringify([wordKey(row.en), row.speaker, attributedSpeaker(row), attributedName(row, speakers)]));
}

export function coverage(rows, speakers, from = -Infinity, to = Infinity) {
  const sources = [];
  for (const row of rows) {
    if (row.at < from || row.at > to || !finalSpeech(row)) continue;
    sources.push({ id: row.id || "", at: row.at, key: sourceKey(row, speakers) });
  }
  return sources;
}

export function sourceStamp(rows, speakers, to) {
  return fingerprint(JSON.stringify(coverage(rows, speakers, -Infinity, to)));
}

export function cleanCoverage(value) {
  if (!Array.isArray(value) || !value.length || value.length > 3000) return undefined;
  if (value.some(s => typeof s?.id !== "string" || s.id.length > 100 || !Number.isFinite(s.at) ||
    typeof s.key !== "string" || !/^[a-z0-9]{1,7}\.[a-z0-9]{1,7}$/.test(s.key))) return undefined;
  return value.map(({ id, at, key }) => ({ id, at, key }));
}

export function cleanWithdrawn(...lists) {
  const ids = new Set();
  for (const list of lists) if (Array.isArray(list)) {
    for (const id of list) if (typeof id === "string" && id.length && id.length <= 100) ids.add(id);
  }
  return [...ids].slice(-6000);
}

export function retainedSpeech(rows, withdrawn) {
  if (!withdrawn?.length) return rows;
  const retired = new Set(withdrawn);
  return rows.filter(row => !retired.has(row.id));
}

export function mergeSpeechRow(old, next) {
  if ((old.revision ?? 0) > (next.revision ?? 0) && old.en !== next.en) {
    if (next.speakerRef?.source !== "user") return old;
    return { ...old, spk: next.spk, speakerRef: next.speakerRef, speakerUncertain: next.speakerUncertain };
  }
  if (old.speakerRef?.source === "user" && next.speakerRef?.source !== "user")
    return { ...next, spk: old.spk, speakerRef: old.speakerRef, speakerUncertain: old.speakerUncertain };
  return next;
}

export function mergeSavedSpeech(old, incoming) {
  const next = mergeSpeechRow(old, incoming);
  return old.zh && !next.zh && old.en === next.en ? { ...next, zh: old.zh, draftZh: undefined } : next;
}

function aligns(note, sources, floor) {
  if (!Array.isArray(note.coverage)) return true;
  let index = 0;
  for (const old of note.coverage) {
    if (old.at < floor) continue; // Already rolled out of the live window.
    const expected = sources[index++];
    if (!expected || expected.id !== old.id || expected.at !== old.at || expected.key !== old.key) return false;
  }
  return index === sources.length;
}

// A merged source is relinked only if exactly one current row shares its audio
// segment. Ambiguous splits keep the original reference and require a new pick.
function adjustedAnswer(answer, byId, rows, withdrawn, speakers, floor) {
  if (!answer.utteranceId || !answer.sourceKey) return answer;
  let source = byId.get(answer.utteranceId);
  if (!source && !withdrawn.has(answer.utteranceId) && answer.at < floor) return answer;
  if (!source && Array.isArray(answer.sourceSegments) && answer.sourceSegments.length) {
    const matches = rows.filter(row => row.segmentIds?.some(id => answer.sourceSegments.includes(id)));
    if (matches.length === 1) source = matches[0];
  }
  const id = source?.id ?? answer.utteranceId;
  const changed = !source || sourceKey(source, speakers) !== answer.sourceKey;
  if (id === answer.utteranceId && (!changed || answer.sourceRevised)) return answer;
  return { ...answer, utteranceId: id, ...(changed && { sourceRevised: true }) };
}

/**
 * Re-evaluate only on source changes, never on a translation stream delta.
 * Archived and old unversioned notes retain their display text. A stale live
 * note retains its range and id so the next run can replace it in place.
 */
export function reconcileTranscript(state, archived = false) {
  const { utterances: rows, speakers = {}, checkpoints = [], answers = [] } = state;
  const floor = !archived && rows.length >= 3000 ? rows[0].at : -Infinity;
  const withdrawn = new Set(state.withdrawnUtteranceIds ?? []);
  const byId = new Map(rows.map(row => [row.id, row]));
  const nextAnswers = answers.map(answer => adjustedAnswer(answer, byId, rows, withdrawn, speakers, floor));
  const nextNotes = [];
  let changed = false;
  for (const note of checkpoints) {
    if (!Array.isArray(note.coverage) && !note.needsRefresh) {
      nextNotes.push(note);
      continue;
    }
    const current = coverage(rows, speakers, note.from, note.to);
    if (!note.needsRefresh && !note.coverage?.some(row => withdrawn.has(row.id)) && aligns(note, current, floor)) {
      nextNotes.push(note);
    } else if (archived || !current.length) {
      changed = true;
    } else if (note.needsRefresh) nextNotes.push(note);
    else {
      changed = true;
      nextNotes.push({ id: note.id, from: note.from, to: note.to, n: note.n, at: note.at,
        status: "skipped", trigger: note.trigger, needsRefresh: true, raw: "", title: "", points: [] });
    }
  }
  return {
    ...(changed && { checkpoints: nextNotes }),
    ...(nextAnswers.some((item, i) => item !== answers[i]) && { answers: nextAnswers }),
  };
}

export function liveNotes(state) {
  // Legacy notes from outside the rolling window remain useful. Within it,
  // prefer the actual speech when the older client never recorded provenance.
  return state.checkpoints.filter(note => note.status === "ready" && !note.needsRefresh &&
    (note.coverage?.length || !state.utterances.some(row => row.at >= note.from && row.at <= note.to && finalSpeech(row))))
    .map(({ from, to, title, points }) => ({ from, to, title, points }));
}

export function archiveNotes(state) {
  return state.checkpoints.filter(note => !note.incomplete && (note.coverage?.length ||
    !state.utterances.some(row => row.at >= note.from && row.at <= note.to && finalSpeech(row))));
}

/** @param {{withdrawnUtteranceIds?: string[]}} [previous] */
export function reviseArchive(meeting, previous) {
  const withdrawn = cleanWithdrawn(previous?.withdrawnUtteranceIds, meeting.withdrawnUtteranceIds);
  if (withdrawn.length) {
    meeting.withdrawnUtteranceIds = withdrawn;
    meeting.utterances = retainedSpeech(meeting.utterances, withdrawn);
  }
  Object.assign(meeting, reconcileTranscript(meeting, true));
  return meeting;
}
