// Meeting recordings: the timeline that maps a moment of the meeting (wall
// clock, ms) to a second of its recording, with the paused stretches left out,
// and the checks both runtimes apply to a recording's description. The local
// server, the browser-only runtime, the replay player and the tests share it,
// so it uses no DOM and no node: modules.

/** File extension of each recording type the browsers make. */
export const AUDIO_TYPES = { "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg" };
/** A recording continued after the page was reloaded is a second file; at most this many. */
export const MAX_AUDIO_FILES = 64;
/** Playing a line starts a little early, so its first word is whole. */
export const AUDIO_LEAD_SEC = 0.25;
/** The file names a recording may have inside a meeting's folder. */
export const AUDIO_FILE = /^audio(?:-(?:[2-9]|[1-5]\d|6[0-4]))?\.(?:webm|m4a|ogg)$/;

const MIME = /^audio\/(?:webm|mp4|ogg)(?:;\s*codecs="?[\w.,-]+"?)?$/i;
const round = (n) => Math.round(n * 1000) / 1000;
const finite = (n) => typeof n === "number" && Number.isFinite(n);

/** Only the explicit recording save flow can reserve an otherwise empty
 * meeting for its following audio PUT. Checkpoints never create empty rows. */
export function prepareAudioOnlyMeeting(meeting, audioStartAt, ui) {
  const now = Date.now();
  if (!Number.isSafeInteger(audioStartAt) || audioStartAt <= 0 || audioStartAt > now) return false;
  meeting.startedAt = audioStartAt;
  meeting.endedAt = now;
  if (meeting.title === (ui === "en" ? "Meeting" : "会议"))
    meeting.title = ui === "en" ? "Meeting recording" : "会议录音";
  return true;
}

/** "audio/webm;codecs=opus" → "audio/webm"; "" for anything else. */
export function audioBaseType(mime) {
  if (typeof mime !== "string" || mime.length > 80 || !MIME.test(mime.trim())) return "";
  return mime.trim().split(";")[0].toLowerCase();
}

/** "audio.webm" for the first file of a recording, "audio-2.webm" for the next. */
export function audioFileName(mime, index = 0) {
  const ext = AUDIO_TYPES[audioBaseType(mime)];
  if (!ext || !Number.isInteger(index) || index < 0 || index >= MAX_AUDIO_FILES) return "";
  return index ? `audio-${index + 1}.${ext}` : `audio.${ext}`;
}

/**
 * The stretches that were recorded (wall clock, ms; pauses left out) as the
 * timeline of the recording: where each one starts in it, in seconds.
 * Stretches are put in order; one that overlaps the one before is cut.
 * @param {{ fromAt: number, toAt: number }[]} intervals
 * @returns {{ fromAt: number, toAt: number, offsetSec: number }[]}
 */
export function audioSegments(intervals) {
  const sorted = (Array.isArray(intervals) ? intervals : [])
    .filter((s) => s && finite(s.fromAt) && finite(s.toAt) && s.toAt > s.fromAt)
    .map((s) => ({ fromAt: s.fromAt, toAt: s.toAt }))
    .sort((a, b) => a.fromAt - b.fromAt);
  const out = [];
  let offset = 0;
  for (const s of sorted) {
    const previous = out.at(-1);
    const fromAt = previous ? Math.max(s.fromAt, previous.toAt) : s.fromAt;
    if (s.toAt <= fromAt) continue;
    out.push({ fromAt, toAt: s.toAt, offsetSec: round(offset) });
    offset += (s.toAt - fromAt) / 1000;
  }
  return out;
}

/** Seconds of sound the timeline covers. */
export function audioDuration(segments) {
  const last = segments?.at?.(-1);
  return last ? round(last.offsetSec + (last.toAt - last.fromAt) / 1000) : 0;
}

/**
 * The second of the recording that a moment of the meeting maps to. A moment
 * while recording was paused maps to where it resumed; before the start, to 0;
 * after the end, to the end.
 */
export function audioSecondAt(segments, at) {
  if (!segments?.length || !finite(at)) return 0;
  for (const s of segments) {
    if (at < s.fromAt) return s.offsetSec;
    if (at <= s.toAt) return round(s.offsetSec + (at - s.fromAt) / 1000);
  }
  return audioDuration(segments);
}

/** The moment of the meeting (wall clock, ms) at a second of the recording. */
export function meetingTimeAt(segments, sec) {
  if (!segments?.length) return 0;
  const second = finite(sec) ? Math.max(0, sec) : 0;
  for (const s of segments) {
    const length = (s.toAt - s.fromAt) / 1000;
    if (second <= s.offsetSec + length) return s.fromAt + Math.max(0, second - s.offsetSec) * 1000;
  }
  return segments.at(-1).toAt;
}

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/** About how long a line takes to say, from its words (or characters), 1 to 8 seconds. */
export function spokenMs(text) {
  const value = typeof text === "string" ? text : "";
  const wide = value.match(WIDE)?.length ?? 0;
  const words = value.replace(WIDE, " ").split(/\s+/).filter(Boolean).length;
  return Math.round(Math.min(8000, Math.max(1000, (wide / 4.5 + words / 2.6) * 1000)));
}

/**
 * When a line began to be said. `spokenAt` comes from the audio segment it was
 * recognized from; a line without it (the browser's own recognizer) is
 * estimated back from when it was heard. `at` alone is when its text arrived,
 * after recognition, so it is later than the words.
 * @param {{ at: number, en?: string, spokenAt?: number, heardAt?: number }} line
 */
export function lineStart(line) {
  if (finite(line?.spokenAt)) return line.spokenAt;
  const end = finite(line?.heardAt) ? line.heardAt : line?.at;
  return finite(end) ? end - spokenMs(line.en) : 0;
}

/** Where playing a line starts: its first words in the recording, a little early. */
export function lineSeekSecond(segments, line, lead = AUDIO_LEAD_SEC) {
  return round(Math.max(0, audioSecondAt(segments, lineStart(line)) - lead));
}

/** Whether a line was said while the recording ran (not before it began or during a pause). */
export function lineRecorded(segments, line) {
  const start = lineStart(line);
  return !!segments?.some((s) => start >= s.fromAt - 2000 && start <= s.toAt + 1000);
}

/**
 * The line heard at a second of the recording: the last one that had started
 * by then, or -1. `starts` are the lines' start times in order (see lineStarts).
 */
export function lineIndexAt(segments, starts, sec) {
  if (!segments?.length || !starts.length) return -1;
  const at = meetingTimeAt(segments, sec) + 150;
  let lo = 0, hi = starts.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= at) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/** The start of every line, never earlier than the one before (lines are listed in order). */
export function lineStarts(lines) {
  let latest = -Infinity;
  return (lines ?? []).map((line) => (latest = Math.max(latest, lineStart(line))));
}

/**
 * Which file of a recording holds a second of it, and the second inside that
 * file. Recordings are one file unless the page was reloaded mid-meeting.
 */
export function audioFileAt(audio, sec) {
  const files = audio?.files ?? [];
  if (!files.length) return { index: -1, local: 0 };
  const second = finite(sec) ? Math.max(0, sec) : 0;
  for (let i = 0; i < files.length; i++) {
    const end = files[i].startSec + files[i].durationSec;
    if (second < end || i === files.length - 1) return { index: i, local: round(Math.max(0, Math.min(second - files[i].startSec, files[i].durationSec))) };
  }
  return { index: files.length - 1, local: 0 };
}

/**
 * A recording's description as a meeting keeps it, checked: its type, its
 * files in order, and the timeline. Offsets are worked out again from the
 * stretches and the files' lengths, so a hand-edited meeting.json cannot point
 * outside the files. undefined when there is no usable recording.
 * @returns {{ mime: string, durationSec: number, bytes: number, segments: { fromAt: number, toAt: number, offsetSec: number }[], files: { name: string, startSec: number, durationSec: number, bytes: number }[] } | undefined}
 */
export function cleanAudio(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const type = audioBaseType(value.mime);
  if (!type) return undefined;
  const ext = AUDIO_TYPES[type];
  const names = new Set();
  let start = 0;
  const files = [];
  for (const file of Array.isArray(value.files) ? value.files.slice(0, MAX_AUDIO_FILES) : []) {
    if (typeof file?.name !== "string" || !AUDIO_FILE.test(file.name) || !file.name.endsWith(`.${ext}`) || names.has(file.name)) continue;
    if (!finite(file.durationSec) || file.durationSec < 0 || file.durationSec > 7 * 24 * 3600) continue;
    names.add(file.name);
    const bytes = Number.isSafeInteger(file.bytes) && file.bytes >= 0 ? file.bytes : 0;
    files.push({ name: file.name, startSec: round(start), durationSec: round(file.durationSec), bytes });
    start += file.durationSec;
  }
  if (!files.length) return undefined;
  return {
    mime: value.mime.trim(),
    durationSec: round(start),
    bytes: files.reduce((total, file) => total + file.bytes, 0),
    segments: audioSegments(Array.isArray(value.segments) ? value.segments.slice(0, 5000) : []),
    files,
  };
}
