import { toast } from "sonner";
import { api, streamRequest, type SourceHit, type Timing } from "./ai";
import { tr } from "./i18n";
import type { MinutesData } from "./minutes.mjs";
import type { normalizeSpeechUsage } from "./speech-usage.mjs";
import { useGlossStore } from "./store";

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
export type SavedLine = { id?: string; at: number; en: string; zh?: string; draftZh?: string; joinedFrom?: string; translationLead?: string; translatedWithNext?: boolean; speaker?: "me" | "them"; spk?: string; lang?: string; tl?: string; isQuestion?: boolean; addressed?: boolean };
export type SavedAnswer = { at: number; question: string; raw: string; mode?: string; deep?: boolean; screenN?: number; incomplete?: boolean; truncated?: boolean; screenLabel?: string };
/** A meeting as it is kept in the library (server/history.mjs). */
export type SavedMeeting = {
  id: string;
  title: string;
  startedAt: number;
  endedAt: number;
  scene?: string;
  /** The template the minutes were written with, when one was chosen. */
  minutesTemplate?: string;
  utterances: SavedLine[];
  screens: SavedScreen[];
  returns?: { at: number; n: number }[];
  checkpoints: { from: number; to: number; title: string; points: string[] }[];
  minutes: MinutesData | null;
  minutesCoveredTo?: number;
  answers: SavedAnswer[];
  speakers: Record<string, { name?: string }>;
  speechUsage?: ReturnType<typeof normalizeSpeechUsage>;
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

/**
 * Saves the meeting to the library (its screenshots too when asked). The
 * meeting is only to be cleared once this says "saved": that is the server's
 * answer, not a guess.
 */
export async function saveMeetingToHistory({
  saveScreens = false,
  generateMinutes = false,
  checkpointOnly = false,
  signal,
}: { saveScreens?: boolean; generateMinutes?: boolean; checkpointOnly?: boolean; signal?: AbortSignal } = {}): Promise<SaveResult> {
  const s = useGlossStore.getState();
  if (!hasSavableContent(s)) return { status: "empty" };
  if (signal?.aborted) return { status: "failed" };
  try {
    const saved = await api<{ failedScreens?: number }>("/api/meetings", {
      method: "POST",
      signal,
      body: JSON.stringify({
        id: s.meetingId,
        saveScreens,
        generateMinutes,
        checkpointOnly,
        session: {
          utterances: s.utterances,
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
    if (saved.failedScreens) return { status: "pictures", failed: saved.failedScreens };
    if (!checkpointOnly) toast.success(tr("会议已保存，可在会议库查看记录和会后整理。", "Meeting saved. Find the record and minutes in the library."));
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
