import { archiveInput, hasArchiveContent, numberArchivedScreens, rowKey, withEarlierRows, writeSession } from "../lib/session-merge.mjs";
import { parseCheckpoint } from "../lib/checkpoints.mjs";
import { archiveNotes, cleanCoverage, cleanWithdrawn, finalSpeech, mergeSavedSpeech, retainedSpeech, reviseArchive } from "../lib/transcript-revision.mjs";
import type { SavedMeeting, SavedLine, SearchHit } from "../lib/history.ts";
import { outdatedMinutes, screenSearchExcerpt, screensDocument } from "../lib/meeting-markdown.mjs";
import { displayMinutes, ownerLabel, speakerText } from "../lib/minutes.mjs";
import { screensToKeep } from "../lib/screen-keep.mjs";
import { AUDIO_FILE, MAX_AUDIO_FILES, audioBaseType, audioFileName, cleanAudio, prepareAudioOnlyMeeting } from "../lib/audio-timeline.mjs";
import { normalizeSpeechUsage } from "../lib/speech-usage.mjs";
import {
  MEETING_FORMAT_VERSION,
  attributedName,
  attributedSpeaker,
  cleanSegmentIds,
  cleanSpeakerRef,
  cleanTranslationStatus,
  hasFormat3Fields,
  normalizeSavedLine,
} from "../lib/meeting-format.mjs";
import type { Session } from "../lib/store.ts";
import { liveScreenKey, savedAudioKey, savedScreenKey } from "./assets.ts";
import type { WebDocuments } from "./documents.ts";
import { apiError, errorBody, json } from "./http.ts";
import type { WebStorage } from "./storage.ts";
import type { createAiRoutes } from "./ai-routes.ts";

type Ui = "zh" | "en";
type Snapshot = Partial<Session> & { scene?: string; targetLang?: string; meetingLang?: string; format?: number; speechPipeline?: string };
type ArchiveBody = { id?: string; session?: Snapshot; draftWrite?: unknown; saveScreens?: boolean; checkpointOnly?: boolean; allowEmpty?: boolean; audioStartAt?: number };
export type BrowserMeeting = SavedMeeting & {
  archiveLang: Ui;
  screensOptOut?: boolean;
  targetLang?: string;
  meetingLang?: string;
  brief?: Snapshot["brief"];
  documents: { id: string; name: string; text: string }[];
  minutesPending?: string;
  minutesSource?: string;
  minutesOutdated?: boolean;
  minutesFailure?: string;
};
export type HistoryHit = SearchHit & { who: string; score: number };
type Ai = Pick<ReturnType<typeof createAiRoutes>, "writeMinutes" | "writeMinutesEmail">;
type HitOptions = { limit?: number; meetingId?: string; includeCurrent?: boolean; ui?: Ui };

const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{6,64}$/.test(id);
const trim = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const list = <T>(value: T[] | undefined): T[] => Array.isArray(value) ? value : [];
const strings = (value: unknown, max = 60) => Array.isArray(value) ? value.filter((s): s is string => typeof s === "string").slice(0, max) : [];

// Older archives predate screens, participants and document attachments.
// Keep list/search cheap: normalize individual lines only when opening a meeting.
function complete(m: BrowserMeeting): BrowserMeeting {
  const startedAt = Number.isFinite(m.startedAt) ? m.startedAt : 0;
  return reviseArchive({
    ...m,
    title: trim(m.title, 200) || (m.archiveLang === "en" ? "Meeting" : "会议"),
    startedAt, endedAt: Number.isFinite(m.endedAt) ? m.endedAt : startedAt,
    utterances: list(m.utterances), screens: list(m.screens), answers: list(m.answers),
    checkpoints: list(m.checkpoints), documents: list(m.documents), returns: list(m.returns),
    speakers: m.speakers && typeof m.speakers === "object" ? m.speakers : {},
    minutes: m.minutes && typeof m.minutes === "object" ? m.minutes : null,
    audio: cleanAudio(m.audio),
  });
}

function compact(s: Snapshot, id: string, ui: Ui): BrowserMeeting {
  const withdrawn = cleanWithdrawn(s.withdrawnUtteranceIds);
  const utterances = (retainedSpeech(list(s.utterances), withdrawn) as Session["utterances"])
    .filter((u) => u && typeof u.en === "string" && Number.isFinite(u.at))
    .map((u): SavedLine => {
      const { status, zh, segmentIds: rawSegs, speakerRef: rawSpeakerRef, translationStatus: rawTrStatus, ...rest } = u;
      const segmentIds = cleanSegmentIds(rawSegs);
      const speakerRef = cleanSpeakerRef(rawSpeakerRef);
      const translationStatus = cleanTranslationStatus(rawTrStatus ?? (status === "incomplete" ? "incomplete" : undefined));
      return {
        ...rest,
        ...(status === "translating" ? { draftZh: zh } : { zh }),
        ...(segmentIds ? { segmentIds } : {}),
        ...(speakerRef ? { speakerRef } : {}),
        ...(translationStatus ? { translationStatus } : {}),
      };
    });
  const cards = list(s.screens).filter((card) =>
    card?.status === "ready" && Number.isInteger(card.n) && card.n > 0 && card.n < 10000);
  const screens = cards.filter((card) => !card.repeatOf).map((card) => ({
    id: card.id, at: card.at, n: card.n, title: trim(card.title, 200), summary: trim(card.summary, 8000),
    points: strings(card.points), ocr: card.ocr,
  }));
  const byId = new Map(cards.map((card) => [card.id, card.n]));
  const returns = cards.flatMap((card) => {
    const n = card.repeatOf ? byId.get(card.repeatOf) : undefined;
    return n === undefined ? [] : [{ at: card.at, n }];
  });
  const checkpoints = list(s.checkpoints).filter((c) => c && (c.status === "ready" || c.raw?.trim())).map((c) => {
    const draft = c.status === "ready" ? undefined : parseCheckpoint(c.raw);
    return {
      id: c.id, from: c.from, to: c.to, title: trim(c.title || draft?.title, 200),
      ...(c.coverage && { coverage: cleanCoverage(c.coverage) }),
      points: strings(c.points?.length ? c.points : draft?.points),
      ...(draft ? { incomplete: true, draft: c.raw } : {}),
    };
  });
  const answers = list(s.answers).filter((a) => typeof a?.raw === "string" && a.raw.trim()).map((a) => ({
    ...a, question: trim(a.question, 3000), incomplete: a.status !== "ready",
  }));
  const times = [...utterances.map((u) => u.at), ...screens.map((c) => c.at), ...answers.map((a) => a.at),
    ...checkpoints.flatMap((c) => [c.from, c.to])].filter(Number.isFinite);
  const minutes = s.minutes?.data ?? null;
  const firstFinal = utterances.find(finalSpeech);
  return {
    id, format: hasFormat3Fields(s, utterances) ? MEETING_FORMAT_VERSION : 2, scene: trim(s.scene, 24) || undefined, archiveLang: ui,
    title: trim(s.title, 200) || (!outdatedMinutes(s) && minutes?.title) || checkpoints[0]?.title || screens[0]?.title ||
      firstFinal?.zh?.slice(0, 40) || firstFinal?.en.slice(0, 60) || answers[0]?.question.slice(0, 60) || (ui === "en" ? "Meeting" : "会议"),
    startedAt: times.length ? Math.min(...times) : Date.now(),
    endedAt: times.length ? Math.max(...times) : Date.now(),
    utterances, screens, answers, checkpoints, returns, minutes,
    ...(s.minutes?.sourceStamp && { minutesStamp: s.minutes.sourceStamp }),
    ...(withdrawn.length && { withdrawnUtteranceIds: withdrawn }),
    minutesCoveredTo: s.minutes?.coveredTo, minutesTemplate: s.minutesTemplate,
    meetingLang: s.meetingLang, targetLang: s.targetLang, brief: s.brief,
    speakers: s.speakers && typeof s.speakers === "object" ? s.speakers : {},
    documents: [], speechUsage: normalizeSpeechUsage(s.speechUsage),
  };
}

function mergeRows<T>(
  earlier: T[], later: T[], key: (row: T) => string | number,
  combine: (old: T, next: T) => T = (_, next) => next,
) {
  return withEarlierRows(earlier, later, key, combine) as T[];
}

function mergeMeeting(previous: BrowserMeeting, next: BrowserMeeting) {
  next.utterances = mergeRows(previous.utterances, next.utterances, rowKey.utterances, mergeSavedSpeech).sort((a, b) => a.at - b.at);
  next.format = hasFormat3Fields(next, next.utterances) || previous.format === MEETING_FORMAT_VERSION
    ? MEETING_FORMAT_VERSION
    : Math.max(previous.format ?? 2, next.format ?? 2);
  next.screens = mergeRows(previous.screens, next.screens, rowKey.screens,
    (old, row) => ({ ...row, image: old.image, imageOf: old.imageOf })).sort((a, b) => a.n - b.n);
  next.answers = mergeRows(previous.answers, next.answers, rowKey.answers,
    (old, row) => row.incomplete && !old.incomplete && old.raw.startsWith(row.raw) ? old : row).sort((a, b) => b.at - a.at);
  next.checkpoints = mergeRows(previous.checkpoints, next.checkpoints, rowKey.checkpoints).sort((a, b) => a.from - b.from);
  next.returns = mergeRows(previous.returns ?? [], next.returns ?? [], (s) => JSON.stringify([s.at, s.n])).sort((a, b) => a.at - b.at);
  next.startedAt = Math.min(previous.startedAt, next.startedAt);
  next.endedAt = Math.max(previous.endedAt, next.endedAt);
  next.speakers = { ...previous.speakers, ...next.speakers };
  next.documents = previous.documents;
  if (previous.minutes && (!next.minutes || (previous.minutesCoveredTo ?? 0) > (next.minutesCoveredTo ?? 0))) {
    next.minutes = previous.minutes;
    next.minutesCoveredTo = previous.minutesCoveredTo;
    next.minutesSource = previous.minutesSource;
    next.minutesStamp = previous.minutesStamp;
  }
  next.minutesPending = previous.minutesPending;
  // A recording saved before stays with the meeting when it is saved again.
  const audio = cleanAudio(previous.audio);
  if (audio) next.audio = audio;
}

function summary(m: BrowserMeeting) {
  const minutes = outdatedMinutes(m) ? null : m.minutes;
  return {
    id: m.id, title: m.title, startedAt: m.startedAt, endedAt: m.endedAt,
    scene: m.scene, lines: m.utterances.length, screens: m.screens.length,
    images: m.screens.filter((s) => s.image).length, answers: m.answers.length,
    documents: m.documents.length, hasMinutes: !!minutes,
    ...(m.audio ? { audioSec: Math.round(m.audio.durationSec) } : {}),
    participants: Object.values(m.speakers).map((s) => s?.name).filter(Boolean),
    summary: speakerText(minutes?.summary?.[0] ?? m.checkpoints[0]?.title ?? "", m.speakers, m.archiveLang),
    folder: "",
  };
}

function passages(m: BrowserMeeting) {
  type Passage = Pick<HistoryHit, "kind" | "at" | "n" | "speaker" | "spk" | "name" | "who" | "text" | "translation"> & { extra?: string };
  const out: Passage[] = [];
  for (const u of m.utterances) {
    if (!finalSpeech(u)) continue;
    const spk = attributedSpeaker(u);
    const name = attributedName(u, m.speakers);
    const who = u.speaker === "me" ? "ME" : name || (spk ? `THEM-${spk}` : "THEM");
    out.push({ kind: "speech", at: u.at, who, name, speaker: u.speaker, spk, text: u.en, translation: u.translatedWithNext ? undefined : u.zh });
  }
  for (const s of m.screens) out.push({
    kind: "screen", at: s.at, who: `Screen ${s.n}`, n: s.n, extra: s.ocr,
    text: [s.title, s.summary, ...list(s.points)].filter(Boolean).join(" · ") || s.ocr || "",
  });
  for (const c of m.checkpoints) out.push({
    kind: "note", at: c.from, who: "Checkpoint", text: speakerText([c.title, ...list(c.points)].join(" · "), m.speakers, m.archiveLang),
  });
  const minutes = m.minutes && !outdatedMinutes(m) ? displayMinutes(m.minutes, m.speakers, m.archiveLang) : null;
  for (const text of minutes?.summary ?? []) out.push({ kind: "note", at: m.endedAt, who: "Minutes", text });
  for (const text of minutes?.decisions ?? []) out.push({ kind: "decision", at: m.endedAt, who: "Decision", text });
  for (const action of minutes?.actions ?? []) out.push({
    kind: "action", at: m.endedAt, who: "Action", text: [ownerLabel(action.owner, m.archiveLang, m.speakers), action.task, action.due || action.dueText].filter(Boolean).join(" · "),
  });
  for (const text of minutes?.open ?? []) out.push({ kind: "open", at: m.endedAt, who: "Open", text });
  return out;
}

const stop = new Set("the and are was were for with from this that what which how when why does have has can could would will should about please tell me you your our they their into un une des les dans avec sur pour que qui est ses son ces aux les par".split(" "));
function tokenize(value: string) {
  return (value.normalize("NFKD").toLowerCase().replace(/\p{Mark}+/gu, "").match(/\p{Script=Han}+|[\p{Letter}\p{Number}]+/gu) ?? [])
    .flatMap((word) => /^\p{Script=Han}/u.test(word) && word.length > 1
      ? Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2))
      : [word.length > 4 ? word.replace(/(?:ing|ed|s)$/, "") : word])
    .filter((word) => (word.length > 1 || /^\p{Script=Han}/u.test(word)) && !stop.has(word));
}

function minutesInput(m: BrowserMeeting) {
  const entries = [
    ...m.utterances.filter(finalSpeech).map((u) => ({ at: u.at, kind: "speech", who: u.speaker, spk: attributedSpeaker(u), text: u.en })),
    ...m.screens.map((s) => ({ at: s.at, kind: "screen", n: s.n, text: [s.title, s.summary, ...list(s.points), s.ocr].filter(Boolean).join("\n") })),
  ].sort((a, b) => a.at - b.at);
  return {
    entries, notes: archiveNotes(m), answers: m.answers.filter(a => !a.sourceRevised && !a.incomplete), template: m.minutesTemplate || m.scene,
    participants: Object.entries(m.speakers).filter(([, p]) => p?.name && !("confirmed" in p && p.confirmed === false))
      .map(([id, p]) => ({ id, name: p.name })),
  };
}

async function signature(source: ReturnType<typeof minutesInput>) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(source)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Run WebCrypto after reading, never while an IndexedDB transaction is active.
async function verifyMinutes(m: BrowserMeeting) {
  if (m.minutes && m.minutesSource && m.minutesSource !== await signature(minutesInput(m))) m.minutesOutdated = true;
  else delete m.minutesOutdated;
  return m;
}

function minutesConfig(m: BrowserMeeting) {
  return {
    ...(m.scene ? { scene: m.scene } : {}),
    ...(m.meetingLang ?? m.utterances[0]?.lang ? { meetingLang: m.meetingLang ?? m.utterances[0]?.lang } : {}),
    ...(m.targetLang ?? m.utterances[0]?.tl ? { targetLang: m.targetLang ?? m.utterances[0]?.tl } : {}),
  };
}

export function createMeetings(db: WebStorage, documents: WebDocuments) {
  const jobs = new Map<string, string>();
  const allMeetings = async () => Promise.all((await db.all<BrowserMeeting>("meetings")).map(m => verifyMinutes(complete(m))));
  const missing = () => apiError("这场会议不存在。 / Meeting not found.", 404);
  async function requireMeeting(id: string) {
    const meeting = await db.get<BrowserMeeting>("meetings", id);
    if (!meeting) throw missing();
    const saved = complete(meeting);
    saved.utterances = saved.utterances.map((line) => normalizeSavedLine(line, saved.speakers));
    return verifyMinutes(saved);
  }

  async function historyHits(query: string, { limit = 20, meetingId, includeCurrent = false, ui = "zh" }: HitOptions = {}): Promise<HistoryHit[]> {
    const terms = [...new Set(tokenize(query.slice(0, 2000)))];
    if (!terms.length) return [];
    const meetings: (BrowserMeeting & { current?: boolean })[] = meetingId ? [await requireMeeting(meetingId)] : await allMeetings();
    if (includeCurrent && !meetingId) {
      const active = await db.get<Snapshot>("session", "active");
      if (active && hasArchiveContent(active)) {
        const index = meetings.findIndex((m) => m.id === active.meetingId);
        const prior = index < 0 ? undefined : meetings.splice(index, 1)[0];
        const current = compact(numberArchivedScreens(active, prior?.screens), active.meetingId || "current_meeting", ui);
        if (prior) mergeMeeting(prior, current);
        await verifyMinutes(reviseArchive(current, prior));
        meetings.unshift({ ...current, current: true });
      }
    }
    return meetings.flatMap((m) => {
      // Older clients could copy the first partial or a stale minutes title
      // into the meeting title. Do not match every passage on that fallback.
      const first = m.utterances[0];
      const draftTitle = first && !finalSpeech(first) && [first.en?.slice(0, 60), first.zh?.slice(0, 40)].includes(m.title);
      const title = draftTitle || (m.title === m.minutes?.title && outdatedMinutes(m)) ? "" : m.title;
      return passages(m).flatMap(({ extra, ...p }) => {
        const words = new Set(tokenize(`${p.text} ${p.translation ?? ""} ${extra ?? ""} ${title}`));
        const matched = terms.filter((term) => words.has(term)).length;
        if (!matched) return [];
        const score = matched * (p.kind === "speech" ? 1 : 1.15);
        return [{
          ...p, text: p.kind === "screen" ? screenSearchExcerpt(p.text, extra, terms, tokenize) : p.text,
          score, meetingId: m.id, meetingTitle: m.title, startedAt: m.startedAt,
          ...(m.current ? { current: true } : {}),
          time: new Date(p.at).toLocaleTimeString("en-GB", { hour12: false }),
        }];
      });
    }).sort((a, b) => b.score - a.score || b.startedAt - a.startedAt).slice(0, limit);
  }

  async function archiveInTransaction(tx: WebStorage, body: ArchiveBody, ui: Ui, mergeActive = true) {
    const { id } = body;
    if (!validId(id)) throw apiError("无效的会议编号。 / Invalid meeting ID.");
    const active = mergeActive ? await tx.get<Snapshot>("session", "active") : undefined;
    const existing = await tx.get<BrowserMeeting>("meetings", id);
    const prior = existing && complete(existing);
    const snapshot = archiveInput(active, id, body.session ?? {}, body.draftWrite);
    const audioStartAt = body.checkpointOnly ? undefined : body.audioStartAt;
    if (body.allowEmpty && !Number.isFinite(audioStartAt) && !hasArchiveContent(snapshot)) {
      if (active?.meetingId === id && !body.checkpointOnly)
        await tx.put("session", "active", { ...active, _archive: { ui, saveScreens: !!body.saveScreens, waiting: true } });
      return { id, empty: true };
    }
    const session: Snapshot = numberArchivedScreens(snapshot, prior?.screens);
    const meeting = compact(session, id, ui);
    if (!meeting.utterances.length && !meeting.screens.length && !meeting.answers.length && !meeting.checkpoints.length && !meeting.minutes
      && !prepareAudioOnlyMeeting(meeting, audioStartAt, ui))
      throw apiError("这场会议没有内容。 / This meeting is empty.");
    if (prior) mergeMeeting(prior, meeting);
    reviseArchive(meeting, prior);
    if (prior?.minutesSource && meeting.minutesSource === prior.minutesSource &&
        (prior.minutesOutdated || JSON.stringify(minutesInput(meeting)) !== JSON.stringify(minutesInput(prior))))
      meeting.minutesOutdated = true;
    // A delayed checkpoint from a tab still using the old preference cannot
    // restore pictures after the final save. A new explicit save can opt in.
    if (body.checkpointOnly || typeof body.saveScreens !== "boolean") {
      if (prior?.screensOptOut) meeting.screensOptOut = true;
    } else if (!body.saveScreens) meeting.screensOptOut = true;
    const docs = (await tx.all<{ id: string; name: string; text: string; scope?: string; meetingId?: string }>("documents"))
      .filter((d) => d.scope === "meeting" && (!d.meetingId || d.meetingId === id));
    meeting.documents = mergeRows(meeting.documents, docs.map(({ id, name, text }) => ({ id, name, text })), (d) => d.id);
    if (body.saveScreens === false && !body.checkpointOnly) {
      // Only a final, explicit opt-out supersedes an earlier checkpoint. The
      // meeting's recording and other meetings' images share this object store.
      for (const screen of meeting.screens) {
        if (screen.image && /^screens\/\d{3,5}\.jpg$/.test(screen.image))
          await tx.delete("screens", savedScreenKey(id, screen.image));
        delete screen.image;
        delete screen.imageOf;
      }
    } else if (body.saveScreens === true && !meeting.screensOptOut) {
      const cards = list(session.screens).filter((s) => s && typeof s.id === "string");
      const { keep, replacedBy } = screensToKeep(cards);
      const cardsById = new Map(cards.map((s) => [s.id, s.n]));
      const savedByNumber = new Map(meeting.screens.map((s) => [s.n, s]));
      for (const screenId of keep) {
        const target = savedByNumber.get(cardsById.get(screenId) ?? 0);
        const image = target && await tx.get<Blob>("screens", liveScreenKey(screenId));
        if (!target || !image) continue;
        target.image = `screens/${String(target.n).padStart(3, "0")}.jpg`;
        delete target.imageOf;
        await tx.put("screens", savedScreenKey(id, target.image), image);
      }
      for (const [from, to] of Object.entries(replacedBy)) {
        const previous = savedByNumber.get(cardsById.get(from) ?? 0);
        const replacement = savedByNumber.get(cardsById.get(to) ?? 0);
        if (!previous || !replacement?.image || previous.n === replacement.n) continue;
        if (previous.image) await tx.delete("screens", savedScreenKey(id, previous.image));
        delete previous.image;
        previous.imageOf = replacement.n;
      }
    }
    if (body.checkpointOnly !== true) {
      await documents.dropMeeting(id, tx);
      if (active?.meetingId === id) {
        const canonical = body.draftWrite ? writeSession(active, body.draftWrite).session : active;
        // Archival renumbering belongs only to the library. Keep live capture numbers intact.
        const saved = writeSession(canonical, { ...snapshot, meetingId: id, reset: true }).session;
        await tx.put("session", "active", { ...saved, _archive: { ui, saveScreens: !!body.saveScreens,
          scene: snapshot.scene, meetingLang: snapshot.meetingLang, targetLang: snapshot.targetLang } });
      }
    }
    await tx.put("meetings", id, meeting);
    return { ...summary(meeting), failedScreens: 0 };
  }

  async function minutesStatus(m: BrowserMeeting) {
    if (jobs.has(m.id)) return { state: "pending" };
    if (m.minutesPending) return { state: "error", reason: "interrupted" };
    if (m.minutesFailure) return { state: "error", reason: m.minutesFailure };
    if (m.minutes && (m.minutesSource || m.minutesStamp)) return { state: outdatedMinutes(m) ? "idle" : "ready" };
    return { state: m.minutes && (!m.minutesCoveredTo || m.minutesCoveredTo >= m.endedAt) ? "ready" : "idle" };
  }

  async function queueMinutes(m: BrowserMeeting, ai: Ai, ui: Ui) {
    const status = await minutesStatus(m);
    if (status.state === "ready" || jobs.has(m.id)) return status.state === "ready" ? status : { state: "pending" };
    const input = minutesInput(m);
    if (input.entries.length < 2 && !input.notes.length && !input.answers.length && !input.entries.some((e) => e.kind === "screen"))
      throw apiError("会议内容太少，还不能整理。 / There is too little content to write minutes.");
    const token = crypto.randomUUID();
    jobs.set(m.id, token);
    const persist = (patch: Partial<BrowserMeeting>) => db.update(["meetings"], async (tx) => {
      const latest = await tx.get<BrowserMeeting>("meetings", m.id);
      if (latest?.minutesPending !== token) return;
      const sourceIsCurrent = JSON.stringify(minutesInput(complete(latest))) === JSON.stringify(input);
      await tx.put("meetings", m.id, { ...latest, ...(sourceIsCurrent ? patch : { minutesPending: undefined }) });
    });
    try {
      await db.update(["meetings"], async (tx) => {
        const latest = await tx.get<BrowserMeeting>("meetings", m.id);
        if (!latest) throw missing();
        await tx.put("meetings", m.id, { ...latest, minutesPending: token, minutesFailure: undefined });
      });
    } catch (error) {
      jobs.delete(m.id);
      throw error;
    }
    void (async () => {
      const fingerprint = await signature(input);
      const result = await ai.writeMinutes(input, AbortSignal.timeout(30 * 60_000), minutesConfig(m), ui);
      await persist({ minutes: result.data, minutesCoveredTo: m.endedAt, minutesSource: fingerprint, minutesOutdated: undefined, minutesPending: undefined });
    })().catch(async (error: unknown) => {
      const { status, kind } = errorBody(error);
      const reason = status === 429 ? "rate" : status === 402 ? "quota" : kind === "network" ? "network"
        : status === 507 ? "storage" : kind === "config" ? "access" : "model";
      await persist({ minutesPending: undefined, minutesFailure: reason });
    }).finally(() => jobs.delete(m.id)).catch(() => {});
    return { state: "pending" };
  }

  /**
   * A saved meeting's recording, in this browser's database: saved from the
   * end dialog when ticked (its files under meeting/<id>/, its description in
   * the meeting), read whole by the replay player, and deletable.
   */
  async function audioRoute(request: Request, id: string, file?: string): Promise<Response | undefined> {
    const method = request.method;
    const invalid = () => apiError("录音格式不正确。 / The recording is not in a supported format.");
    if (file) {
      if (method !== "GET") return undefined;
      const audio = cleanAudio((await requireMeeting(id)).audio);
      const blob = AUDIO_FILE.test(file) && audio?.files.some((f) => f.name === file)
        ? await db.get<Blob>("screens", savedAudioKey(id, file)) : undefined;
      if (!blob || !audio) return json({ error: "录音不存在。 / This recording no longer exists.", kind: "input" }, 404);
      return new Response(blob, { headers: { "Content-Type": audioBaseType(audio.mime), "Cache-Control": "no-store" } });
    }
    if (method === "DELETE") {
      await db.update(["meetings", "screens"], async (tx) => {
        const meeting = await tx.get<BrowserMeeting>("meetings", id);
        if (!meeting) throw missing();
        const prefix = `meeting/${id}/`;
        for (const key of await tx.keys("screens"))
          if (key.startsWith(prefix) && AUDIO_FILE.test(key.slice(prefix.length))) await tx.delete("screens", key);
        const { audio: _, ...rest } = meeting;
        await tx.put("meetings", id, rest);
      });
      return json({ ok: true });
    }
    if (method !== "PUT") return undefined;
    const form = await request.formData().catch(() => { throw invalid(); });
    let meta: { mime?: string; segments?: unknown; files?: { durationSec?: number }[] } | null;
    try {
      meta = JSON.parse(String(form.get("meta") ?? "null"));
    } catch {
      throw invalid();
    }
    const blobs = form.getAll("audio").filter((part): part is File => typeof part !== "string");
    const lengths = Array.isArray(meta?.files) ? meta.files : [];
    if (!blobs.length || blobs.length > MAX_AUDIO_FILES || blobs.length !== lengths.length || blobs.some((blob) => !audioBaseType(blob.type)))
      throw apiError("录音文件不完整，请重试。 / The recording arrived incomplete. Please retry.");
    const audio = cleanAudio({
      mime: meta?.mime, segments: meta?.segments,
      files: blobs.map((blob, i) => ({ name: audioFileName(meta?.mime, i), durationSec: lengths[i]?.durationSec, bytes: blob.size })),
    });
    if (!audio || audio.files.length !== blobs.length) throw invalid();
    // Read before the transaction: an IndexedDB transaction ends while anything else is awaited.
    const parts = await Promise.all(blobs.map(async (blob) => new Blob([await blob.arrayBuffer()], { type: audioBaseType(audio.mime) })));
    await db.update(["meetings", "screens"], async (tx) => {
      const meeting = await tx.get<BrowserMeeting>("meetings", id);
      if (!meeting) throw missing();
      for (const old of cleanAudio(meeting.audio)?.files ?? [])
        if (!audio.files.some((f) => f.name === old.name)) await tx.delete("screens", savedAudioKey(id, old.name));
      for (const [i, part] of parts.entries()) await tx.put("screens", savedAudioKey(id, audio.files[i].name), part);
      await tx.put("meetings", id, { ...meeting, audio });
    });
    return json({ audio });
  }

  async function route(request: Request, path: string, ai: Ai): Promise<Response | undefined> {
    const method = request.method;
    const ui = request.headers.get("X-Gloss-Lang") === "en" ? "en" : "zh";
    if (path === "/api/meetings") {
      if (method === "GET") return json((await allMeetings()).map(summary).sort((a, b) => b.startedAt - a.startedAt));
      if (method === "POST") {
        const body = await request.json();
        if (!body || typeof body !== "object" || Array.isArray(body))
          throw apiError("会议记录格式不正确。 / Invalid meeting record.");
        const result = await db.update(["session", "meetings", "documents", "screens", "glossary"], tx => archiveInTransaction(tx, body, ui));
        if (!("empty" in result) && body.generateMinutes === true && body.checkpointOnly !== true)
          void requireMeeting(result.id).then((m) => queueMinutes(m, ai, ui)).catch(() => {});
        return json(result);
      }
    }
    if (path === "/api/meetings/search" && method === "GET")
      return json(await historyHits(new URL(request.url).searchParams.get("q") || "", { limit: 40, includeCurrent: true, ui }));
    const audioMatch = path.match(/^\/api\/meetings\/([\w-]{6,64})\/audio(?:\/([^/]+))?$/);
    if (audioMatch) return audioRoute(request, audioMatch[1], audioMatch[2] && decodeURIComponent(audioMatch[2]));
    const match = path.match(/^\/api\/meetings\/([\w-]{6,64})(?:\/(minutes\/email|minutes|documents))?$/);
    if (!match || match[1] === "search") return undefined;
    const [, id, endpoint] = match;
    if (!endpoint && method === "DELETE") {
      await db.update(["meetings", "screens"], async (tx) => {
        await tx.delete("meetings", id);
        for (const key of await tx.keys("screens")) {
          if (key.startsWith(`meeting/${id}/`)) await tx.delete("screens", key);
        }
      });
      return json({ ok: true });
    }
    if (!endpoint && method === "GET") return json(await requireMeeting(id));
    if (endpoint === "documents" && method === "POST") {
      const meeting = await requireMeeting(id);
      if (!meeting.screens.length) throw apiError("这场会议没有画面。 / This meeting has no screens.");
      return json(await documents.add({ name: `${meeting.title} · ${ui === "en" ? "Screens" : "画面"}`, text: screensDocument(meeting, ui), scope: "library" }));
    }
    if (endpoint === "minutes") {
      if (method === "GET") return json(await minutesStatus(await requireMeeting(id)));
      if (method === "POST") {
        const status = await queueMinutes(await requireMeeting(id), ai, ui);
        return json(status, status.state === "pending" ? 202 : 200);
      }
    }
    if (endpoint === "minutes/email" && method === "POST") {
      const m = await requireMeeting(id);
      if (!m.minutes) throw apiError("请先生成纪要。 / Generate the minutes first.");
      const changed = () => apiError("会议内容已变更，请更新纪要后重试。 / Meeting content changed. Refresh the minutes and try again.", 409);
      if (outdatedMinutes(m)) throw changed();
      const original = JSON.stringify(minutesInput(m));
      const result = await ai.writeMinutesEmail({ minutes: m.minutes, notes: archiveNotes(m), participants: m.speakers, template: m.minutesTemplate || m.scene },
        request.signal, minutesConfig(m), ui);
      const minutes = await db.update(["meetings"], async (tx) => {
        const latest = await tx.get<BrowserMeeting>("meetings", id);
        if (!latest?.minutes) throw missing();
        if (original !== JSON.stringify(minutesInput(complete(latest))) || JSON.stringify(latest.minutes) !== JSON.stringify(m.minutes))
          throw changed();
        const updated = { ...latest.minutes, email: result.email, emailTranslation: result.emailTranslation };
        await tx.put("meetings", id, { ...latest, minutes: updated });
        return updated;
      });
      return json({ ...result, minutes });
    }
  }

  return { route, historyHits, archiveInTransaction };
}
