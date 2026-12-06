import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";

const directory = mkdtempSync(path.join(tmpdir(), "gloss-meeting-presets-"));
const settingsFile = path.join(directory, "settings.json");
process.env.GLOSS_DATA_DIR = directory;
process.env.GLOSS_LIBRARY_DIR = path.join(directory, "library");
const { migrateSettings } = await import("../server/config.mjs");
const { createApp } = await import("../server/app.mjs");
const server = await new Promise((resolve) => {
  const listener = createApp().listen(0, "127.0.0.1", () => resolve(listener));
});
const local = `http://127.0.0.1:${server.address().port}`;
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(directory, { recursive: true, force: true });
});

const db = createMemoryStorage();
const openBrowser = () => createWebRuntime({
  db,
  fetch: () => assert.fail("Preset settings must stay on the device"),
});
let browser = openBrowser();
const runtimes = [
  {
    name: "settings.json",
    request: (init) => fetch(local + "/api/config", init),
    seed: (config) => writeFileSync(settingsFile, JSON.stringify(config)),
    saved: () => JSON.parse(readFileSync(settingsFile, "utf8")),
  },
  {
    name: "browser settings store",
    request: (init) => browser.request("/api/config", init),
    seed: (config) => db.put("settings", "config", config),
    saved: () => db.get("settings", "config"),
  },
];

function configRequest(runtime, patch, lang = "en") {
  return runtime.request({
    method: patch === undefined ? "GET" : "PUT",
    headers: { "Content-Type": "application/json", "X-Gloss-Lang": lang },
    body: patch === undefined ? undefined : JSON.stringify(patch),
  });
}

async function config(runtime, patch) {
  const response = await configRequest(runtime, patch);
  const result = await response.json();
  assert.equal(response.status, 200, result.error);
  return result;
}

const interview = {
  id: "interview-1",
  name: "Interview rehearsal",
  scene: "interview",
  sceneNote: "Please lead with my own work.",
  replyStyle: "detailed",
  source: "both",
  screenOn: true,
  meetingLang: "en-fr",
  targetLang: "fr",
  translateMode: "gloss",
  autoAnswer: true,
  alertOn: false,
  askMode: "reply",
};
const lecture = {
  ...interview,
  id: "lecture-1",
  name: "Seminar",
  scene: "lecture",
  sceneNote: "Explain the examples step by step.",
  replyStyle: "concise",
  source: "mic",
  screenOn: false,
  meetingLang: "de",
  targetLang: "en",
  translateMode: "full",
  autoAnswer: false,
  alertOn: true,
  askMode: "explain",
};

function assertActive(current, preset) {
  assert.equal(current.activePresetId, preset.id);
  for (const setting of ["scene", "sceneNote", "replyStyle", "meetingLang", "targetLang", "translateMode", "alertOn", "askMode"])
    assert.equal(current[setting], preset[setting], setting);
  assert.deepEqual(current.presets.find(({ id }) => id === preset.id), preset);
}

test("legacy settings on disk and in the browser get the same preset and reply-style defaults", async () => {
  for (const runtime of runtimes) {
    await runtime.seed({ scene: "client", sceneNote: "Legacy meeting note", meetingLang: "fr", targetLang: "en" });
    if (runtime.name === "settings.json") assert.equal(migrateSettings(), true);
    const current = await config(runtime);
    assert.equal(current.scene, "business");
    assert.equal(current.sceneNote, "Legacy meeting note");
    assert.equal(current.meetingLang, "fr");
    assert.equal(current.targetLang, "en");
    assert.equal(current.replyStyle, "balanced");
    assert.equal(current.askMode, undefined);
    assert.deepEqual(current.presets, []);
    assert.equal(current.activePresetId, null);
  }
});

for (const runtime of runtimes) {
  test(`${runtime.name} saves, applies, updates, renames, and deletes whole meeting presets`, async () => {
    await runtime.seed({ version: 2, providers: [], privacy: true });
    const action = (presetAction) => config(runtime, { presetAction });
    let current = await action({
      type: "save",
      preset: { ...interview, name: " Interview rehearsal ", privacy: false, fakeApiKey: "ignored", providers: ["ignored"] },
    });
    assertActive(current, interview);
    assert.equal(current.privacy, true);
    current = await action({ type: "save", preset: lecture });
    assertActive(current, lecture);

    current = await action({ type: "apply", id: interview.id });
    assertActive(current, interview);
    assert.deepEqual(current.presets, [interview, lecture]);
    current = await config(runtime, { replyStyle: "concise", sceneNote: "Focus on reliability." });
    assert.equal(current.activePresetId, interview.id);
    assert.equal(current.replyStyle, "concise");
    assert.equal(current.presets[0].replyStyle, "detailed");

    const [renamed, updated] = await Promise.all([
      action({ type: "rename", id: interview.id, name: "  Interview practice  " }),
      action({ type: "update", preset: { ...interview, replyStyle: current.replyStyle, sceneNote: current.sceneNote } }),
    ]);
    assert.equal(renamed.presets.find(({ id }) => id === interview.id).name, "Interview practice");
    assert.equal(updated.presets.find(({ id }) => id === interview.id).replyStyle, "concise");
    browser = openBrowser();
    current = await config(runtime);
    assertActive(current, { ...interview, name: "Interview practice", replyStyle: "concise", sceneNote: "Focus on reliability." });
    assert.deepEqual(current.presets[1], lecture);
    const written = await runtime.saved();
    assert.deepEqual(written.presets, current.presets);
    assert.equal(written.activePresetId, interview.id);

    const duplicate = await configRequest(runtime, { presetAction: { type: "save", preset: interview } });
    assert.equal(duplicate.status, 400);
    assert.equal((await duplicate.json()).error, "This preset already exists.");
    assert.deepEqual(await config(runtime), current);

    current = await action({ type: "delete", id: interview.id });
    assert.equal(current.activePresetId, null);
    assert.equal(current.sceneNote, "Focus on reliability.");
    assert.equal(current.replyStyle, "concise");
    assert.deepEqual(current.presets, [lecture]);
    assert.deepEqual(await action({ type: "delete", id: interview.id }), current);

    const stale = await configRequest(runtime, { presetAction: { type: "update", preset: interview } });
    assert.equal(stale.status, 400);
    assert.equal((await stale.json()).error, "This preset could not be found.");
    assert.deepEqual(await config(runtime), current, "a stale tab must not resurrect the deleted preset");
  });

  test(`${runtime.name} tolerates damaged opt-in fields and rejects invalid preset actions atomically`, async () => {
    await runtime.seed({
      version: 2, providers: [], scene: "constructor", sceneNote: null, replyStyle: "other", askMode: "addressed",
      activePresetId: "unknown", presets: [null, { name: "No id" }, { id: "blank", name: "  " },
        { id: "old-interview", name: "Legacy interview", scene: "interview" },
        { id: "old-interview", name: "Duplicate", scene: "lecture" }],
    });
    const current = await config(runtime);
    assert.equal(current.scene, "general");
    assert.equal(current.sceneNote, "");
    assert.equal(current.replyStyle, "balanced");
    assert.equal(current.askMode, undefined);
    assert.deepEqual(current.presets, [{
      id: "old-interview", name: "Legacy interview", scene: "interview",
      sceneNote: "", replyStyle: "balanced", source: "mic", screenOn: false,
      meetingLang: "en", targetLang: "zh", translateMode: "full",
      autoAnswer: true, alertOn: true, askMode: "reply",
    }]);
    assert.equal(current.activePresetId, null);
    for (const [lang, error] of [["en", "This preset could not be found."], ["zh", "找不到这个常用方案。"]]) {
      const response = await configRequest(runtime, {
        sceneNote: "Must not be written",
        presetAction: { type: "apply", id: "missing" },
      }, lang);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error, kind: "input" });
    }
    assert.deepEqual(await config(runtime), current);
    assert.equal((await config(runtime, { askMode: "explain" })).askMode, "explain");
    assert.equal((await config(runtime, { scene: "business", replyStyle: "invalid" })).askMode, undefined);
    assert.equal((await runtime.saved()).replyStyle, "balanced");
  });
}
