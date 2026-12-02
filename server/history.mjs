// Past meetings: each finished meeting is a folder in the library (see
// library.mjs) with meeting.json, Markdown files to read, and optionally the
// screenshots. Meetings are searchable across the library (BM25 over what was
// said, shown, noted and decided), for questions about earlier meetings and
// for pre-meeting briefs.
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { dataDir, readJson, settings } from "./config.mjs";
import { tokenize } from "./knowledge.mjs";
import { libraryDir } from "./library.mjs";
import { screenFile, screensDir, validScreenId } from "./screens.mjs";
import { meetingFiles } from "../src/lib/meeting-markdown.mjs";
import { ownerLabel } from "../src/lib/minutes.mjs";
import { screensToKeep } from "../src/lib/screen-keep.mjs";
import { normalizeSpeechUsage } from "../src/lib/speech-usage.mjs";

/** Where meetings were kept before they had folders: one JSON file each. */
export const oldMeetingsDir = path.join(dataDir, "meetings");
const MEETING_FILE = "meeting.json";
const validId = (id) => typeof id === "string" && /^[a-z0-9_]{6,64}$/i.test(id);
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const validScreenNum = (n) => Number.isInteger(n) && n >= 1 && n <= 99999;
const withinDir = (dir, target) => {
  const rel = path.relative(path.resolve(dir), path.resolve(target));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/**
 * What a meeting keeps: its text, trimmed to what search, questions, briefs
 * and the replay use. Screenshots are added by archiveMeeting when asked for.
 */
export function compactMeeting(session, id) {
  const utterances = (session.utterances ?? [])
    .filter((u) => u && typeof u.en === "string" && Number.isFinite(u.at))
    .slice(-4000)
    .map((u) => ({
      at: u.at,
      en: str(u.en, 4000),
      ...(u.zh && u.status !== "translating" ? { zh: str(u.zh, 4000) } : {}),
      ...(u.speaker === "me" || u.speaker === "them" ? { speaker: u.speaker } : {}),
      ...(typeof u.spk === "string" && /^[A-H]$/.test(u.spk) ? { spk: u.spk } : {}),
      ...(u.lang ? { lang: str(u.lang, 8) } : {}),
      ...(u.tl ? { tl: str(u.tl, 8) } : {}),
      ...(u.isQuestion ? { isQuestion: true } : {}),
      ...(u.addressed ? { addressed: true } : {}),
    }));
  const screens = (session.screens ?? [])
    .filter((s) => s?.status === "ready" && !s.repeatOf && validScreenNum(s.n))
    .map((s) => ({
      at: s.at,
      n: s.n,
      title: str(s.title, 200),
      summary: str(s.summary, 1000),
      points: (s.points ?? []).map((p) => str(p, 400)).slice(0, 12),
      ...(s.ocr ? { ocr: str(s.ocr, 4000) } : {}),
    }));
  // Going back to an earlier screen: when, and to which one.
  const numberOf = new Map((session.screens ?? []).map((s) => [s?.id, validScreenNum(s?.n) ? s.n : undefined]));
  const returns = (session.screens ?? [])
    .filter((s) => s?.status === "ready" && s.repeatOf && numberOf.get(s.repeatOf))
    .map((s) => ({ at: s.at, n: numberOf.get(s.repeatOf) }));
  const checkpoints = (session.checkpoints ?? [])
    .filter((c) => c?.status === "ready")
    .map((c) => ({ from: c.from, to: c.to, title: str(c.title, 200), points: (c.points ?? []).map((p) => str(p, 400)) }));
  const answers = (session.answers ?? [])
    .filter((a) => a?.status === "ready" && a.raw)
    .slice(0, 100)
    .map((a) => ({
      at: a.at,
      question: str(a.question, 1000),
      raw: str(a.raw, 4000),
      mode: a.mode,
      ...(a.deep ? { deep: true } : {}),
      ...(Number.isInteger(a.screenN) ? { screenN: a.screenN } : {}),
    }));
  const speakers = Object.fromEntries(
    Object.entries(session.speakers ?? {})
      .filter(([k, v]) => /^[A-H]$/.test(k) && v?.name)
      .map(([k, v]) => [k, { name: str(v.name, 40) }]),
  );
  const times = [
    ...utterances.map((u) => u.at),
    ...screens.map((s) => s.at),
    ...(!utterances.length && !screens.length ? answers.map((a) => a.at) : []),
  ].filter(Number.isFinite);
  const minutes = session.minutes?.data ?? null;
  return {
    id,
    title:
      str(session.title, 200) ||
      minutes?.title ||
      checkpoints[0]?.title ||
      screens[0]?.title ||
      utterances[0]?.zh?.slice(0, 40) ||
      utterances[0]?.en.slice(0, 60) ||
      answers.at(-1)?.question.slice(0, 60) ||
      "会议",
    startedAt: times.length ? Math.min(...times) : Date.now(),
    endedAt: times.length ? Math.max(...times) : Date.now(),
    scene: str(session.scene, 20) || undefined,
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
/** Replaces a file in one step, so a reader never sees half of it. */
function writeWhole(file, content) {
  writeFileSync(`${file}.tmp`, content, "utf8");
  renameSync(`${file}.tmp`, file);
}

// Parsed meetings by the path of their meeting.json, refreshed when it changes.
const cache = new Map();
/** A meeting.json someone edited or wrote by hand still has every list. */
function complete(meeting) {
  if (!meeting || !validId(meeting.id) || !Array.isArray(meeting.utterances)) return null;
  return {
    ...meeting,
    title: str(meeting.title, 200) || "会议",
    startedAt: Number.isFinite(meeting.startedAt) ? meeting.startedAt : 0,
    endedAt: Number.isFinite(meeting.endedAt) ? meeting.endedAt : (meeting.startedAt ?? 0),
    screens: Array.isArray(meeting.screens) ? meeting.screens : [],
    checkpoints: Array.isArray(meeting.checkpoints) ? meeting.checkpoints : [],
    answers: Array.isArray(meeting.answers) ? meeting.answers : [],
    speakers: meeting.speakers && typeof meeting.speakers === "object" ? meeting.speakers : {},
    minutes: meeting.minutes && typeof meeting.minutes === "object" ? meeting.minutes : null,
  };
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
 * @param {{ saveScreens?: boolean, ui?: string }} [options] `ui`: the language of the Markdown files
 */
export function archiveMeeting(session, id, { saveScreens = false, ui = "zh", documents = [] } = {}) {
  if (!validId(id)) throw new Error("无效的会议编号。");
  const meeting = { format: 2, ...compactMeeting(session, id) };
  if (!meeting.utterances.length && !meeting.screens.length && !meeting.answers.length)
    throw new Error("这场会议没有内容，不用保存。");
  const root = libraryDir();
  mkdirSync(root, { recursive: true });
  const existing = scan().find((found) => found.entry.meeting.id === id);
  const folder = existing?.folder ?? path.join(root, freeName(root, folderName(meeting)));
  mkdirSync(folder, { recursive: true });

  const byNumber = new Map(meeting.screens.map((s) => [s.n, s]));
  // Pictures kept by an earlier save of this meeting stay.
  for (const old of existing?.entry.meeting.screens ?? []) {
    const screen = byNumber.get(old.n);
    if (screen && typeof old.image === "string" && /^screens\/\d{3,5}\.jpg$/.test(old.image) && existsSync(path.join(folder, old.image)))
      screen.image = old.image;
    else if (screen && Number.isInteger(old.imageOf)) screen.imageOf = old.imageOf;
  }
  if (saveScreens) {
    const cards = (session.screens ?? []).filter((s) => s && validScreenId(s.id) && validScreenNum(s.n));
    const numberOf = new Map(cards.map((s) => [s.id, s.n]));
    const { keep, replacedBy } = screensToKeep(cards);
    const destDir = path.join(folder, "screens");
    mkdirSync(destDir, { recursive: true });
    for (const screenId of keep) {
      const n = numberOf.get(screenId);
      const screen = byNumber.get(n);
      if (!validScreenNum(n) || !validScreenId(screenId)) continue;
      const image = `screens/${String(n).padStart(3, "0")}.jpg`;
      const dest = path.join(folder, image);
      if (!withinDir(destDir, dest)) continue;
      const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
      try {
        const src = screenFile(screenId);
        if (!withinDir(screensDir, src)) continue;
        // The file made when the screen was captured, as it is.
        copyFileSync(src, tmp, fsConstants.COPYFILE_EXCL);
        renameSync(tmp, dest);
        if (screen) screen.image = image;
      } catch {
        rmSync(tmp, { force: true });
        /* pasted screens and pruned ones have no file any more */
      }
    }
    for (const [from, to] of Object.entries(replacedBy)) {
      const screen = byNumber.get(numberOf.get(from)),
        standsFor = byNumber.get(numberOf.get(to));
      if (screen && standsFor?.image) {
        delete screen.image;
        screen.imageOf = standsFor.n;
      }
    }
  }
  // The documents added for this meeting only are filed with it, as text.
  const docsRoot = path.join(folder, "documents");
  const filed = existing?.entry.meeting.documents?.filter(
    (d) => typeof d?.file === "string" && withinDir(docsRoot, path.join(folder, d.file)) && existsSync(path.join(folder, d.file)),
  ) ?? [];
  if (documents.length) mkdirSync(path.join(folder, "documents"), { recursive: true });
  for (const doc of documents) {
    const name = str(doc?.name, 200) || "document";
    if (typeof doc?.text !== "string" || filed.some((d) => d.name === name)) continue;
    const base = name.replace(FORBIDDEN, " ").replace(/\s+/g, " ").trim().slice(0, 60).replace(/[. ]+$/, "") || "document";
    const file = `documents/${freeName(path.join(folder, "documents"), `${RESERVED.test(base) ? "document" : base}.md`)}`;
    writeWhole(path.join(folder, file), doc.text);
    filed.push({ name, file, chars: doc.text.length });
  }
  if (filed.length) meeting.documents = filed;
  writeWhole(path.join(folder, MEETING_FILE), JSON.stringify(meeting));
  for (const [name, text] of Object.entries(meetingFiles(meeting, ui))) writeWhole(path.join(folder, name), text);
  cache.delete(path.join(folder, MEETING_FILE));
  return summaryOf(meeting, path.basename(folder));
}

export function getMeeting(id) {
  if (!validId(id)) return null;
  return scan().find((found) => found.entry.meeting.id === id)?.entry.meeting ?? null;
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
    hasMinutes: !!m.minutes,
    participants: Object.values(m.speakers ?? {}).map((s) => s.name).filter(Boolean),
    summary: m.minutes?.summary?.[0] ?? m.checkpoints?.[0]?.title ?? "",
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
  const present = new Set(allMeetings().map((m) => m.id));
  let moved = 0,
    left = 0;
  for (const file of files) {
    try {
      const old = JSON.parse(readFileSync(path.join(oldMeetingsDir, file), "utf8"));
      if (!validId(old?.id) || present.has(old.id)) continue;
      // Already in the saved form: its lists are taken as they are.
      archiveMeeting(
        {
          ...old,
          screens: (old.screens ?? []).map((s) => ({ ...s, status: "ready" })),
          checkpoints: (old.checkpoints ?? []).map((c) => ({ ...c, status: "ready" })),
          answers: (old.answers ?? []).map((a) => ({ ...a, status: "ready" })),
          minutes: old.minutes ? { data: old.minutes } : null,
          brief: old.brief,
        },
        old.id,
        { ui },
      );
      moved++;
    } catch {
      // Could not be read, or the library could not be written to.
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
  const who = (u) =>
    u.speaker === "me"
      ? "我"
      : u.spk
        ? m.speakers?.[u.spk]?.name || `对方 ${u.spk}`
        : u.speaker === "them"
          ? "对方"
          : "";
  const out = [];
  for (const u of m.utterances)
    out.push({ kind: "speech", at: u.at, who: who(u), text: u.en, translation: u.zh });
  for (const s of m.screens)
    out.push({
      kind: "screen",
      at: s.at,
      who: `画面 ${s.n}`,
      text: [s.title, s.summary, ...s.points].filter(Boolean).join(" · "),
      extra: s.ocr,
    });
  for (const c of m.checkpoints ?? [])
    out.push({ kind: "note", at: c.from, who: "小结", text: [c.title, ...c.points].join(" · ") });
  const minutes = m.minutes;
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
        kind: p.kind,
        at: p.at,
        time: clock(p.at),
        who: p.who,
        text: p.text,
        translation: p.translation,
        score: Math.round(score * 100) / 100,
      });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** The meeting in progress (data/session.json), as a searchable meeting. */
export function currentMeeting() {
  const session = readJson("session.json", null);
  if (!session?.utterances?.length) return null;
  const meeting = compactMeeting(session, session.meetingId || "current_meeting");
  return { ...meeting, title: `${meeting.title}（本场）` };
}
