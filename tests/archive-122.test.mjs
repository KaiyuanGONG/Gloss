import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";
import { MAX_AUDIO_FILES } from "../src/lib/audio-timeline.mjs";
import { listenSafe } from "./fixtures/loopback.mjs";

const now = Date.UTC(2026, 10, 4, 10);
const dir = await mkdtemp(path.join(tmpdir(), "gloss-archive-122-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
const { createApp } = await import("../server/app.mjs");
const server = await listenSafe(createApp());
const base = "http://127.0.0.1:" + server.address().port;
test.after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  if (path.dirname(dir) === path.resolve(tmpdir()))
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

function audio(n) {
  const form = new FormData();
  form.append("meta", JSON.stringify({
    mime: "audio/webm", segments: [{ fromAt: now, toAt: now + n * 1000, offsetSec: 0 }],
    files: Array.from({ length: n }, () => ({ durationSec: 1 })),
  }));
  for (let i = 1; i <= n; i++) form.append("audio", new Blob(["take-" + i], { type: "audio/webm" }), "part-" + i);
  return { method: "PUT", body: form };
}

for (const web of [false, true]) {
  const label = web ? "PWA" : "local";
  const db = createMemoryStorage();
  const runtime = createWebRuntime({ db, fetcher: () => assert.fail("archive flow called a provider") });
  const request = (route, options) => web ? runtime.request(route, options) : fetch(base + route, options);
  const json = async (route, data, method = "POST") => {
    const response = await request(route, data && { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    if (!response.ok) assert.fail(await response.text());
    return response.json();
  };
  const archive = (id, session, options) => json("/api/meetings", { id, session, ...options });

  test(label + " • a named speaker in the archive does not identify a tentative match in search", async () => {
    const id = "mtg_voice_guard";
    await archive(id, {
      speakers: { A: { name: "Ann", confirmed: true } },
      utterances: [
        { id: "uncertain", at: now, en: "Opal estimate", speaker: "them", spk: "A",
          speakerRef: { id: "S1", source: "embedding", confirmed: false } },
        { id: "confirmed", at: now + 100, en: "Opal approval", speaker: "them", spk: "A",
          speakerRef: { id: "S1", source: "user", confirmed: true, name: "Ann" } },
        { id: "legacy", at: now + 200, en: "Opal plan", speaker: "them", spk: "A" },
      ],
    });
    const saved = await json("/api/meetings/" + id);
    assert.equal(saved.utterances[0].speakerRef.confirmed, false);
    const hits = await json("/api/meetings/search?q=opal");
    const hit = text => hits.find(h => h.text === text);
    assert.ok(hit("Opal estimate"));
    assert.equal(hit("Opal estimate").name, undefined);
    assert.equal(hit("Opal estimate").spk, undefined);
    assert.equal(hit("Opal approval").name, "Ann");
    assert.equal(hit("Opal plan").name, "Ann");
  });

  test(label + " • an empty session is ignored unless its owner elects to save its recording", async () => {
    const id = "mtg_audio_only", url = "/api/meetings/" + id;
    const session = { meetingId: id, utterances: [], screens: [], answers: [] };
    assert.equal((await archive(id, session, { allowEmpty: true })).empty, true);
    assert.equal((await archive(id, session, { allowEmpty: true, audioStartAt: now, checkpointOnly: true })).empty, true);
    assert.equal((await request(url)).status, 404);
    const summary = await archive(id, session, { audioStartAt: now });
    assert.equal(summary.lines, 0);
    assert.equal(summary.startedAt, now);
    for (const n of [9, MAX_AUDIO_FILES]) {
      const { audio: saved } = await (await request(url + "/audio", audio(n))).json();
      assert.equal(saved.files.length, n);
      assert.equal(saved.durationSec, n);
      assert.equal((await json(url)).audio.files.length, n);
      assert.equal(await (await request(url + "/audio/audio-" + n + ".webm")).text(), "take-" + n);
    }
    assert.equal((await request(url + "/audio", audio(MAX_AUDIO_FILES + 1))).ok, false);
    assert.equal((await json(url)).audio.files.length, MAX_AUDIO_FILES);
    assert.equal((await request(url + "/audio", { method: "DELETE" })).ok, true);
    assert.equal((await request(url + "/audio/audio-9.webm")).status, 404);
  });

  test(label + " • opting out at final save removes checkpoint images only for that meeting", async () => {
    const id = "mtg_checkpoint", other = "mtg_other";
    const session = {
      screens: [{ id: "scr_check_1", at: now, n: 1, title: "Budget", summary: "Plan", points: [], status: "ready" }],
    };
    const bytes = Buffer.from([255, 216, 1, 2, 255, 217]);
    if (web) await db.put("screens", "live/scr_check_1", new Blob([bytes], { type: "image/jpeg" }));
    else {
      await mkdir(path.join(dir, "screens"), { recursive: true });
      await writeFile(path.join(dir, "screens/scr_check_1.jpg"), bytes);
    }
    await archive(other, session, { saveScreens: true });
    const first = await archive(id, session, { saveScreens: true, checkpointOnly: true });
    const url = "/api/meetings/" + id;
    const image = "/screens/001.jpg";
    assert.equal(first.images, 1);
    assert.equal((await request(url + "/audio", audio(1))).ok, true);
    const note = web ? "" : path.join(process.env.GLOSS_LIBRARY_DIR, first.folder, "screens", "notes.txt");
    if (!web) await writeFile(note, "keep");
    await archive(id, session, { saveScreens: false, checkpointOnly: true });
    assert.equal((await request(url + image)).status, 200);
    const final = await archive(id, session, { saveScreens: false });
    assert.equal(final.images, 0);
    assert.equal((await json(url)).screens[0].image, undefined);
    assert.equal((await request(url + image)).status, 404);
    assert.equal((await request("/api/meetings/" + other + image)).status, 200);
    assert.equal((await request(url + "/audio/audio.webm")).status, 200);
    if (web) assert.equal((await db.get("screens", "live/scr_check_1")).size, bytes.length);
    else assert.equal(await readFile(note, "utf8"), "keep");
    // Another tab can still finish an earlier request with saveScreens=true.
    const stale = await archive(id, session, { saveScreens: true, checkpointOnly: true });
    assert.equal(stale.images, 0);
    assert.equal((await request(url + image)).status, 404);
    assert.equal((await archive(id, session, { saveScreens: true })).images, 1);
  });

  test(label + " • current search includes checkpoint history, newest edits and the OCR evidence itself", async () => {
    const id = "mtg_search";
    const line = (i, en) => ({ id: "row_" + i, at: now + i, en, status: "ready" });
    const prev = { meetingId: id, utterances: [line(1, "quartz earlier"), line(2, "erroneous")] };
    await archive(id, prev, { checkpointOnly: true });
    const active = { meetingId: id, answers: [], utterances: [line(2, "quartz corrected"), line(3, "quartz newest")],
      screens: [{ id: "scr_ocr_1", n: 1, status: "ready", at: now + 5, title: "Deadlines", summary: "Status",
        points: [], ocr: "unrelated ".repeat(615) + "Kestrel delivery: August 17th." }] };
    await json("/api/session/flush", { ...active, reset: true });
    const hits = await json("/api/meetings/search?q=quartz");
    assert.deepEqual(hits.map(h => h.text).sort(), ["quartz corrected", "quartz earlier", "quartz newest"]);
    assert.ok(hits.every(hit => hit.current && hit.meetingId === id));
    assert.equal((await json("/api/meetings/search?q=erroneous")).length, 0);
    const [screen] = await json("/api/meetings/search?q=kestrel");
    assert.match(screen.text, /Kestrel delivery: August 17th/);
    assert.ok(screen.text.length < 500);
  });

  test(label + " • replacing a checkpoint slide never leaves a hidden photo after final opt-out", async () => {
    const id = "mtg_build_up";
    const screens = ["Plan", "Plan\nNext steps"].map((ocr, index) => ({
      id: "scr_build_" + index, n: index + 1, at: now + index, title: "Slide", status: "ready", ocr,
    }));
    for (const card of screens) {
      if (web) await db.put("screens", "live/" + card.id, new Blob([card.id]));
      else {
        await mkdir(path.join(dir, "screens"), { recursive: true });
        await writeFile(path.join(dir, "screens", card.id + ".jpg"), card.id);
      }
    }
    const checkpoint = { saveScreens: true, checkpointOnly: true };
    const { folder } = await archive(id, { screens: screens.slice(0, 1) }, checkpoint);
    const hasPhoto = async file => web
      ? !!await db.get("screens", "meeting/" + id + "/screens/" + file)
      : readFile(path.join(process.env.GLOSS_LIBRARY_DIR, folder, "screens", file))
        .then(() => true, error => { if (error.code !== "ENOENT") throw error; return false; });
    assert.ok(await hasPhoto("001.jpg"));
    await archive(id, { screens }, checkpoint);
    assert.ok(await hasPhoto("002.jpg"));
    await archive(id, { screens }, { saveScreens: false });
    assert.equal(await hasPhoto("001.jpg"), false);
    assert.equal(await hasPhoto("002.jpg"), false);
  });
}
