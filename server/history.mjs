import { hasArchiveContent, numberArchivedScreens, rowKey, withEarlierRows } from "../src/lib/session-merge.mjs";
// Past meetings: each finished meeting is a folder in the library (see
// library.mjs) with meeting.json, Markdown files to read, and optionally the
// screenshots. Meetings are searchable across the library (BM25 over what was
// said, shown, noted and decided), for questions about earlier meetings and
// for pre-meeting briefs.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { dataDir, readJson, settings, writeAtomic } from "./config.mjs";
import { tokenize } from "./knowledge.mjs";
import { libraryDir } from "./library.mjs";
import { screenFile, screensDir, validScreenId } from "./screens.mjs";
import { archivedMinutesMarkdown, meetingFiles, outdatedMinutes, screenSearchExcerpt } from "../src/lib/meeting-markdown.mjs";
import { displayMinutes, ownerLabel, speakerText } from "../src/lib/minutes.mjs";
import { screensToKeep } from "../src/lib/screen-keep.mjs";
import { normalizeSpeechUsage } from "../src/lib/speech-usage.mjs";
import { parseCheckpoint } from "../src/lib/checkpoints.mjs";
import { archiveNotes, cleanCoverage, cleanWithdrawn, finalSpeech, mergeSavedSpeech, retainedSpeech, reviseArchive } from "../src/lib/transcript-revision.mjs";
import { AUDIO_FILE, audioFileName, cleanAudio, prepareAudioOnlyMeeting } from "../src/lib/audio-timeline.mjs";
import {
  MEETING_FORMAT_VERSION,
  attributedName,
  attributedSpeaker,
  cleanSegmentIds,
  cleanSpeakerRef,
  cleanTranslationStatus,
  hasFormat3Fields,
  normalizeSavedLine,
} from "../src/lib/meeting-format.mjs";

/** Where meetings were kept before they had folders: one JSON file each. */
export const oldMeetingsDir = path.join(dataDir, "meetings");
const MEETING_FILE = "meeting.json";
const validId = (id) => typeof id === "string" && /^[a-z0-9_]{6,64}$/i.test(id);
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
/** A screen's number names its picture's file, so only a whole number from 1 to 9999 will do. */
const validNumber = (n) => Number.isInteger(n) && n >= 1 && n <= 9999;
/** Whether `file` is inside `root` once both are resolved. */
const inside = (file, root) => {
  const relative = path.relative(path.resolve(root), path.resolve(file));
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/**
 * What a meeting keeps: its text, trimmed to what search, questions, briefs
 * and the replay use. Screenshots are added by archiveMeeting when asked for.
 */
export function compactMeeting(session, id, ui = "zh") {
  const withdrawn = cleanWithdrawn(session.withdrawnUtteranceIds);
  const utterances = retainedSpeech(session.utterances ?? [], withdrawn)
    .filter((u) => u && typeof u.en === "string" && Number.isFinite(u.at))
    .map((u) => {
      const segmentIds = cleanSegmentIds(u.segmentIds);
      const speakerRef = cleanSpeakerRef(u.speakerRef);
      const translationStatus = cleanTranslationStatus(
        u.translationStatus ?? (u.status === "incomplete" ? "incomplete" : undefined),
      );
      return {
        at: u.at,
        en: u.en,
        ...(u.id ? { id: str(u.id, 100) } : {}),
        // Where the line starts in the meeting's recording, if one is kept.
        ...(Number.isFinite(u.spokenAt) ? { spokenAt: u.spokenAt } : {}),
        ...(Number.isFinite(u.heardAt) ? { heardAt: u.heardAt } : {}),
        ...(Number.isSafeInteger(u.revision) && u.revision > 0 ? { revision: u.revision } : {}),
        ...(["partial", "closed", "final"].includes(u.captionStatus) ? { captionStatus: u.captionStatus } : {}),
        ...(u.joinedFrom ? { joinedFrom: str(u.joinedFrom, 100) } : {}),
        ...(u.translationLead ? { translationLead: str(u.translationLead, 400) } : {}),
        ...(u.translatedWithNext === true ? { translatedWithNext: true } : {}),
        ...(u.zh ? (u.status === "translating" ? { draftZh: str(u.zh) } : { zh: str(u.zh) }) : {}),
        ...(u.speaker === "me" || u.speaker === "them" ? { speaker: u.speaker } : {}),
        ...(typeof u.spk === "string" && /^[A-H]$/.test(u.spk) ? { spk: u.spk } : {}),
        ...(u.speakerUncertain === true ? { speakerUncertain: true } : {}),
        ...(u.lang ? { lang: str(u.lang, 8) } : {}),
        ...(u.tl ? { tl: str(u.tl, 8) } : {}),
        ...(u.isQuestion ? { isQuestion: true } : {}),
        ...(u.addressed ? { addressed: true } : {}),
        ...(segmentIds ? { segmentIds } : {}),
        ...(speakerRef ? { speakerRef } : {}),
        ...(translationStatus ? { translationStatus } : {}),
      };
    });
  const screens = (session.screens ?? [])
    .filter((s) => s?.status === "ready" && !s.repeatOf && validNumber(s.n))
    .map((s) => ({
      ...(s.id ? { id: str(s.id, 100) } : {}),
      at: s.at,
      n: s.n,
      title: str(s.title, 200),
      summary: str(s.summary),
      points: (s.points ?? []).filter(p => typeof p === "string"),
      ...(s.ocr ? { ocr: str(s.ocr) } : {}),
    }));
  // Going back to an earlier screen: when, and to which one.
  const numberOf = new Map((session.screens ?? []).map((s) => [s?.id, validNumber(s?.n) ? s.n : undefined]));
  const returns = (session.screens ?? [])
    .filter((s) => s?.status === "ready" && s.repeatOf && validNumber(numberOf.get(s.repeatOf)))
    .map((s) => ({ at: s.at, n: numberOf.get(s.repeatOf) }));
  const checkpoints = (session.checkpoints ?? [])
    .filter((c) => c?.status === "ready" || c?.raw?.trim())
    .map((c) => {
      const partial = c.status === "ready" ? null : parseCheckpoint(c.raw);
      return { ...(c.id ? { id: str(c.id, 100) } : {}), from: c.from, to: c.to, title: str(c.title || partial?.title, 200),
        ...(c.coverage && { coverage: cleanCoverage(c.coverage) }),
        points: (c.points?.length ? c.points : partial?.points ?? []).filter(p => typeof p === "string"),
        ...(partial ? { incomplete: true, draft: str(c.raw) } : {}) };
    });
  const answers = (session.answers ?? [])
    .filter((a) => typeof a?.raw === "string" && a.raw.trim())
    .map((a) => ({
      ...(a.id ? { id: str(a.id, 100) } : {}),
      ...(a.utteranceId ? { utteranceId: str(a.utteranceId, 100) } : {}),
      ...(typeof a.sourceKey === "string" ? { sourceKey: str(a.sourceKey, 32) } : {}),
      ...(a.sourceSegments ? { sourceSegments: cleanSegmentIds(a.sourceSegments) } : {}),
      ...(a.sourceRevised === true ? { sourceRevised: true } : {}),
      at: a.at,
      question: str(a.question),
      raw: a.raw,
      ...(a.status !== "ready" ? { incomplete: true } : {}),
      ...(a.truncated === true ? { truncated: true } : {}),
      ...(a.screenLabel ? { screenLabel: str(a.screenLabel, 200) } : {}),
      mode: a.mode,
      ...(a.deep ? { deep: true } : {}),
      ...(Number.isInteger(a.screenN) ? { screenN: a.screenN } : {}),
      ...(Array.isArray(a.sources) && a.sources.length ? { sources: a.sources.filter(source => typeof source?.title === "string")
        .map(source => ({ title: source.title, excerpt: str(source.excerpt), ...(source.docId ? { docId: str(source.docId, 100) } : {}),
          ...(Number.isInteger(source.offset) ? { offset: source.offset } : {}) })) } : {}),
      // The web results an answer cites as [W1]…: their titles and addresses.
      ...(Array.isArray(a.web?.results) && a.web.results.length
        ? {
            web: {
              query: str(a.web.query, 300),
              service: str(a.web.service, 40),
              results: a.web.results
                .filter((r) => typeof r?.url === "string" && /^https?:\/\//.test(r.url))
                .slice(0, 5)
                .map((r) => ({ title: str(r.title, 200), url: str(r.url, 2000) })),
            },
          }
        : {}),
    }));
  const speakers = Object.fromEntries(
    Object.entries(session.speakers ?? {})
      .filter(([k, v]) => /^[A-H]$/.test(k) && v?.name && v.confirmed !== false)
      .map(([k, v]) => [k, { name: str(v.name, 40) }]),
  );
  const times = [
    ...utterances.map((u) => u.at),
    ...screens.map((s) => s.at),
    ...answers.map((a) => a.at),
  ].filter(Number.isFinite);
  const minutes = session.minutes?.data ?? null;
  const firstFinal = utterances.find(finalSpeech);
  return {
    id,
    title:
      str(session.title, 200) ||
      (!outdatedMinutes(session) && minutes?.title) ||
      checkpoints[0]?.title ||
      screens[0]?.title ||
      firstFinal?.zh?.slice(0, 40) ||
      firstFinal?.en.slice(0, 60) ||
      answers[0]?.question.slice(0, 60) ||
      (ui === "en" ? "Meeting" : "会议"),
    startedAt: times.length ? times.reduce((a, b) => Math.min(a, b)) : Date.now(),
    endedAt: times.length ? times.reduce((a, b) => Math.max(a, b)) : Date.now(),
    scene: str(session.scene, 20) || undefined,
    archiveLang: ui,
    minutesTemplate: str(session.minutesTemplate, 24) || undefined,
    meetingLang: str(session.meetingLang, 16) || undefined,
    targetLang: str(session.targetLang, 16) || undefined,
    minutesCoveredTo: Number.isFinite(session.minutes?.coveredTo) ? session.minutes.coveredTo : undefined,
    ...(session.minutes?.sourceStamp && { minutesStamp: str(session.minutes.sourceStamp, 32) }),
    ...(withdrawn.length && { withdrawnUtteranceIds: withdrawn }),
    brief: session.brief?.text ? { topic: str(session.brief.topic, 500), text: str(session.brief.text, 12000) } : undefined,
    utterances,
    screens,
    ...(returns.length ? { returns } : {}),
    checkpoints,
    minutes,
    answers,
    speakers,
    ...(session.speechUsage ? { speechUsage: normalizeSpeechUsage(session.speechUsage) } : {}),
  };
}

// Characters Windows does not allow in a folder name; control characters too.
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const two = (n) => String(n).padStart(2, "0");

/**
 * The folder of a meeting: "2026-11-28 1405 Title", at most 80 characters,
 * valid on Windows, macOS and Linux. It is not renamed when the title
 * changes; the title is the one in meeting.json.
 */
export function folderName(meeting) {
  const d = new Date(meeting.startedAt);
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}`;
  let title = String(meeting.title ?? "")
    .replace(FORBIDDEN, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (RESERVED.test(title)) title = "";
  // Windows drops trailing dots and spaces, so they must not be relied on.
  return `${stamp} ${title}`.slice(0, 80).replace(/[. ]+$/, "");
}
/** `name`, or "name (2)", "name (3)"… when a folder of that name is there already. */
function freeName(root, name) {
  let candidate = name;
  for (let n = 2; existsSync(path.join(root, candidate)); n++) candidate = `${name.slice(0, 74)} (${n})`;
  return candidate;
}
/**
 * A free file name in `dir`: "stem.md", else "stem (2).md"… The number goes
 * before the extension, and names that differ only in case count as taken
 * (Windows and macOS would treat them as one file).
 */
function freeFile(dir, stem, ext) {
  let taken;
  try {
    taken = new Set(readdirSync(dir).map((name) => name.toLowerCase()));
  } catch {
    taken = new Set();
  }
  let candidate = `${stem}${ext}`;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  return candidate;
}
/** Replaces a file in one step, so a reader never sees half of it. */
function writeWhole(file, content) {
  writeAtomic(file, content);
}

// The key order is part of the persisted signature. Use this same input for
// generating minutes and checking whether they are still usable as evidence.
export function archivedMinutesSource(m) {
  const entries = [
    ...m.utterances.filter(finalSpeech).map(u => ({ at: u.at, kind: "speech", who: u.speaker, spk: attributedSpeaker(u), text: u.en })),
    ...m.screens.map(s => ({ at: s.at, kind: "screen", n: s.n, text: [s.title, s.summary, ...(s.points ?? []), s.ocr].filter(Boolean).join("\n") })),
  ].sort((a,b) => a.at - b.at);
  return { entries, notes: archiveNotes(m), answers: m.answers.filter(a => !a.sourceRevised && !a.incomplete), participants: Object.entries(m.speakers)
    .filter(([,p]) => p?.name && p.confirmed !== false).map(([id,p]) => ({ id, name:p.name })), template: m.minutesTemplate || m.scene };
}

export const archivedMinutesSignature = source => createHash("sha256").update(JSON.stringify(source)).digest("hex");

function verifyMinutes(meeting) {
  if (meeting.minutes && meeting.minutesSource &&
      archivedMinutesSignature(archivedMinutesSource(meeting)) !== meeting.minutesSource)
    meeting.minutesOutdated = true;
  else delete meeting.minutesOutdated;
  return meeting;
}

// Parsed meetings by the path of their meeting.json, refreshed when it changes.
const cache = new Map();
/** A meeting.json someone edited or wrote by hand still has every list. */
function complete(meeting) {
  if (!meeting || !validId(meeting.id) || !Array.isArray(meeting.utterances)) return null;
  const speakers = meeting.speakers && typeof meeting.speakers === "object" ? meeting.speakers : {};
  return verifyMinutes(reviseArchive({
    ...meeting,
    title: str(meeting.title, 200) || "会议",
    startedAt: Number.isFinite(meeting.startedAt) ? meeting.startedAt : 0,
    endedAt: Number.isFinite(meeting.endedAt) ? meeting.endedAt : (meeting.startedAt ?? 0),
    utterances: meeting.utterances.map((line) => normalizeSavedLine(line, speakers)),
    screens: Array.isArray(meeting.screens) ? meeting.screens : [],
    checkpoints: Array.isArray(meeting.checkpoints) ? meeting.checkpoints : [],
    answers: Array.isArray(meeting.answers) ? meeting.answers : [],
    speakers,
    minutes: meeting.minutes && typeof meeting.minutes === "object" ? meeting.minutes : null,
    // Older meetings have no recording; a broken description is left out.
    audio: cleanAudio(meeting.audio),
  }));
}
/**
 * Every meeting folder of the library, read fresh: folders the user deleted
 * are gone, renamed ones are found under their new name, and anything that
 * is not a meeting is passed over.
 * @returns {{ folder: string, name: string, entry: { mtime: number, meeting: any, index: any } }[]}
 */
function scan() {
  const root = libraryDir();
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = new Map();
  for (const dirent of entries) {
    if (!dirent.isDirectory()) continue;
    const folder = path.join(root, dirent.name),
      file = path.join(folder, MEETING_FILE);
    try {
      const mtime = statSync(file).mtimeMs;
      let entry = cache.get(file);
      if (entry?.mtime !== mtime) {
        const meeting = complete(JSON.parse(readFileSync(file, "utf8")));
        if (!meeting) continue;
        entry = { mtime, meeting, index: null };
        cache.set(file, entry);
      }
      // A copied folder holds the same meeting twice: the newer copy counts.
      const other = found.get(entry.meeting.id);
      if (!other || other.entry.mtime < mtime) found.set(entry.meeting.id, { folder, name: dirent.name, entry });
    } catch {
      /* not a meeting folder, or one that is being written */
    }
  }
  if (cache.size > found.size + 200) for (const file of cache.keys()) if (!existsSync(file)) cache.delete(file);
  return [...found.values()];
}

/** Every saved meeting. */
export const allMeetings = () => scan().map((found) => found.entry.meeting);
/** The folder a saved meeting is in, or null. */
export const meetingFolder = (id) => (validId(id) ? (scan().find((found) => found.entry.meeting.id === id)?.folder ?? null) : null);

/**
 * Saves (or replaces) a meeting as a folder of the library: meeting.json,
 * the Markdown files, and with `saveScreens` the screenshots that are worth
 * keeping. Returns its summary.
 * @param {{ saveScreens?: boolean, ui?: string, documents?: any[], audioStartAt?: number, checkpointOnly?: boolean, finalizeScreens?: boolean }} [options]
 */
export function archiveMeeting(session, id, {
  saveScreens = false, ui = "zh", documents = [], audioStartAt, checkpointOnly = false, finalizeScreens = false,
} = {}) {
  if (!validId(id)) throw new Error("无效的会议编号。");
  const existing = scan().find((found) => found.entry.meeting.id === id);
  const previous = existing?.entry.meeting;
  session = numberArchivedScreens(session, previous?.screens);
  const compacted = compactMeeting(session, id, ui);
  const format = hasFormat3Fields(session, compacted.utterances) || previous?.format === MEETING_FORMAT_VERSION
    ? MEETING_FORMAT_VERSION
    : 2;
  const meeting = { format, ...compacted };
  // A meeting where only questions were asked and answered is worth keeping too.
  if (!meeting.utterances.length && !meeting.screens.length && !meeting.answers.length && !meeting.checkpoints.length && !meeting.minutes
    && (checkpointOnly || !prepareAudioOnlyMeeting(meeting, audioStartAt, ui)))
    throw new Error("这场会议没有内容，不用保存。");
  const root = libraryDir();
  mkdirSync(root, { recursive: true });
  if (previous) {
    meeting.utterances = withEarlierRows(previous.utterances, meeting.utterances, rowKey.utterances, mergeSavedSpeech)
      .sort((a,b) => a.at - b.at);
    meeting.screens = withEarlierRows(previous.screens, meeting.screens, rowKey.screens).map((s) => ({ ...s })).sort((a,b) => a.n - b.n);
    meeting.checkpoints = withEarlierRows(previous.checkpoints, meeting.checkpoints, rowKey.checkpoints).sort((a,b) => a.from - b.from);
    meeting.answers = withEarlierRows(previous.answers, meeting.answers, rowKey.answers,
      (old, next) => next.incomplete && !old.incomplete && typeof old.raw === "string" && old.raw.startsWith(next.raw) ? old : next
    ).sort((a,b) => b.at - a.at);
    const returns = withEarlierRows(previous.returns ?? [], meeting.returns ?? [], s => JSON.stringify([s.at,s.n]));
    if (returns.length) meeting.returns = returns.sort((a,b) => a.at - b.at);
    for (const [voice, speaker] of Object.entries(previous.speakers)) {
      if (!Object.hasOwn(session.speakers ?? {}, voice) && meeting.utterances.some(u => u.spk === voice))
        meeting.speakers[voice] = speaker;
    }
    meeting.startedAt = Math.min(previous.startedAt, meeting.startedAt);
    meeting.endedAt = Math.max(previous.endedAt, meeting.endedAt);
  }
  if (previous?.minutes && (!meeting.minutes || (previous.minutesCoveredTo ?? 0) > (meeting.minutesCoveredTo ?? 0))) {
    meeting.minutes = previous.minutes;
    meeting.minutesCoveredTo = previous.minutesCoveredTo;
    meeting.minutesSource = previous.minutesSource;
    meeting.minutesStamp = previous.minutesStamp;
  }
  verifyMinutes(reviseArchive(meeting, previous));
  const folder = existing?.folder ?? path.join(root, freeName(root, folderName(meeting)));
  mkdirSync(folder, { recursive: true });

  const byNumber = new Map(meeting.screens.map((s) => [s.n, s]));
  // Only an explicit final opt-out can remove a checkpoint's own images.
  // Never recursively delete a folder that can also hold user files.
  const removePictures = finalizeScreens && !checkpointOnly && !saveScreens;
  if (removePictures || (previous?.screensOptOut && (checkpointOnly || !saveScreens)))
    meeting.screensOptOut = true;
  const destDir = path.join(folder, "screens");
  if ((removePictures || (saveScreens && !meeting.screensOptOut)) && existsSync(destDir) && !lstatSync(destDir).isDirectory())
    throw new Error("无法安全访问截图目录。");
  const removeOwnedPhoto = (screen) => {
    if (validNumber(screen.n) && screen.image === `screens/${String(screen.n).padStart(3, "0")}.jpg`)
      rmSync(path.join(folder, screen.image), { force: true });
  };
  if (removePictures) {
    for (const screen of meeting.screens) {
      delete screen.image;
      delete screen.imageOf;
    }
  }
  for (const old of existing?.entry.meeting.screens ?? []) {
    const screen = byNumber.get(old.n);
    if (removePictures) {
      removeOwnedPhoto(old);
      continue;
    }
    if (screen && typeof old.image === "string" && /^screens\/\d{3,5}\.jpg$/.test(old.image) && existsSync(path.join(folder, old.image)))
      screen.image = old.image;
    else if (screen && Number.isInteger(old.imageOf)) screen.imageOf = old.imageOf;
  }
  // Pictures that should have been kept and could not be: the caller keeps
  // the meeting (and its screenshots) open, so nothing is lost silently.
  let failedScreens = 0;
  if (saveScreens && !meeting.screensOptOut) {
    const cards = (session.screens ?? []).filter((s) => s && validScreenId(s.id) && validNumber(s.n));
    const numberOf = new Map(cards.map((s) => [s.id, s.n]));
    const { keep, replacedBy } = screensToKeep(cards);
    mkdirSync(destDir, { recursive: true });
    for (const screenId of keep) {
      const n = numberOf.get(screenId);
      const screen = byNumber.get(n);
      if (!screen || !validNumber(n) || !validScreenId(screenId)) continue;
      const image = `screens/${String(n).padStart(3, "0")}.jpg`;
      const from = screenFile(screenId),
        to = path.join(folder, image);
      if (!inside(from, screensDir) || !inside(to, destDir)) continue;
      // Pasted screens and pruned ones have no file any more: nothing to keep.
      if (!existsSync(from)) continue;
      const tmp = `${to}.tmp`;
      try {
        // The file made when the screen was captured, as it is.
        copyFileSync(from, tmp);
        renameSync(tmp, to);
        screen.image = image;
        delete screen.imageOf;
      } catch {
        failedScreens++;
      }
    }
    for (const [from, to] of Object.entries(replacedBy)) {
      const screen = byNumber.get(numberOf.get(from)),
        standsFor = byNumber.get(numberOf.get(to));
      if (screen && standsFor?.image && screen.n !== standsFor.n) {
        // A previous checkpoint may already have copied this build-up slide.
        // Remove its own photo before replacing its last reference.
        removeOwnedPhoto(screen);
        delete screen.image;
        screen.imageOf = standsFor.n;
      }
    }
  }
  // The documents added for this meeting only are filed with it, as text,
  // each once: two documents may well share a name.
  const documentsDir = path.join(folder, "documents");
  const filed = existing?.entry.meeting.documents?.filter(
    (d) => typeof d?.file === "string" && inside(path.join(folder, d.file), documentsDir) && existsSync(path.join(folder, d.file)),
  ) ?? [];
  if (documents.length) mkdirSync(documentsDir, { recursive: true });
  for (const doc of documents) {
    const name = str(doc?.name, 200) || "document";
    const docId = typeof doc?.id === "string" ? doc.id.slice(0, 64) : "";
    if (typeof doc?.text !== "string" || filed.some((d) => (d.id && docId ? d.id === docId : d.name === name))) continue;
    // "agenda.txt" is filed as text, so as "agenda.md".
    const base =
      name
        .replace(/\.(txt|md|markdown|pdf|docx|csv|json|log)$/i, "")
        .replace(FORBIDDEN, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60)
        .replace(/[. ]+$/, "") || "document";
    const file = `documents/${freeFile(documentsDir, RESERVED.test(base) ? "document" : base, ".md")}`;
    writeWhole(path.join(folder, file), doc.text);
    filed.push({ ...(docId ? { id: docId } : {}), name, file, chars: doc.text.length });
  }
  if (filed.length) meeting.documents = filed;
  // A recording saved with an earlier save of this meeting stays, while its files do.
  const audio = cleanAudio(previous?.audio);
  if (audio && audio.files.every((file) => existsSync(path.join(folder, file.name)))) meeting.audio = audio;
  writeWhole(path.join(folder, MEETING_FILE), JSON.stringify(meeting));
  for (const [name, text] of Object.entries(meetingFiles(meeting, ui))) writeWhole(path.join(folder, name), text);
  cache.delete(path.join(folder, MEETING_FILE));
  return { ...summaryOf(meeting, path.basename(folder)), failedScreens };
}

export function getMeeting(id) {
  if (!validId(id)) return null;
  return scan().find((found) => found.entry.meeting.id === id)?.entry.meeting ?? null;
}

/** Update only the minutes and their export. Read again after the asynchronous model call. */
export function updateArchivedMinutes(id, patch, ui) {
  const found = scan().find((item) => item.entry.meeting.id === id);
  if (!found) throw new Error("这场会议已移出会议库。");
  const meeting = verifyMinutes({ ...found.entry.meeting, ...patch });
  if (patch.minutes) {
    const lang = meeting.archiveLang ?? ui;
    const markdown = archivedMinutesMarkdown(meeting, lang);
    writeWhole(path.join(found.folder, "minutes.md"), markdown);
  }
  const file = path.join(found.folder, MEETING_FILE);
  writeWhole(file, JSON.stringify(meeting));
  cache.delete(file);
}

/** Moves an uploaded file into place; a library on another drive gets a copy. */
function moveInto(from, to) {
  const tmp = `${to}.tmp`;
  try {
    renameSync(from, tmp);
  } catch {
    copyFileSync(from, tmp);
    rmSync(from, { force: true });
  }
  renameSync(tmp, to);
}

/**
 * Keeps a meeting's recording in its folder: audio.webm (audio-2.webm… when
 * the page was reloaded mid-meeting) and its description in meeting.json.
 * `uploads` are the files as received ({ path, size }), in order; `meta` says
 * their type, their lengths and the meeting stretches they cover. Replaces a
 * recording saved before. Returns the description.
 */
export function saveMeetingAudio(id, uploads, meta) {
  if (!validId(id)) throw new Error("无效的会议编号。");
  const found = scan().find((item) => item.entry.meeting.id === id);
  if (!found) throw new Error("这场会议不存在。");
  const lengths = Array.isArray(meta?.files) ? meta.files : [];
  if (!uploads.length || uploads.length !== lengths.length) throw new Error("录音文件不完整，请重试。");
  const audio = cleanAudio({
    mime: meta?.mime,
    segments: meta?.segments,
    files: uploads.map((file, i) => ({ name: audioFileName(meta?.mime, i), durationSec: lengths[i]?.durationSec, bytes: file.size })),
  });
  if (!audio || audio.files.length !== uploads.length) throw new Error("录音格式不正确。");
  const folder = found.folder;
  for (const [i, file] of uploads.entries()) {
    const to = path.join(folder, audio.files[i].name);
    if (!inside(to, folder)) throw new Error("录音格式不正确。");
    moveInto(file.path, to);
  }
  // Files of an earlier recording that this one does not have.
  for (const old of found.entry.meeting.audio?.files ?? [])
    if (!audio.files.some((file) => file.name === old.name) && AUDIO_FILE.test(old.name)) rmSync(path.join(folder, old.name), { force: true });
  const file = path.join(folder, MEETING_FILE);
  writeWhole(file, JSON.stringify({ ...found.entry.meeting, audio }));
  cache.delete(file);
  return audio;
}

/** Deletes a saved meeting's recording, files and description; the meeting stays. */
export function deleteMeetingAudio(id) {
  const found = validId(id) ? scan().find((item) => item.entry.meeting.id === id) : undefined;
  if (!found) throw new Error("这场会议不存在。");
  const { audio, ...meeting } = found.entry.meeting;
  for (const name of readdirSync(found.folder))
    if (AUDIO_FILE.test(name)) {
      try { unlinkSync(path.join(found.folder, name)); } catch { /* already gone */ }
    }
  const file = path.join(found.folder, MEETING_FILE);
  if (audio) {
    writeWhole(file, JSON.stringify(meeting));
    cache.delete(file);
  }
}

/** A file of a saved meeting's recording: its path and type, or null. */
export function meetingAudioFile(id, name) {
  if (!validId(id) || typeof name !== "string" || !AUDIO_FILE.test(name)) return null;
  const found = scan().find((item) => item.entry.meeting.id === id);
  const listed = found?.entry.meeting.audio?.files.find((file) => file.name === name);
  if (!listed) return null;
  const file = path.join(found.folder, name);
  if (!inside(file, found.folder) || !existsSync(file)) return null;
  return { file, type: found.entry.meeting.audio.mime.split(";")[0] };
}

/** Deletes a meeting: its whole folder, pictures and Markdown files included. */
export function deleteMeeting(id) {
  if (!validId(id)) throw new Error("无效的会议编号。");
  const root = path.resolve(libraryDir());
  for (const found of scan()) {
    if (found.entry.meeting.id !== id) continue;
    // Only ever a folder directly inside the library.
    if (path.dirname(path.resolve(found.folder)) !== root) continue;
    rmSync(found.folder, { recursive: true, force: true });
    cache.delete(path.join(found.folder, MEETING_FILE));
  }
}

function summaryOf(m, folder) {
  const minutes = outdatedMinutes(m) ? null : m.minutes;
  return {
    id: m.id,
    title: m.title,
    startedAt: m.startedAt,
    endedAt: m.endedAt,
    scene: m.scene,
    lines: m.utterances.length,
    screens: m.screens.length,
    images: m.screens.filter((s) => s.image).length,
    answers: m.answers?.length ?? 0,
    documents: m.documents?.length ?? 0,
    hasMinutes: !!minutes,
    ...(m.audio ? { audioSec: Math.round(m.audio.durationSec) } : {}),
    participants: Object.values(m.speakers ?? {}).map((s) => s.name).filter(Boolean),
    summary: speakerText(minutes?.summary?.[0] ?? m.checkpoints?.[0]?.title ?? "", m.speakers, m.archiveLang),
    folder,
  };
}

/** Newest first. */
export function listMeetings() {
  return scan()
    .map((found) => summaryOf(found.entry.meeting, found.name))
    .sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Meetings saved before they had folders (data/meetings/*.json) become
 * folders of the library, once; the old folder is kept as meetings.migrated.
 * Returns how many were moved.
 */
export function migrateMeetings() {
  let files;
  try {
    files = readdirSync(oldMeetingsDir).filter((f) => /^[a-z0-9_]{6,64}\.json$/i.test(f));
  } catch {
    return 0;
  }
  const ui = settings({ raw: true }).targetLang === "zh" ? "zh" : "en";
  const saved = new Map(scan().map((found) => [found.entry.meeting.id, found]));
  // Moved only once every file of it is there: a move cut short is finished.
  const done = (id) => {
    const found = saved.get(id);
    return !!found && Object.keys(meetingFiles(found.entry.meeting, ui)).every((name) => existsSync(path.join(found.folder, name)));
  };
  // A file that can never be moved (empty, broken, a meeting with nothing in
  // it) is kept beside the data instead of holding the whole folder back.
  const setAside = (file) => {
    const aside = path.join(dataDir, "meetings.unreadable");
    mkdirSync(aside, { recursive: true });
    const target = existsSync(path.join(aside, file)) ? `${Date.now()}-${file}` : file;
    renameSync(path.join(oldMeetingsDir, file), path.join(aside, target));
  };
  let moved = 0,
    left = 0;
  for (const file of files) {
    let old;
    try {
      old = JSON.parse(readFileSync(path.join(oldMeetingsDir, file), "utf8"));
    } catch (error) {
      try {
        // Could not be read just now (in use, no access): tried again next time.
        if (!(error instanceof SyntaxError)) throw error;
        setAside(file);
      } catch {
        left++;
      }
      continue;
    }
    try {
      if (!validId(old?.id)) {
        setAside(file);
        continue;
      }
      if (done(old.id)) continue;
      const session = {
        ...old,
        // Already in the saved form: its lists are taken as they are.
        screens: (old.screens ?? []).map((s) => ({ ...s, status: "ready" })),
        checkpoints: (old.checkpoints ?? []).map((c) => ({ ...c, status: "ready" })),
        answers: (old.answers ?? []).map((a) => ({ ...a, status: "ready" })),
        minutes: old.minutes ? { data: old.minutes } : null,
        brief: old.brief,
      };
      const kept = compactMeeting(session, old.id);
      if (!kept.utterances.length && !kept.screens.length && !kept.answers.length) {
        setAside(file);
        continue;
      }
      archiveMeeting(session, old.id, { ui });
      moved++;
    } catch {
      // The library could not be written to.
      left++;
    }
  }
  // Anything left behind is tried again on the next start.
  if (left) return moved;
  const kept = path.join(dataDir, "meetings.migrated");
  try {
    renameSync(oldMeetingsDir, existsSync(kept) ? `${kept}.${Date.now()}` : kept);
  } catch {
    /* in use: it is looked at again on the next start, and nothing is moved twice */
  }
  return moved;
}
migrateMeetings();

const clock = (at) => new Date(at).toLocaleTimeString("en-GB", { hour12: false });

/**
 * Searchable passages of a meeting: each sentence, screen, note, decision and
 * action item, with where it came from.
 */
export function passages(m) {
  // `who` is for the model's prompts; the page labels a passage from the
  // fields beside it (speaker, voice, name, screen number), in its own language.
  const out = [];
  for (const u of m.utterances) {
    if (!finalSpeech(u)) continue;
    const spk = attributedSpeaker(u);
    const name = attributedName(u, m.speakers);
    const who = u.speaker === "me" ? "我" : name || (spk ? `对方 ${spk}` : u.speaker === "them" ? "对方" : "");
    out.push({ kind: "speech", at: u.at, who,
      ...(u.speaker === "me" || u.speaker === "them" ? { speaker: u.speaker } : {}),
      ...(spk ? { spk } : {}), ...(name ? { name } : {}),
      text: u.en, translation: u.translatedWithNext ? undefined : u.zh });
  }
  for (const s of m.screens)
    out.push({
      kind: "screen",
      at: s.at,
      who: `画面 ${s.n}`,
      n: s.n,
      text: [s.title, s.summary, ...s.points].filter(Boolean).join(" · "),
      extra: s.ocr,
    });
  for (const c of m.checkpoints ?? [])
    out.push({ kind: "note", at: c.from, who: "小结", text: speakerText([c.title, ...c.points].join(" · "), m.speakers, m.archiveLang) });
  const minutes = m.minutes && !outdatedMinutes(m) ? displayMinutes(m.minutes, m.speakers, m.archiveLang) : null;
  if (minutes) {
    for (const d of minutes.decisions ?? [])
      out.push({ kind: "decision", at: m.endedAt, who: "决定", text: d });
    for (const a of minutes.actions ?? [])
      out.push({
        kind: "action",
        at: m.endedAt,
        who: "行动项",
        text: `${ownerLabel(a.owner)}: ${a.task}${a.due || a.dueText ? ` (${[a.due, a.dueText].filter(Boolean).join(" / ")})` : ""}`,
      });
    for (const q of minutes.open ?? [])
      out.push({ kind: "open", at: m.endedAt, who: "待解决", text: q });
  }
  return out;
}

const K1 = 1.2,
  B = 0.75;
function indexOf(meeting) {
  const list = passages(meeting).map((p) => {
    const tokens = tokenize(`${p.text} ${p.translation ?? ""} ${p.extra ?? ""}`);
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { ...p, tf, length: tokens.length };
  });
  return list;
}

/**
 * The passages across meetings that best match `query`, best first.
 * @param {string} query
 * @param {{ limit?: number, meetings?: any[] }} [options] meetings to search
 *   (default: all saved ones)
 */
export function searchMeetings(query, { limit = 20, meetings } = {}) {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length) return [];
  const saved = scan();
  const pool = meetings ?? saved.map((found) => found.entry.meeting);
  const docs = [];
  for (const m of pool) {
    // A saved meeting keeps its index until its file changes.
    const entry = saved.find((found) => found.entry.meeting === m)?.entry;
    const index = entry ? (entry.index ??= indexOf(m)) : indexOf(m);
    for (const p of index) docs.push({ m, p });
  }
  if (!docs.length) return [];
  const avg = docs.reduce((n, d) => n + d.p.length, 0) / docs.length || 1;
  const df = new Map(terms.map((t) => [t, docs.filter((d) => d.p.tf.has(t)).length]));
  const scored = [];
  for (const { m, p } of docs) {
    let score = 0;
    for (const t of terms) {
      const f = p.tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (docs.length - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * p.length) / avg));
    }
    // Decisions, action items and screens say a lot in few words.
    if (score && ["decision", "action", "open", "screen", "note"].includes(p.kind)) score *= 1.15;
    if (score > 0)
      scored.push({
        meetingId: m.id,
        meetingTitle: m.title,
        startedAt: m.startedAt,
        ...(m.current ? { current: true } : {}),
        kind: p.kind,
        at: p.at,
        time: clock(p.at),
        who: p.who,
        ...(p.speaker ? { speaker: p.speaker } : {}),
        ...(p.spk ? { spk: p.spk } : {}),
        ...(p.name ? { name: p.name } : {}),
        ...(p.n ? { n: p.n } : {}),
        text: p.kind === "screen" ? screenSearchExcerpt(p.text, p.extra, terms, tokenize) : p.text,
        translation: p.translation,
        score: Math.round(score * 100) / 100,
      });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** A checkpoint is the prefix of the current meeting, not a second result.
 * Keep evicted rows, but prefer corrections and new speech from the live window. */
export function includeCurrentMeeting(saved, live, ui = "zh") {
  if (!live || !hasArchiveContent(live)) return saved;
  const id = live.meetingId || "current_meeting";
  const prior = saved.find((m) => m.id === id);
  const current = compactMeeting(numberArchivedScreens(live, prior?.screens), id, ui);
  if (prior) {
    for (const [field, key] of Object.entries(rowKey))
      current[field] = withEarlierRows(prior[field] ?? [], current[field], key, field === "utterances" ? mergeSavedSpeech : undefined);
    if (!current.minutes && prior.minutes) {
      current.minutes = prior.minutes;
      current.minutesCoveredTo = prior.minutesCoveredTo;
      current.minutesSource = prior.minutesSource;
      current.minutesStamp = prior.minutesStamp;
    }
    current.speakers = { ...prior.speakers, ...current.speakers };
    current.startedAt = Math.min(prior.startedAt, current.startedAt);
    current.endedAt = Math.max(prior.endedAt, current.endedAt);
  }
  verifyMinutes(reviseArchive(current, prior));
  return [{ ...current, current: true }, ...saved.filter((m) => m.id !== id)];
}

/** The meeting in progress (data/session.json), as a searchable meeting. */
export function currentMeeting(ui = "zh") {
  const session = readJson("session.json", null);
  if (!session?.utterances?.length) return null;
  const meeting = compactMeeting(session, session.meetingId || "current_meeting", ui);
  // Marked, not renamed: the page says "this meeting" in its own language.
  return { ...meeting, current: true };
}
