import { cleanPresentation } from "./slide-cues.mjs";
import { isKnownScene, normalizeScene } from "./scenes.mjs";
import { normalizeSpeechUsage } from "./speech-usage.mjs";
import { cleanWithdrawn, mergeSpeechRow, retainedSpeech } from "./transcript-revision.mjs";
import { answerForMinutes, compactAnswer, preserveReferencedScreens } from "./answer-projection.mjs";
import { withoutCodeBlocks } from "./answer-format.mjs";
import { cleanSegmentIds } from "./meeting-format.mjs";

export const sessionLimits = { utterances: 3000, screens: 400, answers: 100, checkpoints: 300 };
export const rowKey = {
  utterances: u => JSON.stringify([u.at, u.en]),
  screens: s => s.n,
  answers: a => JSON.stringify([a.at, a.question]),
  checkpoints: c => c.from,
};
export const hasArchiveContent = s => !!(s.utterances?.length || s.screens?.some(c => c.status === "ready")
  || s.answers?.some(a => a.raw?.trim()) || s.checkpoints?.some(c => c.status === "ready" || c.raw?.trim()) || s.minutes?.data);

// Older tabs replace the entire card. Carry over only fields they don't know.
// A newer writer's explicit false must still win.
function keepMissing(old, row, fields) {
  let result = row;
  for (const key of fields) {
    if (row[key] === undefined && old[key] !== undefined) {
      if (result === row) result = { ...row };
      result[key] = old[key];
    }
  }
  return result;
}

function mergeAnswerRow(old, row) {
  return keepMissing(old, row, ["intent", "imageRequested", "imageAttached", "screenId"]);
}

function mergeScreenRow(old, row) {
  if (row.status === "pending" && old.status === "ready" && !old.summaryPending)
    return keepMissing(row, old, ["stored"]);
  return keepMissing(old, row, row.status === "ready" ? ["stored"] : ["stored", "summaryPending"]);
}

const rowMerge = { utterances: mergeSpeechRow, answers: mergeAnswerRow, screens: mergeScreenRow };

export function mergeArchivedAnswer(old, row) {
  return row.incomplete && !old.incomplete && typeof old.raw === "string" && old.raw.startsWith(row.raw)
    ? mergeAnswerRow(row, old) : mergeAnswerRow(old, row);
}

// Archived screens have no live status. An older checkpoint cannot replace a
// completed description with a reference to a still-pending capture.
export function mergeArchivedScreen(old, row) {
  return row.summaryPending && hasScreenSummary(old) ? old : row;
}

const str = (v, max) => typeof v === "string" ? v.slice(0, max) : "";

// Project after renumbering but before either archive filters the cards. Never
// copy raw picture data, OCR drafts or unrecognized provider response fields.
export function archiveCards(session) {
  const screens = preserveReferencedScreens((session.screens ?? []).filter(Boolean), session.answers ?? [])
    .filter(s => !s.repeatOf && Number.isInteger(s.n) && s.n > 0 && s.n <= 9999)
    .map(s => ({
      ...(s.id ? { id: str(s.id, 100) } : {}),
      at: s.at, n: s.n, title: str(s.title, 200), summary: str(s.summary),
      points: Array.isArray(s.points) ? s.points.filter(p => typeof p === "string") : [],
      ...(s.summaryPending ? { summaryPending: true } : s.ocr ? { ocr: str(s.ocr) } : {}),
    }));
  const answers = (session.answers ?? [])
    .filter(a => typeof a?.raw === "string" && a.raw.trim())
    .map(a => {
      const saved = compactAnswer({
        ...a,
        ...(a.id && { id: str(a.id, 100) }),
        question: str(a.question),
        ...(a.screenId && { screenId: str(a.screenId, 100) }),
        ...(a.screenLabel && { screenLabel: str(a.screenLabel, 200) }),
        sources: Array.isArray(a.sources) && a.sources.length ? a.sources.filter(source => typeof source?.title === "string")
          .map(source => ({ title: source.title, excerpt: str(source.excerpt), ...(source.docId ? { docId: str(source.docId, 100) } : {}),
            ...(Number.isInteger(source.offset) ? { offset: source.offset } : {}) })) : undefined,
        web: Array.isArray(a.web?.results) && a.web.results.length ? {
          query: str(a.web.query, 300),
          service: str(a.web.service, 40),
          results: a.web.results.filter(r => typeof r?.url === "string" && /^https?:\/\//.test(r.url))
            .slice(0, 5).map(r => ({ title: str(r.title, 200), url: str(r.url, 2000) })),
        } : undefined,
      });
      // These identify corrected speech and are separate from the model's sources.
      if (a.utteranceId) saved.utteranceId = str(a.utteranceId, 100);
      if (typeof a.sourceKey === "string") saved.sourceKey = str(a.sourceKey, 32);
      if (a.sourceSegments) saved.sourceSegments = cleanSegmentIds(a.sourceSegments);
      return saved;
    });
  return { screens, answers };
}

// Both live requests and archived jobs use the same filter. An archived job
// passes the projected array to the writer in memory. A JSON caller cannot
// supply this marker and bypass filtering, or add a second suggestion label.
const projected = Symbol("minutes");
export function minutesAnswers(answers) {
  if (!Array.isArray(answers)) return [];
  if (answers[projected]) return answers;
  const rows = answers.slice(-300).flatMap(answer => {
    const raw = answerForMinutes(answer);
    if (!raw || !Number.isFinite(answer.at)) return [];
    const question = withoutCodeBlocks(str(answer.question)).slice(0, 1000);
    return question ? [{ at: answer.at, question, raw: raw.slice(0, 1800) }] : [];
  });
  return Object.defineProperty(rows, projected, { value: true });
}

export function hasScreenSummary(screen) {
  return screen.status !== "pending" && !screen.summaryPending;
}

// Before Wave 2 the signature covered complete saved answer objects. Only
// verify that historical hash when needed. Never send these objects to a model.
export function legacyMinutesSignatureInput(source, answers) {
  return { ...source, answers: answers.filter(a => !a.sourceRevised && !a.incomplete) };
}

/** Match by stable ID. A legacy row without an ID can still acquire one on its next save. */
export function withEarlierRows(earlier, incoming, fallback, combine = (_, row) => row) {
  const rows = [...earlier];
  const ids = new Map(), legacy = new Map(), keys = new Map();
  function index(row, i) {
    if (row.id) ids.set(row.id, i);
    else legacy.set(fallback(row), i);
    keys.set(fallback(row), i);
  }
  rows.forEach(index);
  for (const row of incoming) {
    const key = fallback(row);
    const i = row.id ? ids.get(row.id) ?? legacy.get(key) : keys.get(key);
    if (i === undefined) { index(row, rows.length); rows.push(row); }
    else {
      const old = rows[i];
      rows[i] = combine(old, row);
      if (old.id && !rows[i].id) rows[i] = { ...rows[i], id: old.id };
      if (!old.id) legacy.delete(fallback(old));
      index(rows[i], i);
    }
  }
  return rows;
}

/** Objects in the live store are immutable: send only rows and metadata edited by this writer. */
export function sessionChanges(before, after) {
  const result = {};
  for (const [field, value] of Object.entries(after)) {
    if (field === "meetingId" || value === before[field]) continue;
    if (Object.hasOwn(rowKey, field)) {
      const unchanged = new Set(before[field] ?? []);
      const edited = value.filter(row => !unchanged.has(row));
      if (edited.length) result[field] = edited;
      if (value.length < sessionLimits[field] && before[field]?.length) {
        const ids = new Set(value.map(row => row.id));
        const removed = before[field].filter(row => row.id && !ids.has(row.id)).map(row => row.id);
        if (removed.length) (result.removed ??= {})[field] = removed;
      }
    } else if (field === "speakers") {
      const speakers = {};
      for (const id of new Set([...Object.keys(before.speakers ?? {}), ...Object.keys(value)]))
        if (value[id] !== before.speakers?.[id]) speakers[id] = value[id] ?? null;
      if (Object.keys(speakers).length) result.speakers = speakers;
    } else result[field] = value ?? null;
  }
  return result;
}

export function mergeSession(previous, changes, limited = true) {
  const next = { ...previous, ...changes };
  const withdrawn = cleanWithdrawn(previous.withdrawnUtteranceIds, changes.withdrawnUtteranceIds);
  if (withdrawn.length) next.withdrawnUtteranceIds = withdrawn;
  for (const [field, limit] of Object.entries(sessionLimits)) {
    const removed = new Set(changes.removed?.[field] ?? []);
    if (!Array.isArray(changes[field]) && !removed.size) continue;
    const prior = (previous[field] ?? []).filter(row => !removed.has(row.id));
    const rows = withEarlierRows(prior, changes[field] ?? [], rowKey[field], rowMerge[field]);
    const time = field === "checkpoints" ? "from" : "at";
    rows.sort(field === "answers" ? (a,b) => b.at - a.at : (a,b) => a[time] - b[time]);
    next[field] = !limited ? rows : field === "answers" ? rows.slice(0, limit) : rows.slice(-limit);
  }
  if (changes.speakers) {
    next.speakers = { ...previous.speakers, ...changes.speakers };
    for (const [id, speaker] of Object.entries(next.speakers)) if (!speaker) delete next.speakers[id];
  }
  if (withdrawn.length) next.utterances = retainedSpeech(next.utterances ?? [], withdrawn);
  return next;
}

export function openSession(previous, meetingId) {
  if (previous?.meetingId) return previous;
  if (typeof meetingId !== "string" || !/^[\w-]{6,64}$/.test(meetingId)) throw Error("无效的会议编号。");
  return { utterances: [], answers: [], ...previous, meetingId };
}

/** A reset names the meeting it replaces. Delayed writes from the old meeting cannot revive it. */
export function writeSession(previous, body) {
  const delta = body?.write;
  const id = body?.meetingId ?? previous?.meetingId;
  if (delta && (!id || (previous?.meetingId && previous.meetingId !== id && previous.meetingId !== delta.replaces)))
    return { session: previous, active: false };
  const same = id && previous?.meetingId === id;
  if (!same && previous?._retired?.includes(id)) return { session: previous, active: false };
  const writers = same ? previous._writers ?? {} : {};
  if (delta && (!/^[\w-]{1,100}$/.test(delta.writer) || !Number.isSafeInteger(delta.seq) || delta.seq < 1))
    throw Error("无效的会议记录版本。");
  if (delta && (writers[delta.writer] ?? 0) >= delta.seq) return { session: previous, active: true };
  const session = same && body.reset !== true ? mergeSession(previous, body, false) : body;
  if (!Array.isArray(session.utterances) || !Array.isArray(session.answers)) throw Error("会议记录格式不正确。");
  const overflow = Object.entries(sessionLimits).some(([field, limit]) => session[field]?.length > limit);
  return { active: true, overflow: overflow ? session : undefined, session: {
    meetingId: typeof id === "string" ? id.slice(0, 64) : undefined,
    utterances: retainedSpeech(session.utterances, cleanWithdrawn(session.withdrawnUtteranceIds)).slice(-3000),
    ...(session.withdrawnUtteranceIds?.length && { withdrawnUtteranceIds: cleanWithdrawn(session.withdrawnUtteranceIds) }),
    answers: session.answers.slice(0, 100),
    screens: Array.isArray(session.screens) ? session.screens.slice(-400) : [],
    checkpoints: Array.isArray(session.checkpoints) ? session.checkpoints.slice(-300) : [],
    speechUsage: normalizeSpeechUsage(session.speechUsage),
    speakers: session.speakers && typeof session.speakers === "object" && !Array.isArray(session.speakers) ? session.speakers : {},
    minutes: session.minutes && typeof session.minutes === "object" ? session.minutes : null,
    brief: session.brief && typeof session.brief === "object" ? session.brief : null,
    title: typeof session.title === "string" ? session.title.trim().slice(0, 200) || undefined : undefined,
    source: session.source, qaMode: session.qaMode,
    onlineMic: typeof session.onlineMic === "boolean" ? session.onlineMic : undefined,
    screenOn: session.screenOn === true, crop: session.crop && typeof session.crop === "object" ? session.crop : null,
    minutesTemplate: isKnownScene(session.minutesTemplate) ? normalizeScene(session.minutesTemplate) : undefined,
    presentation: cleanPresentation(session.presentation),
    ...(delta ? { _writers: { ...writers, [delta.writer]: delta.seq } } : same && previous._writers ? { _writers: writers } : {}),
    ...(same && previous._archive ? { _archive: previous._archive } : {}),
    ...(previous?.meetingId && (previous.meetingId !== id || previous._retired) ? {
      _retired: previous.meetingId === id ? previous._retired : [...(previous._retired ?? []), previous.meetingId].slice(-64),
    } : {}),
  } };
}

/** Unbounded archive rows include the submitted rolling window and anything already acknowledged to another tab. */
export function archiveInput(active, id, submitted, draftWrite) {
  if (!active || active.meetingId !== id) return submitted;
  // Current clients distinguish local edits from the stale rows fetched at startup.
  // Older clients still submit a complete outgoing snapshot, including unsynchronized edits.
  const updated = draftWrite ? writeSession(active, draftWrite) : undefined;
  const canonical = updated?.overflow ?? updated?.session ?? active;
  const [earlier, latest] = draftWrite === undefined ? [active, submitted] : [submitted, canonical];
  const result = { ...earlier, ...latest, speakers: { ...earlier.speakers, ...latest.speakers } };
  if (draftWrite !== undefined) result.speakers = canonical.speakers ?? {};
  for (const [field, key] of Object.entries(rowKey)) {
    result[field] = withEarlierRows(earlier[field] ?? [], latest[field] ?? [], key, rowMerge[field]);
    const time = field === "checkpoints" ? "from" : "at";
    result[field].sort(field === "answers" ? (a,b) => b.at - a.at : (a,b) => a[time] - b[time]);
  }
  const withdrawn = cleanWithdrawn(earlier.withdrawnUtteranceIds, latest.withdrawnUtteranceIds);
  if (withdrawn.length) {
    result.withdrawnUtteranceIds = withdrawn;
    result.utterances = retainedSpeech(result.utterances, withdrawn);
  }
  return result;
}

/** Different windows can both call their first capture Screen 1. Stable IDs own archive filenames. */
export function numberArchivedScreens(session, stored = []) {
  const cards = session.screens ?? [];
  const occupied = new Map(stored.map(s => [s.n, s]));
  const byId = new Map(stored.filter(s => s.id).map(s => [s.id, s.n]));
  const claimed = new Set(occupied.keys());
  for (const s of cards) if (s) claimed.add(s.n);
  let free = 1;
  const screens = cards.map(s => {
    if (!s?.id || !Number.isInteger(s.n) || s.n < 1) return s;
    let n = byId.get(s.id) ?? s.n;
    const archived = occupied.get(n);
    // Older releases stored only the number and capture time. A later capture cannot own that image.
    const sameLegacyCapture = archived && !archived.id && Number.isFinite(archived.at) && archived.at === s.at;
    if (!byId.has(s.id) && archived && archived.id !== s.id && !sameLegacyCapture) {
      while (claimed.has(free)) free++;
      n = free++;
    }
    claimed.add(n);
    byId.set(s.id,n);
    occupied.set(n,s);
    return n === s.n ? s : { ...s, n };
  });
  const answers = (session.answers ?? []).map(a => a?.screenId && byId.has(a.screenId)
    ? { ...a, screenN: byId.get(a.screenId) } : a);
  return { ...session, screens, answers };
}
