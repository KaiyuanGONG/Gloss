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
export type SavedLine = { at: number; en: string; zh?: string; speaker?: "me" | "them"; spk?: string; lang?: string; tl?: string; isQuestion?: boolean; addressed?: boolean };
export type SavedAnswer = { at: number; question: string; raw: string; mode?: string; deep?: boolean; screenN?: number };
/** A meeting as it is kept in the library (server/history.mjs). */
export type SavedMeeting = {
  id: string;
  title: string;
  startedAt: number;
  endedAt: number;
  scene?: string;
  utterances: SavedLine[];
  screens: SavedScreen[];
  returns?: { at: number; n: number }[];
  checkpoints: { from: number; to: number; title: string; points: string[] }[];
  minutes: MinutesData | null;
  answers: SavedAnswer[];
  speakers: Record<string, { name?: string }>;
  speechUsage?: ReturnType<typeof normalizeSpeechUsage>;
};
export type SearchHit = {
  meetingId: string;
  meetingTitle: string;
  startedAt: number;
  kind: string;
  at: number;
  time: string;
  who: string;
  text: string;
  translation?: string;
};
export type HistorySource = SourceHit & { meetingId?: string; at?: number };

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

/** Write the finalized meeting snapshot. Keep the active draft if the write fails. */
export async function saveMeetingToHistory({
  saveScreens = false,
  skipMinutes = false,
  signal,
}: { saveScreens?: boolean; skipMinutes?: boolean; signal?: AbortSignal } = {}) {
  const s = useGlossStore.getState();
  if (!s.utterances.length && !s.screens.some((c) => c.status === "ready") &&
      !s.answers.some((a) => a.status === "ready" && a.raw)) return true;
  if (signal?.aborted) return false;
  const utterances = s.utterances.map((u) =>
    u.status === "translating" ? { ...u, zh: undefined } : u,
  );
  try {
    await api("/api/meetings", {
      method: "POST",
      signal,
      body: JSON.stringify({
        id: s.meetingId,
        saveScreens,
        session: {
          utterances,
          screens: s.screens,
          checkpoints: s.checkpoints,
          minutes: skipMinutes ? null : s.minutes,
          speakers: s.speakers,
          answers: s.answers,
          speechUsage: s.speechUsage,
          title: s.title,
          brief: s.brief,
          scene: s.config?.scene,
        },
      }),
    });
    toast.success(tr("这场会议已存入会议库，可以随时回放、搜索和提问。", "Saved to the meeting library, to replay, search and ask about."));
    return true;
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) return false;
    toast.error(
      tr(
        `保存到会议库失败：${error instanceof Error ? error.message : "请重试"}`,
        `Failed to save meeting: ${error instanceof Error ? error.message : "Please retry"}`,
      ),
    );
    return false;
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
      { topic, participants },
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
export const removeMeeting = (id: string) => api(`/api/meetings/${id}`, { method: "DELETE" });
/** Adds what was on a saved meeting's screens to the documents. */
export const screensToDocuments = (id: string) => api<{ name: string }>(`/api/meetings/${id}/documents`, { method: "POST", body: "{}" });
