import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";

const id = "mtg_older_images";
const archived = { id, startedAt: 1, endedAt: 1, title: "Older meeting", utterances: [], checkpoints: [], answers: [],
  documents: [], speakers: {}, screens: [{ n: 1, at: 1, title: "First", points: [], image: "screens/001.jpg" }] };
const incoming = { utterances: [], answers: [], screens: [
  { n: 1, at: 2, id: "screen_later", title: "Later", points: [], status: "ready" },
] };
const olderBytes = Buffer.from([255, 216, 1, 255, 217]);
const laterBytes = Buffer.from([255, 216, 2, 255, 217]);
const expected = [["First", "screens/001.jpg"], ["Later", "screens/002.jpg"]];

test("the desktop archive preserves a legacy picture when a later capture reuses its number", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "gloss-legacy-picture-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  process.env.GLOSS_DATA_DIR = dir;
  process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
  const folder = path.join(process.env.GLOSS_LIBRARY_DIR, "existing");
  await mkdir(path.join(folder, "screens"), { recursive: true });
  await mkdir(path.join(dir, "screens"));
  await writeFile(path.join(folder, "meeting.json"), JSON.stringify(archived));
  await writeFile(path.join(folder, "screens", "001.jpg"), olderBytes);
  await writeFile(path.join(dir, "screens", "screen_later.jpg"), laterBytes);
  const { archiveMeeting, getMeeting } = await import("../server/history.mjs");
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(archiveMeeting(incoming, id, { saveScreens: true }).failedScreens, 0);
    assert.deepEqual(getMeeting(id).screens.map(row => [row.title, row.image]), expected);
    assert.deepEqual(await readFile(path.join(folder, "screens/001.jpg")), olderBytes);
    assert.deepEqual(await readFile(path.join(folder, "screens/002.jpg")), laterBytes);
  }
});

test("the web archive serves the correct bytes for a legacy picture and a later same-number capture", async () => {
  const db = createMemoryStorage(), runtime = createWebRuntime({ db });
  await db.put("meetings", id, archived);
  await db.put("screens", `meeting/${id}/screens/001.jpg`, new Blob([olderBytes]));
  await db.put("screens", "live/screen_later", new Blob([laterBytes]));
  for (let attempt = 0; attempt < 2; attempt++) {
    const saved = await runtime.request("/api/meetings", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, session: incoming, saveScreens: true }) });
    assert.equal(saved.status, 200);
    const history = await (await runtime.request(`/api/meetings/${id}`)).json();
    assert.deepEqual(history.screens.map(row => [row.title, row.image]), expected);
    for (const [image, bytes] of [["001", olderBytes], ["002", laterBytes]]) {
      const picture = await runtime.request(`/api/meetings/${id}/screens/${image}.jpg`);
      assert.deepEqual(Buffer.from(await picture.arrayBuffer()), bytes);
    }
  }
});
