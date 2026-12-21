// The meeting's own recording, beside transcription: a compressed copy of what
// was heard (speech-quality Opus, or AAC where the browser has no Opus
// recorder), kept on this device while the meeting runs so that the end
// dialog can offer to save it. Nothing here is uploaded anywhere; it is saved
// into the library only when the user ticks it, and deleted otherwise.
//
// One MediaRecorder records a mix bus for the whole meeting. Pausing pauses
// it (the file has no gap), resuming connects the new streams to the same bus,
// and each stretch that was recorded is noted as wall-clock times, so a line
// of the meeting can be found in the file again (audio-timeline.mjs). A page
// reload ends that recorder; resuming afterwards starts a second "take", a
// second file. Every five seconds a chunk goes to IndexedDB, so a reload or a
// long meeting neither loses the audio nor holds it all in memory.
//
// Recording is optional in every sense: when the browser cannot record, or
// anything here fails, transcription goes on exactly as before.
import { audioDuration, audioSegments, MAX_AUDIO_FILES } from "./audio-timeline.mjs";
import { inputAudioContext } from "./platform.ts";

type Interval = { fromAt: number; toAt?: number };
type Take = { key: string; meetingId: string; take: number; mime: string; segments: Interval[]; bytes: number; lastAt: number };
type Chunk = { key: string; meetingId: string; take: number; seq: number; at: number; blob: Blob };
export type AudioSegment = { fromAt: number; toAt: number; offsetSec: number };
/** A meeting's recording, ready to be saved: one file per take. */
export type Recording = {
  mime: string;
  durationSec: number;
  bytes: number;
  segments: AudioSegment[];
  files: { blob: Blob; durationSec: number }[];
};

const SLICE_MS = 5000;
/** Stop recording (not transcribing) past this: about 24 hours of speech at 24 kbps. */
const MAX_BYTES = 256 * 1024 * 1024;
/** Without IndexedDB (a private window that refuses it), chunks stay in memory up to this. */
const MEMORY_BYTES = 48 * 1024 * 1024;
const DB_NAME = "gloss-recordings";
const TYPES = ["audio/webm;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/ogg;codecs=opus"];

/** The type this browser records speech in, or "" when it cannot. */
export function recordingType() {
  if (typeof MediaRecorder === "undefined" || typeof AudioContext === "undefined") return "";
  try {
    return TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
  } catch {
    return "";
  }
}
const bitrate = (type: string) => (type.startsWith("audio/mp4") ? 32_000 : 24_000);
const pad = (n: number, width: number) => String(n).padStart(width, "0");
const takeKey = (meetingId: string, take: number) => `${meetingId}|${pad(take, 3)}`;
const chunkKey = (meetingId: string, take: number, seq: number) => `${takeKey(meetingId, take)}|${pad(seq, 7)}`;
const range = (meetingId: string) => IDBKeyRange.bound(`${meetingId}|`, `${meetingId}|￿`);
const clone = (take: Take): Take => ({ ...take, segments: take.segments.map((s) => ({ ...s })) });

// ---- Storage: IndexedDB, or memory when the browser refuses it ----------

let opening: Promise<IDBDatabase | null> | undefined;
function database() {
  opening ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("takes")) db.createObjectStore("takes", { keyPath: "key" });
        if (!db.objectStoreNames.contains("chunks")) db.createObjectStore("chunks", { keyPath: "key" });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = undefined; };
        resolve(db);
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}
const memory = { takes: new Map<string, Take>(), chunks: new Map<string, Chunk>(), bytes: 0 };

function done(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new DOMException("Recording storage failed", "AbortError"));
  });
}
function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function write(take: Take, chunk?: Chunk) {
  const db = await database();
  if (!db) {
    if (chunk) {
      if (memory.bytes + chunk.blob.size > MEMORY_BYTES) throw new DOMException("Recording memory is full", "QuotaExceededError");
      memory.chunks.set(chunk.key, chunk);
      memory.bytes += chunk.blob.size;
    }
    memory.takes.set(take.key, clone(take));
    return;
  }
  const tx = db.transaction(chunk ? ["takes", "chunks"] : ["takes"], "readwrite");
  const finished = done(tx);
  if (chunk) tx.objectStore("chunks").put(chunk);
  tx.objectStore("takes").put(clone(take));
  await finished;
}

async function read(meetingId: string) {
  const db = await database();
  if (!db) {
    const own = <T extends { meetingId: string }>(rows: Iterable<T>) => [...rows].filter((row) => row.meetingId === meetingId);
    return { takes: own(memory.takes.values()), chunks: own(memory.chunks.values()) };
  }
  const tx = db.transaction(["takes", "chunks"], "readonly");
  const [takes, chunks] = await Promise.all([
    result(tx.objectStore("takes").getAll(range(meetingId)) as IDBRequest<Take[]>),
    result(tx.objectStore("chunks").getAll(range(meetingId)) as IDBRequest<Chunk[]>),
  ]);
  return { takes, chunks };
}

async function remove(keep: (meetingId: string) => boolean) {
  const db = await database();
  if (!db) {
    for (const [key, chunk] of memory.chunks) if (!keep(chunk.meetingId)) { memory.chunks.delete(key); memory.bytes -= chunk.blob.size; }
    for (const [key, take] of memory.takes) if (!keep(take.meetingId)) memory.takes.delete(key);
    return;
  }
  const ids = new Set((await result(db.transaction("takes").objectStore("takes").getAllKeys())).map((key) => String(key).split("|")[0]));
  const chunkIds = new Set((await result(db.transaction("chunks").objectStore("chunks").getAllKeys())).map((key) => String(key).split("|")[0]));
  const gone = [...new Set([...ids, ...chunkIds])].filter((id) => !keep(id));
  if (!gone.length) return;
  const tx = db.transaction(["takes", "chunks"], "readwrite");
  const finished = done(tx);
  for (const id of gone) {
    tx.objectStore("takes").delete(range(id));
    tx.objectStore("chunks").delete(range(id));
  }
  await finished;
}

// ---- The recorder ---------------------------------------------------------

type Live = {
  meetingId: string;
  take: Take;
  context: AudioContext;
  bus: AudioNode;
  recorder: MediaRecorder;
  sources: Map<MediaStreamTrack, AudioNode[]>;
  seq: number;
  writes: Promise<void>;
  waiting: (() => void)[];
  /** This take records no more: its meeting ended, storage refused a chunk, or it reached the size limit. */
  ended: boolean;
  /** Chunks that still arrive are dropped (storage is full, or the recording is being deleted). */
  refuse: boolean;
};
let live: Live | null = null;
let starting: Promise<Live | null> | null = null;
/** Counts pauses, so a pause that comes while recording is starting or resuming is not undone. */
let pauses = 0;

function closeOpen(take: Take, at: number) {
  const last = take.segments.at(-1);
  if (last && last.toAt === undefined) last.toAt = Math.max(last.fromAt, at);
}

function onData(state: Live, event: BlobEvent) {
  const blob = event.data;
  const at = Date.now();
  if (blob?.size && !state.refuse) {
    const chunk: Chunk = { key: chunkKey(state.meetingId, state.take.take, ++state.seq), meetingId: state.meetingId, take: state.take.take, seq: state.seq, at, blob };
    state.take.bytes += blob.size;
    state.take.lastAt = at;
    state.writes = state.writes.then(() => write(state.take, chunk)).catch(() => {
      // Full storage: keep what was saved, stop adding to it.
      state.take.bytes -= blob.size;
      halt(state, true);
    });
    if (state.take.bytes > MAX_BYTES) halt(state);
  }
  const waiting = state.waiting.splice(0);
  void state.writes.then(() => waiting.forEach((resolve) => resolve()));
}

/** Ends recording in this take for good (transcription is not touched). */
function halt(state: Live, refuse = false, at = state.take.lastAt) {
  state.refuse ||= refuse;
  if (state.ended) return;
  state.ended = true;
  closeOpen(state.take, at);
  disconnect(state);
  try { if (state.recorder.state !== "inactive") state.recorder.stop(); } catch { /* already stopped */ }
  state.writes = state.writes.then(() => write(state.take)).catch(() => {});
}

function disconnect(state: Live) {
  for (const nodes of state.sources.values()) for (const node of nodes) try { node.disconnect(); } catch { /* gone */ }
  state.sources.clear();
}

async function open(meetingId: string): Promise<Live | null> {
  const type = recordingType();
  if (!type) return null;
  const { takes } = await read(meetingId);
  // A take left by a reloaded page ends where its last chunk was written.
  for (const take of takes) {
    if (take.segments.at(-1)?.toAt !== undefined) continue;
    closeOpen(take, take.lastAt);
    await write(take);
  }
  // Reloading makes a new container. Never start a take that neither archive
  // route can accept. Ordinary pause/resume continues the existing container.
  if (takes.filter((take) => take.bytes > 0).length >= MAX_AUDIO_FILES) return null;
  const number = takes.reduce((n, take) => Math.max(n, take.take), 0) + 1;
  const context = inputAudioContext();
  try {
    await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 1;
    // Microphone and computer audio together: a gentle limiter keeps the mix from clipping.
    const bus = context.createDynamicsCompressor();
    bus.threshold.value = -6;
    bus.knee.value = 6;
    bus.ratio.value = 4;
    bus.attack.value = 0.005;
    bus.release.value = 0.25;
    bus.connect(destination);
    const recorder = new MediaRecorder(destination.stream, { mimeType: type, audioBitsPerSecond: bitrate(type) });
    const now = Date.now();
    const state: Live = {
      meetingId,
      take: { key: takeKey(meetingId, number), meetingId, take: number, mime: recorder.mimeType || type, segments: [{ fromAt: now }], bytes: 0, lastAt: now },
      context, bus, recorder, sources: new Map(), seq: 0, writes: Promise.resolve(), waiting: [], ended: false, refuse: false,
    };
    recorder.ondataavailable = (event) => onData(state, event);
    recorder.onerror = () => halt(state);
    recorder.start(SLICE_MS);
    state.writes = write(state.take).catch(() => halt(state));
    return state;
  } catch (error) {
    void context.close().catch(() => {});
    throw error;
  }
}

/**
 * Stops a recorder whose meeting is over. Kept: its last chunk is still
 * stored, until the recording is discarded or pruned. Not kept: it is dropped.
 */
function retire(state: Live, keep: boolean) {
  if (!keep) state.recorder.ondataavailable = null;
  halt(state, !keep, Date.now());
  // The last chunk arrives after stop(); the context can close once it has.
  setTimeout(() => void state.context.close().catch(() => {}), 1000);
}

/**
 * Records `stream` (its audio) into the meeting's recording: starts the
 * recording, or resumes it after a pause, and mixes in each stream given.
 * Never throws: when recording is not possible, nothing happens.
 */
export async function attachRecording(meetingId: string, stream: MediaStream) {
  const tracks = stream.getAudioTracks().filter((track) => track.readyState === "live");
  if (!tracks.length || !recordingType()) return;
  const epoch = pauses;
  try {
    while (starting) await starting.catch(() => null);
    if (live && live.meetingId !== meetingId) { retire(live, true); live = null; }
    if (!live || live.ended) {
      // A take that ended for lack of space stays ended for this meeting.
      if (live?.ended) return;
      starting = open(meetingId);
      try { live = await starting; } finally { starting = null; }
      if (!live) return;
    }
    const state = live;
    // Paused meanwhile: the meeting is not listening, so neither is its recording.
    if (pauses !== epoch) { pauseRecording(); return; }
    if (state.recorder.state === "paused") {
      await Promise.race([state.context.resume(), new Promise((resolve) => setTimeout(resolve, 3000))]);
      if (pauses !== epoch || state.ended) return;
      state.recorder.resume();
      state.take.segments.push({ fromAt: Date.now() });
      state.writes = state.writes.then(() => write(state.take)).catch(() => {});
    }
    for (const track of tracks) {
      if (state.sources.has(track)) continue;
      const source = state.context.createMediaStreamSource(new MediaStream([track]));
      source.connect(state.bus);
      state.sources.set(track, [source]);
      track.addEventListener("ended", () => {
        for (const node of state.sources.get(track) ?? []) try { node.disconnect(); } catch { /* gone */ }
        state.sources.delete(track);
      }, { once: true });
    }
  } catch {
    /* Recording is optional; transcription goes on. */
  }
}

/** Pausing the meeting pauses its recording: the paused stretch is not in the file. */
export function pauseRecording() {
  pauses++;
  const state = live;
  if (!state || state.ended || state.recorder.state !== "recording") return;
  try {
    state.recorder.pause();
    closeOpen(state.take, Date.now());
    state.recorder.requestData();
  } catch {
    /* The recorder ended on its own. */
  }
  disconnect(state);
  void state.context.suspend().catch(() => {});
  state.writes = state.writes.then(() => write(state.take)).catch(() => {});
}

/** Waits until everything recorded so far is in storage. */
function settle(state: Live) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 3000);
    const finish = () => { clearTimeout(timer); resolve(); };
    if (state.recorder.state === "inactive") { void state.writes.then(finish, finish); return; }
    state.waiting.push(finish);
    try { state.recorder.requestData(); } catch { finish(); }
  }).then(() => state.writes.catch(() => {}));
}

/** How much this meeting has recorded so far: bytes and seconds of sound. */
export async function recordingSize(meetingId: string) {
  try {
    while (starting) await starting.catch(() => null);
    // What the recorder holds but has not handed over yet counts too.
    if (live?.meetingId === meetingId && !live.ended) await settle(live);
    const { takes } = await read(meetingId);
    const own = live?.meetingId === meetingId ? live.take : null;
    const all = [...takes.filter((take) => take.key !== own?.key), ...(own ? [own] : [])];
    const now = Date.now();
    const seconds = all.reduce((total, take) =>
      total + take.segments.reduce((sum, s) => sum + Math.max(0, (s.toAt ?? (take === own ? now : take.lastAt)) - s.fromAt) / 1000, 0), 0);
    return { bytes: all.reduce((total, take) => total + take.bytes, 0), seconds: Math.round(seconds),
      atFileLimit: all.filter((take) => take.bytes > 0).length >= MAX_AUDIO_FILES };
  } catch {
    return { bytes: 0, seconds: 0 };
  }
}

/**
 * The meeting's recording as files and a timeline, from everything stored so
 * far (pausing it first). null when nothing was recorded. The recorder stays
 * paused, so a meeting that goes on after a failed save keeps one file.
 */
export async function collectRecording(meetingId: string): Promise<Recording | null> {
  while (starting) await starting.catch(() => null);
  const state = live?.meetingId === meetingId ? live : null;
  if (state) {
    pauseRecording();
    await settle(state);
  }
  const { takes, chunks } = await read(meetingId);
  const byTake = new Map<number, Chunk[]>();
  for (const chunk of chunks) byTake.set(chunk.take, [...(byTake.get(chunk.take) ?? []), chunk]);
  const files: Recording["files"] = [];
  const intervals: { fromAt: number; toAt: number }[] = [];
  let mime = "";
  for (const take of [...takes].sort((a, b) => a.take - b.take)) {
    const parts = (byTake.get(take.take) ?? []).sort((a, b) => a.seq - b.seq);
    // A take of one type only: a browser that changed its recorder starts a new recording.
    if (!parts.length || (mime && take.mime.split(";")[0] !== mime.split(";")[0])) continue;
    const stretches = take.segments
      .map((s) => ({ fromAt: s.fromAt, toAt: s.toAt ?? take.lastAt }))
      .filter((s) => s.toAt > s.fromAt);
    const durationSec = audioDuration(audioSegments(stretches));
    if (durationSec < 0.5) continue;
    mime ||= take.mime;
    files.push({ blob: new Blob(parts.map((part) => part.blob), { type: take.mime }), durationSec });
    intervals.push(...stretches);
  }
  if (!files.length) return null;
  const segments = audioSegments(intervals);
  return {
    mime,
    durationSec: audioDuration(segments),
    bytes: files.reduce((total, file) => total + file.blob.size, 0),
    segments,
    files,
  };
}

/** The meeting ended without its recording (or after saving it): delete it now. */
export async function discardRecording(meetingId: string) {
  try {
    while (starting) await starting.catch(() => null);
    if (live?.meetingId === meetingId) {
      const state = live;
      live = null;
      retire(state, false);
      await state.writes.catch(() => {});
    }
    await remove((id) => id !== meetingId);
  } catch {
    /* Pruned at the next start. */
  }
}

/** Recordings left by meetings that ended while the page was closed: only the current meeting's are kept. */
export async function pruneRecordings(currentMeetingId: string) {
  try {
    await remove((id) => id === currentMeetingId || id === live?.meetingId);
  } catch {
    /* Tried again at the next start. */
  }
}
