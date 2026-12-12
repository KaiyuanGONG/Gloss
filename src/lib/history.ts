import { toast } from "sonner";
import { api, apiBlob, streamRequest, type SourceHit, type Timing } from "./ai";
import { tr } from "./i18n";
import type { MinutesData } from "./minutes.mjs";
import type { normalizeSpeechUsage } from "./speech-usage.mjs";
import { archiveDraftWrite, useGlossStore, type Session } from "./store";
import { rowKey, sessionLimits, withEarlierRows } from "./session-merge.mjs";
import type { Recording } from "./meeting-recorder";
import type { SpeakerRef, TranslationState } from "./speech/contracts.ts";

export type MeetingSummary = {
  id: string;
  title: string;
  startedAt: number;
  endedAt: number;
  scene?: string;
  lines: number;
  screens: number;
  hasMinutes: boolean;
  participants: string[];
  summary: string;
  /** Screenshots kept with it. */
  images: number;
  answers: number;
  /** Its folder in the library. */
  folder: string;
  /** Seconds of the recording kept with it, when one was. */
  audioSec?: number;
};
export type SavedScreen = {
  at: number;
  n: number;
  title: string;
  summary: string;
  points: string[];
  ocr?: string;
  /** Its picture inside the meeting's folder, when pictures were kept. */
  image?: string;
  /** The screen whose picture stands for this one (a page that filled in step by step). */
  imageOf?: number;
};
/**
 * The recording kept with a meeting (src/lib/audio-timeline.mjs): its files
 * in order (one, unless the page was reloaded mid-meeting) and the stretches
 * of the meeting it covers, as wall-clock times and offsets into it.
 */
export type SavedAudio = {
  mime: string;
  durationSec: number;
  bytes: number;
  segments: { fromAt: number; toAt: number; offsetSec: number }[];
  files: { name: string; startSec: number; durationSec: number; bytes: number }[];
};
export type SavedLine = { id?: string; at: number; spokenAt?: number; heardAt?: number; en: string; zh?: string; draftZh?: string; joinedFrom?: string; translationLead?: string; translatedWithNext?: boolean; speaker?: "me" | "them"; spk?: string; lang?: string; tl?: string; isQuestion?: boolean; addressed?: boolean; segmentIds?: string[]; speakerRef?: SpeakerRef; translationStatus?: TranslationState["status"] };
export type SavedAnswer = { at: number; question: string; raw: string; mode?: string; deep?: boolean; screenN?: number; incomplete?: boolean; truncated?: boolean; screenLabel?: string;
  utteranceId?: string; sourceKey?: string; sourceSegments?: string[]; sourceRevised?: boolean };
/** A meeting as it is kept in the library (server/history.mjs). */
export type SavedMeeting = {
  format?: number;
  id: string;
  title: string;
  startedAt: number;
  endedAt: number;
  scene?: string;
  /** The template the minutes were written with, when one was chosen. */
  minutesTemplate?: string;
  utterances: SavedLine[];
  withdrawnUtteranceIds?: string[];
  screens: SavedScreen[];
  returns?: { at: number; n: number }[];
  checkpoints: { from: number; to: number; title: string; points: string[]; coverage?: {id:string; at:number; key:string}[]; incomplete?: boolean }[];
  minutes: MinutesData | null;
  minutesStamp?: string;
  minutesCoveredTo?: number;
  answers: SavedAnswer[];
  speakers: Record<string, { name?: string }>;
  speechUsage?: ReturnType<typeof normalizeSpeechUsage>;
  /** The meeting's recording, when it was saved with it. */
  audio?: SavedAudio;
};
/**
 * Where a passage of a meeting comes from, as fields the page puts into
 * words: what it is (a sentence, a screen, a decision…), who said it, which
 * screen, and whether it is the meeting in progress.
 */
export type PassageLabel = { kind?: string; speaker?: "me" | "them"; spk?: string; name?: string; n?: number; current?: boolean };
export type SearchHit = PassageLabel & {
  meetingId: string;
  meetingTitle: string;
  startedAt: number;
  kind: string;
  at: number;
  time: string;
  text: string;
  translation?: string;
};
export type HistorySource = SourceHit & PassageLabel & { meetingId?: string; at?: number; startedAt?: number; time?: string };

/** What the library would keep of a meeting: a line, a screen that was read, or a finished answer. */
export const hasSavableContent = (s: { utterances: unknown[]; screens: { status: string }[]; answers: { status: string; raw?: string }[];
  checkpoints?: { status: string; raw?: string }[]; minutes?: { data?: MinutesData } | null }) =>
  s.utterances.length > 0 || s.screens.some((c) => c.status === "ready") || s.answers.some((a) => !!a.raw) ||
  !!s.checkpoints?.some(n => n.status === "ready" || n.raw?.trim()) || !!s.minutes?.data;

/**
 * "saved": in the library; "pictures": saved, but `failed` screenshots could
 * not be copied (the meeting stays, to try again or keep the text only);
 * "failed": not saved; "empty": nothing to save.
 */
export type SaveResult = { status: "saved" | "failed" | "empty" } | { status: "pictures"; failed: number };

/** Wait for the specified work in one meeting. Changing meetings, abort, or timeout releases the waiter. */
export function waitForMeeting(
  id: string,
  ready: (s: ReturnType<typeof useGlossStore.getState>) => boolean,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<boolean> {
  const done = (s: ReturnType<typeof useGlossStore.getState>) => s.meetingId !== id || ready(s);
  if (done(useGlossStore.getState())) return Promise.resolve(true);
  if (options?.signal?.aborted) return Promise.resolve(false);
  const timeoutMs = options?.timeoutMs ?? 15_000;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => {};
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe();
      options?.signal?.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    options?.signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0) timer = setTimeout(() => finish(false), timeoutMs);
    unsubscribe = useGlossStore.subscribe((s) => {
      if (done(s)) finish(true);
    });
  });
}

type Live = ReturnType<typeof useGlossStore.getState>;
type RowField = keyof typeof sessionLimits;
const rowFields = Object.keys(sessionLimits) as RowField[];
type Rows = Pick<Session, RowField>;
const emptyRows = (): Rows => ({ utterances: [], screens: [], answers: [], checkpoints: [] });
type ArchiveOptions = { saveScreens?: boolean; generateMinutes?: boolean; checkpointOnly?: boolean; audioStartAt?: number; signal?: AbortSignal };

// Only rows leaving a full live window need to remain in memory until a checkpoint succeeds.
let retained = emptyRows();
let retainedFor = "";
let scheduled = false;
let checkpointFailed = false;
let checkpointTimer: ReturnType<typeof setTimeout> | undefined;
let archiveQueue: Promise<unknown> = Promise.resolve();

export function watchHistoryWindow(s: Live, prev: Live) {
  if (s.sample || prev.sample) return;
  if (retainedFor !== s.meetingId) {
    clearTimeout(checkpointTimer);
    retained = emptyRows();
    retainedFor = s.meetingId;
    checkpointFailed = false;
    scheduled = false;
  }
  let due = checkpointFailed;
  for (const field of rowFields) {
    const rows = s[field], old = prev[field], limit = sessionLimits[field];
    if (rows === old) continue;
    if (prev.meetingId === s.meetingId && old.length >= limit) {
      const current = new Set(rows.map(r => r.id));
      for (const row of old) if (!current.has(row.id)) (retained[field] as typeof row[]).push(row);
    }
    const threshold = Math.ceil(limit * 0.8);
    due ||= (rows.length >= threshold && old.length < threshold) || retained[field].length >= Math.ceil(limit * 0.2);
  }
  if (!due || scheduled) return;
  scheduled = true;
  const id = s.meetingId;
  // Coalesce bursts. A final save also drains the buffer before clearing the live meeting.
  checkpointTimer = setTimeout(async () => {
    const live = useGlossStore.getState();
    if (live.sample || live.meetingId !== id) { scheduled = false; return; }
    const result = await saveMeetingToHistory({ checkpointOnly: true, saveScreens: Boolean(live.config?.saveScreens) });
    if (retainedFor === id) {
      scheduled = false;
      checkpointFailed = result.status === "failed" || result.status === "pictures";
    }
  }, checkpointFailed ? 2000 : 0);
}

/** Serializes checkpoints and the final archive. Failed checkpoints retain evicted rows for retry. */
export function saveMeetingToHistory(options: ArchiveOptions = {}): Promise<SaveResult> {
  const state = useGlossStore.getState();
  if (state.sample) return Promise.resolve({ status: "empty" });
  const draftWrite = archiveDraftWrite(state);
  const task = archiveQueue.then(async () => {
    const buffer = retainedFor === state.meetingId ? retained : emptyRows();
    const snapshot = { ...state };
    for (const field of rowFields) {
      if (!buffer[field].length) continue;
      const rows = withEarlierRows(buffer[field], state[field], rowKey[field]);
      Object.assign(snapshot, { [field]: rows });
    }
    const result = await archiveSnapshot(snapshot, options, draftWrite);
    if (result.status === "saved" && retainedFor === state.meetingId) {
      for (const field of rowFields) {
        const saved = new Set(snapshot[field].map(row => row.id));
        Object.assign(retained, { [field]: retained[field].filter(row => !saved.has(row.id)) });
      }
    }
    return result;
  });
  archiveQueue = task.catch(() => {});
  return task;
}

async function archiveSnapshot(s: Live, {
  saveScreens = false, generateMinutes = false, checkpointOnly = false, audioStartAt, signal,
}: ArchiveOptions, draftWrite: unknown): Promise<SaveResult> {
  if (signal?.aborted) return { status: "failed" };
  try {
    const audioOnly = !checkpointOnly && !hasSavableContent(s) && Number.isFinite(audioStartAt);
    const saved = await api<{ failedScreens?: number; empty?: boolean }>("/api/meetings", {
      method: "POST",
      signal,
      body: JSON.stringify({
        id: s.meetingId,
        draftWrite,
        allowEmpty: !hasSavableContent(s) && !audioOnly,
        ...(audioOnly ? { audioStartAt } : {}),
        saveScreens,
        generateMinutes: generateMinutes && !audioOnly,
        checkpointOnly,
        session: {
          utterances: s.utterances,
          withdrawnUtteranceIds: s.withdrawnUtteranceIds,
          screens: s.screens,
          checkpoints: s.checkpoints,
          minutes: s.minutes,
          minutesTemplate: s.minutesTemplate,
          meetingLang: s.config?.meetingLang,
          targetLang: s.config?.targetLang,
          speakers: s.speakers,
          answers: s.answers,
          speechUsage: s.speechUsage,
          title: s.title,
          brief: s.brief,
          scene: s.config?.scene,
        },
      }),
    });
    if (saved.empty) return { status: "empty" };
    if (saved.failedScreens) return { status: "pictures", failed: saved.failedScreens };
    if (!checkpointOnly && !audioOnly) toast.success(tr("会议已保存，可在会议库查看记录和会后整理。", "Meeting saved. Find the record and minutes in the library."));
    return { status: "saved" };
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) return { status: "failed" };
    toast.error(
      tr(
        `保存到会议库失败：${error instanceof Error ? error.message : "请重试"}`,
        `Failed to save meeting: ${error instanceof Error ? error.message : "Please retry"}`,
      ),
    );
    return { status: "failed" };
  }
}

/** Streams an answer (or a brief) with its sources. */
export async function streamWithSources(
  url: string,
  body: unknown,
  onUpdate: (patch: { raw?: string; sources?: HistorySource[] } & Timing) => void,
  signal: AbortSignal,
) {
  let raw = "";
  await streamRequest(
    url,
    body,
    (p) => {
      if (p.type === "sources") onUpdate({ sources: p.sources as HistorySource[] });
      if (p.type === "delta") {
        raw += p.delta || "";
        onUpdate({ raw, firstTokenMs: p.firstTokenMs, model: p.model });
      }
      if (p.type === "done") onUpdate({ raw, totalMs: p.totalMs, usage: p.usage, model: p.model });
    },
    signal,
  );
  return raw;
}

export const searchHistory = (q: string) =>
  api<SearchHit[]>(`/api/meetings/search?q=${encodeURIComponent(q)}`);

let briefRequest: AbortController | null = null;
/**
 * Writes the pre-meeting brief into the meeting; it keeps going when the
 * dialog closes.
 */
export async function generateBrief(topic: string, participants: string) {
  briefRequest?.abort();
  const controller = new AbortController();
  briefRequest = controller;
  useGlossStore.setState({
    brief: { topic, participants, at: Date.now(), text: "", status: "pending" },
  });
  const update = (patch: object) =>
    useGlossStore.setState((s) => (s.brief ? { brief: { ...s.brief, ...patch } } : {}));
  try {
    await streamWithSources(
      "/api/brief",
      { topic, participants, meetingId: useGlossStore.getState().meetingId },
      ({ raw, ...rest }) => update({ ...rest, ...(raw !== undefined ? { text: raw } : {}) }),
      controller.signal,
    );
    update({ status: "ready" });
    toast.success(tr("会前简报已生成，本场的问答会参考它。", "Pre-meeting brief ready. Answers in this meeting will use it."));
  } catch (error) {
    if (!controller.signal.aborted)
      update({ status: "error", error: error instanceof Error ? error.message : tr("生成失败", "Generation failed") });
  } finally {
    if (briefRequest === controller) briefRequest = null;
  }
}

export const listMeetings = () => api<MeetingSummary[]>("/api/meetings");
export const readMeeting = (id: string) => api<SavedMeeting>(`/api/meetings/${id}`);
export const archivedMinutesJob = (id: string, start = false, signal?: AbortSignal) =>
  api<{ state: "idle" | "pending" | "ready" | "error"; reason?: string }>(`/api/meetings/${id}/minutes`, {
    method: start ? "POST" : "GET", signal,
  });
export const removeMeeting = (id: string) => api(`/api/meetings/${id}`, { method: "DELETE" });

/**
 * Saves a meeting's recording into it (its folder, or this browser's
 * database): every file and the timeline in one request. false when it failed.
 */
export async function saveMeetingAudio(id: string, recording: Recording, signal?: AbortSignal) {
  const form = new FormData();
  form.append("meta", JSON.stringify({
    mime: recording.mime,
    segments: recording.segments,
    files: recording.files.map(({ durationSec }) => ({ durationSec })),
  }));
  recording.files.forEach((file, i) => form.append("audio", file.blob, `part-${i + 1}`));
  try {
    await api(`/api/meetings/${id}/audio`, { method: "PUT", body: form, signal });
    return true;
  } catch (error) {
    if (!signal?.aborted)
      toast.error(tr(
        `录音没能保存：${error instanceof Error ? error.message : "请重试"}`,
        `The recording could not be saved: ${error instanceof Error ? error.message : "Please retry"}`,
      ));
    return false;
  }
}
/** Deletes the recording of a saved meeting; the meeting itself stays. */
export const removeMeetingAudio = (id: string) => api<{ ok: boolean }>(`/api/meetings/${id}/audio`, { method: "DELETE" });
/** The address of one file of a saved recording (the local server streams it with Range support). */
export const meetingAudioUrl = (id: string, file: string) => `/api/meetings/${encodeURIComponent(id)}/audio/${encodeURIComponent(file)}`;
/** One file of a saved recording, whole: the browser-only version keeps it in IndexedDB. */
export const meetingAudioBlob = (id: string, file: string, signal?: AbortSignal) => apiBlob(meetingAudioUrl(id, file), { signal });
/** Drafts the email a saved meeting's lecture notes left out; the minutes with it, or null when it failed. */
export async function draftArchivedEmail(id: string): Promise<MinutesData | null> {
  try {
    return (await api<{ minutes: MinutesData | null }>(`/api/meetings/${id}/minutes/email`, { method: "POST", body: "{}" })).minutes;
  } catch (error) {
    toast.error(error instanceof Error ? error.message : tr("起草失败，请重试。", "Could not draft it. Please retry."));
    return null;
  }
}
/** Adds what was on a saved meeting's screens to the documents. */
export const screensToDocuments = (id: string) => api<{ name: string }>(`/api/meetings/${id}/documents`, { method: "POST", body: "{}" });
