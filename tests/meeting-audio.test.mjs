// A meeting's recording, saved with it when asked: the local server (files in
// the meeting's folder, streamed with Range) and the browser-only runtime
// (blobs in IndexedDB) take the same request and keep the same description.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-audio-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
const { createApp } = await import("../server/app.mjs");
const { compactMeeting } = await import("../server/history.mjs");
const { writeSession, mergeSession } = await import("../src/lib/session-merge.mjs");
const { createWebRuntime } = await import("../src/web-runtime/router.ts");
const { createMemoryStorage } = await import("../src/web-runtime/storage.ts");
const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const local = `http://127.0.0.1:${server.address().port}`;
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true, force: true });
});

const T = Date.UTC(2026, 11, 6, 9, 0, 0);
const session = {
  utterances: [
    { id: "utt_a", at: T + 6000, spokenAt: T + 2000, heardAt: T + 5000, en: "Shall we start?", status: "final", isQuestion: true },
    { id: "utt_b", at: T + 130_000, spokenAt: T + 125_000, en: "Budget is fine.", status: "final", isQuestion: false },
  ],
  answers: [],
  screens: [],
};
const meta = (files = [60, 30]) => ({
  mime: "audio/webm;codecs=opus",
  segments: [{ fromAt: T, toAt: T + 60_000 }, { fromAt: T + 120_000, toAt: T + 150_000 }],
  files: files.map((durationSec) => ({ durationSec })),
});
// Not real Opus: the server and the runtime keep bytes as they are.
const bytes = (tag, size = 4096) => Buffer.from(tag.repeat(Math.ceil(size / tag.length)).slice(0, size));
function form(info, parts, type = "audio/webm;codecs=opus") {
  const body = new FormData();
  body.append("meta", JSON.stringify(info));
  parts.forEach((part, i) => body.append("audio", new Blob([part], { type }), `part-${i + 1}`));
  return body;
}
const json = (url, init = {}) => fetch(local + url, { ...init, headers: { "Content-Type": "application/json", ...init.headers } });
async function ok(response) {
  if (!response.ok) assert.fail(`${response.status} ${await response.text()}`);
  return response.json();
}
const folderOf = (id) => {
  const root = process.env.GLOSS_LIBRARY_DIR;
  return readdirSync(root).map((name) => path.join(root, name))
    .find((folder) => existsSync(path.join(folder, "meeting.json")) && JSON.parse(readFileSync(path.join(folder, "meeting.json"), "utf8")).id === id);
};

test("recording is off by default and only a true/false choice changes it", async () => {
  assert.equal((await ok(await json("/api/config"))).saveAudio, false);
  assert.equal((await ok(await json("/api/config", { method: "PUT", body: JSON.stringify({ saveAudio: "yes" }) }))).saveAudio, false);
  assert.equal((await ok(await json("/api/config", { method: "PUT", body: JSON.stringify({ saveAudio: true }) }))).saveAudio, true);
  assert.equal((await ok(await json("/api/config", { method: "PUT", body: JSON.stringify({ saveAudio: false }) }))).saveAudio, false);
});

test("a line keeps where it starts in the recording, through the live session and the archive", () => {
  const { session: live } = writeSession(null, { meetingId: "mtg_spoken_1", ...session });
  const merged = mergeSession(live, { utterances: [{ ...session.utterances[0], zh: "开始吗？" }] });
  assert.equal(merged.utterances[0].spokenAt, T + 2000);
  const kept = compactMeeting(merged, "mtg_spoken_1");
  assert.deepEqual(kept.utterances.map((u) => u.spokenAt), [T + 2000, T + 125_000]);
  assert.equal(compactMeeting({ utterances: [{ at: T, en: "x", spokenAt: "soon" }] }, "mtg_spoken_2").utterances[0].spokenAt, undefined);
});

test("local server: the recording goes into the meeting's folder, streams with Range, survives a re-save, and can be deleted", async () => {
  const id = "mtg_audio_local";
  await ok(await json("/api/meetings", { method: "POST", body: JSON.stringify({ id, session }) }));
  const first = bytes("OggSwebm");
  const second = bytes("cluster!", 2048);
  const saved = await ok(await fetch(`${local}/api/meetings/${id}/audio`, { method: "PUT", body: form(meta(), [first, second]) }));
  assert.deepEqual(saved.audio.files.map((f) => [f.name, f.startSec, f.durationSec, f.bytes]), [["audio.webm", 0, 60, 4096], ["audio-2.webm", 60, 30, 2048]]);
  assert.equal(saved.audio.durationSec, 90);
  const folder = folderOf(id);
  assert.deepEqual(readFileSync(path.join(folder, "audio.webm")), first);
  assert.deepEqual(readFileSync(path.join(folder, "audio-2.webm")), second);
  const stored = JSON.parse(readFileSync(path.join(folder, "meeting.json"), "utf8"));
  assert.deepEqual(stored.audio.segments, [
    { fromAt: T, toAt: T + 60_000, offsetSec: 0 },
    { fromAt: T + 120_000, toAt: T + 150_000, offsetSec: 60 },
  ]);
  assert.equal(stored.utterances[0].spokenAt, T + 2000);
  // Nothing is left in the upload folder.
  assert.deepEqual(readdirSync(path.join(dir, "uploads")), []);

  // The player asks for parts of the file.
  const part = await fetch(`${local}/api/meetings/${id}/audio/audio.webm`, { headers: { Range: "bytes=8-15" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-type"), "audio/webm");
  assert.equal(part.headers.get("content-range"), "bytes 8-15/4096");
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), first.subarray(8, 16));
  const whole = await fetch(`${local}/api/meetings/${id}/audio/audio.webm`);
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
  assert.equal((await whole.arrayBuffer()).byteLength, 4096);
  // Only the files the meeting lists, inside its folder.
  writeFileSync(path.join(folder, "audio-3.webm"), "not listed");
  for (const name of ["meeting.json", "audio-3.webm", "..%2Fmeeting.json", "%2E%2E%2Faudio.webm", "audio.m4a"])
    assert.equal((await fetch(`${local}/api/meetings/${id}/audio/${name}`)).status, 404, name);
  assert.equal((await fetch(`${local}/api/meetings/mtg_nothing_here/audio/audio.webm`)).status, 404);

  // The library says it has one; saving the meeting again keeps it.
  assert.equal((await ok(await json("/api/meetings"))).find((m) => m.id === id).audioSec, 90);
  await ok(await json("/api/meetings", { method: "POST", body: JSON.stringify({ id, session: { ...session, title: "Budget sync" } }) }));
  const again = await ok(await json(`/api/meetings/${id}`));
  assert.equal(again.title, "Budget sync");
  assert.equal(again.audio.files.length, 2);

  // Saving a recording again replaces it: a file it no longer has goes.
  await ok(await fetch(`${local}/api/meetings/${id}/audio`, { method: "PUT", body: form(meta([90]), [bytes("single")]) }));
  assert.equal(existsSync(path.join(folder, "audio-2.webm")), false);
  assert.equal((await ok(await json(`/api/meetings/${id}`))).audio.files.length, 1);

  // Deleting the recording keeps the meeting.
  await ok(await json(`/api/meetings/${id}/audio`, { method: "DELETE" }));
  assert.equal(readdirSync(folder).some((name) => /^audio/.test(name)), false);
  const after = await ok(await json(`/api/meetings/${id}`));
  assert.equal(after.audio, undefined);
  assert.equal(after.utterances.length, 2);
  await ok(await json(`/api/meetings/${id}`, { method: "DELETE" }));
  assert.equal(existsSync(folder), false);
});

test("local server: a broken upload is refused and leaves nothing behind", async () => {
  const id = "mtg_audio_refused";
  await ok(await json("/api/meetings", { method: "POST", body: JSON.stringify({ id, session }) }));
  const attempts = [
    form(meta([60, 30]), [bytes("one")]),
    form({ ...meta([60]), mime: "audio/wav" }, [bytes("one")]),
    form(meta([60]), [bytes("one")], "text/html"),
    form("not json", [bytes("one")]),
  ];
  for (const body of attempts) {
    const response = await fetch(`${local}/api/meetings/${id}/audio`, { method: "PUT", body });
    assert.equal(response.status, 400, await response.clone().text());
    assert.ok((await response.json()).error);
  }
  const english = await fetch(`${local}/api/meetings/${id}/audio`, { method: "PUT", body: form(meta([60, 30]), [bytes("one")]), headers: { "X-Gloss-Lang": "en" } });
  assert.equal((await english.json()).error, "The recording arrived incomplete. Please retry.");
  assert.equal((await fetch(`${local}/api/meetings/mtg_missing_meeting/audio`, { method: "PUT", body: form(meta([60]), [bytes("one")]) })).status, 400);
  assert.deepEqual(readdirSync(path.join(dir, "uploads")), []);
  assert.equal(readdirSync(folderOf(id)).some((name) => /^audio/.test(name)), false);
  assert.equal((await ok(await json(`/api/meetings/${id}`))).audio, undefined);
});

test("local server: an older meeting, or one whose recording description was edited by hand, still opens", async () => {
  const id = "mtg_audio_legacy";
  await ok(await json("/api/meetings", { method: "POST", body: JSON.stringify({ id, session }) }));
  const file = path.join(folderOf(id), "meeting.json");
  const stored = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(stored.audio, undefined);
  writeFileSync(file, JSON.stringify({ ...stored, audio: { mime: "audio/webm", files: [{ name: "../../secrets.json", durationSec: 3 }] } }));
  const opened = await ok(await json(`/api/meetings/${id}`));
  assert.equal(opened.audio, undefined);
  assert.equal(opened.utterances.length, 2);
  assert.equal((await fetch(`${local}/api/meetings/${id}/audio/audio.webm`)).status, 404);
});

test("browser-only runtime: the same request keeps the recording in IndexedDB, and deleting the meeting deletes it", async () => {
  const db = createMemoryStorage();
  const runtime = createWebRuntime({ db });
  const id = "mtg_audio_browser";
  const send = (url, body, method = "POST") => runtime.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await ok(await send("/api/meetings", { id, session }));
  assert.equal((await ok(await runtime.request("/api/config"))).saveAudio, false);

  const first = bytes("webmhead");
  const saved = await ok(await runtime.request(`/api/meetings/${id}/audio`, { method: "PUT", body: form(meta(), [first, bytes("tail", 1000)]) }));
  assert.deepEqual(saved.audio.files.map((f) => f.name), ["audio.webm", "audio-2.webm"]);
  assert.deepEqual((await db.keys("screens")).filter((key) => key.startsWith(`meeting/${id}/`)), [`meeting/${id}/audio-2.webm`, `meeting/${id}/audio.webm`]);
  const read = await runtime.request(`/api/meetings/${id}/audio/audio.webm`);
  assert.equal(read.headers.get("content-type"), "audio/webm");
  assert.deepEqual(Buffer.from(await read.arrayBuffer()), first);
  assert.equal((await runtime.request(`/api/meetings/${id}/audio/audio-3.webm`)).status, 404);
  assert.equal((await runtime.request(`/api/meetings/${id}/audio/..%2Fx`)).status, 404);
  const meeting = await ok(await runtime.request(`/api/meetings/${id}`));
  assert.equal(meeting.audio.durationSec, 90);
  assert.equal(meeting.utterances[0].spokenAt, T + 2000);
  assert.equal((await ok(await runtime.request("/api/meetings"))).find((m) => m.id === id).audioSec, 90);

  // Saved again: the recording stays.
  await ok(await send("/api/meetings", { id, session: { ...session, title: "Again" } }));
  assert.equal((await ok(await runtime.request(`/api/meetings/${id}`))).audio.files.length, 2);
  // A broken upload is refused.
  const refused = await runtime.request(`/api/meetings/${id}/audio`, { method: "PUT", body: form(meta([60, 30]), [first]) });
  assert.equal(refused.status, 400);
  // A recording saved again with fewer files drops the one it no longer has.
  await ok(await runtime.request(`/api/meetings/${id}/audio`, { method: "PUT", body: form(meta([90]), [first]) }));
  assert.deepEqual((await db.keys("screens")).filter((key) => key.startsWith(`meeting/${id}/`)), [`meeting/${id}/audio.webm`]);

  // Deleting only the recording keeps the meeting; deleting the meeting deletes everything.
  await ok(await runtime.request(`/api/meetings/${id}/audio`, { method: "DELETE" }));
  assert.equal((await ok(await runtime.request(`/api/meetings/${id}`))).audio, undefined);
  assert.deepEqual((await db.keys("screens")).filter((key) => key.startsWith(`meeting/${id}/`)), []);
  await ok(await runtime.request(`/api/meetings/${id}/audio`, { method: "PUT", body: form(meta([90]), [first]) }));
  await ok(await runtime.request(`/api/meetings/${id}`, { method: "DELETE" }));
  assert.deepEqual((await db.keys("screens")).filter((key) => key.startsWith(`meeting/${id}/`)), []);
});

test("browser-only runtime: a meeting saved before recordings existed reads as before", async () => {
  const db = createMemoryStorage();
  const runtime = createWebRuntime({ db });
  await db.put("meetings", "mtg_old_browser", {
    id: "mtg_old_browser", title: "Old", startedAt: T, endedAt: T + 1000, archiveLang: "en",
    utterances: [{ at: T, en: "Hello" }], screens: [], answers: [], checkpoints: [], minutes: null, speakers: {}, documents: [],
  });
  const meeting = await ok(await runtime.request("/api/meetings/mtg_old_browser"));
  assert.equal(meeting.audio, undefined);
  assert.equal((await ok(await runtime.request("/api/meetings")))[0].audioSec, undefined);
  assert.equal((await runtime.request("/api/meetings/mtg_old_browser/audio/audio.webm")).status, 404);
});
