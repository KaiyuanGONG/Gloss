// Past meetings: each finished meeting is kept as one JSON file, searchable
// across meetings (BM25 over what was said, shown, noted and decided), for
// questions about earlier meetings and for pre-meeting briefs.
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import path from "node:path";
import { dataDir, readJson } from "./config.mjs";
import { tokenize } from "./knowledge.mjs";
import { ownerLabel } from "../src/lib/minutes.mjs";

export const meetingsDir = path.join(dataDir, "meetings");
const validId = (id) => typeof id === "string" && /^[a-z0-9_]{6,64}$/i.test(id);
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * What a meeting keeps: text only (no screenshots), trimmed to what search,
 * questions and briefs use.
 */
export function compactMeeting(session, id) {
  const utterances = (session.utterances ?? [])
    .filter((u) => u && typeof u.en === "string" && Number.isFinite(u.at))
    .slice(-4000)
    .map((u) => ({
      at: u.at,
      en: str(u.en, 4000),
      ...(u.zh ? { zh: str(u.zh, 4000) } : {}),
      ...(u.speaker === "me" || u.speaker === "them" ? { speaker: u.speaker } : {}),
      ...(typeof u.spk === "string" && /^[A-H]$/.test(u.spk) ? { spk: u.spk } : {}),
      ...(u.lang ? { lang: str(u.lang, 8) } : {}),
    }));
  const screens = (session.screens ?? [])
    .filter((s) => s?.status === "ready" && !s.repeatOf)
    .map((s) => ({
      at: s.at,
      n: s.n,
      title: str(s.title, 200),
      summary: str(s.summary, 1000),
      points: (s.points ?? []).map((p) => str(p, 400)).slice(0, 12),
      ...(s.ocr ? { ocr: str(s.ocr, 4000) } : {}),
    }));
  const checkpoints = (session.checkpoints ?? [])
    .filter((c) => c?.status === "ready")
    .map((c) => ({ from: c.from, to: c.to, title: str(c.title, 200), points: (c.points ?? []).map((p) => str(p, 400)) }));
  const answers = (session.answers ?? [])
    .filter((a) => a?.status === "ready" && a.raw)
    .slice(0, 100)
    .map((a) => ({ at: a.at, question: str(a.question, 1000), raw: str(a.raw, 4000), mode: a.mode }));
  const speakers = Object.fromEntries(
    Object.entries(session.speakers ?? {})
      .filter(([k, v]) => /^[A-H]$/.test(k) && v?.name)
      .map(([k, v]) => [k, { name: str(v.name, 40) }]),
  );
  const times = [
    ...utterances.map((u) => u.at),
    ...screens.map((s) => s.at),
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
      "会议",
    startedAt: times.length ? Math.min(...times) : Date.now(),
    endedAt: times.length ? Math.max(...times) : Date.now(),
    scene: str(session.scene, 20) || undefined,
    brief: session.brief?.text ? { topic: str(session.brief.topic, 500), text: str(session.brief.text, 12000) } : undefined,
    utterances,
    screens,
    checkpoints,
    minutes,
    answers,
    speakers,
  };
}

const fileOf = (id) => path.join(meetingsDir, `${id}.json`);

/** Saves (or replaces) a meeting. Returns its summary. */
export function archiveMeeting(session, id) {
  if (!validId(id)) throw new Error("无效的会议编号。");
  const meeting = compactMeeting(session, id);
  if (!meeting.utterances.length && !meeting.screens.length)
    throw new Error("这场会议没有内容，不用保存。");
  mkdirSync(meetingsDir, { recursive: true });
  writeFileSync(`${fileOf(id)}.tmp`, JSON.stringify(meeting), "utf8");
  renameSync(`${fileOf(id)}.tmp`, fileOf(id));
  cache.delete(id);
  return summaryOf(meeting);
}

// Parsed meetings by id, refreshed when their file changes.
const cache = new Map();
export function getMeeting(id) {
  if (!validId(id)) return null;
  try {
    const mtime = statSync(fileOf(id)).mtimeMs;
    const hit = cache.get(id);
    if (hit?.mtime === mtime) return hit.meeting;
    const meeting = JSON.parse(readFileSync(fileOf(id), "utf8"));
    cache.set(id, { mtime, meeting, index: null });
    return meeting;
  } catch {
    return null;
  }
}

export function deleteMeeting(id) {
  if (!validId(id)) throw new Error("无效的会议编号。");
  rmSync(fileOf(id), { force: true });
  cache.delete(id);
}

function summaryOf(m) {
  return {
    id: m.id,
    title: m.title,
    startedAt: m.startedAt,
    endedAt: m.endedAt,
    scene: m.scene,
    lines: m.utterances.length,
    screens: m.screens.length,
    hasMinutes: !!m.minutes,
    participants: Object.values(m.speakers ?? {}).map((s) => s.name),
    summary: m.minutes?.summary?.[0] ?? m.checkpoints?.[0]?.title ?? "",
  };
}

/** Newest first. */
export function listMeetings() {
  let files = [];
  try {
    files = readdirSync(meetingsDir).filter((f) => /^[a-z0-9_]{6,64}\.json$/i.test(f));
  } catch {
    return [];
  }
  return files
    .map((f) => getMeeting(f.replace(/\.json$/, "")))
    .filter(Boolean)
    .map(summaryOf)
    .sort((a, b) => b.startedAt - a.startedAt);
}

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
  const pool = meetings ?? listMeetings().map((s) => getMeeting(s.id)).filter(Boolean);
  const docs = [];
  for (const m of pool) {
    let index;
    const cached = cache.get(m.id);
    if (cached?.meeting === m) index = cached.index ??= indexOf(m);
    else index = indexOf(m);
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
