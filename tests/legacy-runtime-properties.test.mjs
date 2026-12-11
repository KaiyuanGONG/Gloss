import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { settings as browserSettings } from "../src/web-runtime/provider-settings.ts";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";

test("Disk and browser settings migrate old roles and gloss preferences without reviving an explicit opt-out", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "gloss-legacy-settings-"));
  const file = join(temp, "settings.json");
  const original = process.env.GLOSS_DATA_DIR;
  t.after(() => {
    if (original === undefined) delete process.env.GLOSS_DATA_DIR;
    else process.env.GLOSS_DATA_DIR = original;
    rmSync(temp, { recursive: true, force: true });
  });
  process.env.GLOSS_DATA_DIR = temp;
  writeFileSync(file, JSON.stringify({ version: 2 }));
  const { settings, defaults } = await import("../server/config.mjs");
  const db = createMemoryStorage();
  const fresh = await browserSettings(db);
  for (const [field, value] of Object.entries(defaults)) {
    if (field !== "version" && field !== "libraryDir") assert.deepEqual(fresh[field], value, field);
  }
  assert.equal(fresh.screenMode, "smart");
  for (const invite of [undefined, null, "other"]) {
    for (const mode of [undefined, "full", "gloss", "off"]) {
      for (const understood of [[], ["fr"]]) {
        const saved = {
          version: 2, meetingLang: "fr", understood, farField: false, saveAudio: false, screenMode: "image",
          providers: ["trial", "other"].map((id) => ({ id, inviteExpiresAt: "2099-12-31" })),
          roles: { answer: "trial::chat", stt: "trial::speech", notes: "personal::fast" },
          ...(invite === undefined ? {} : { inviteService: invite }),
          ...(mode === undefined ? {} : { translateMode: mode }),
        };
        writeFileSync(file, JSON.stringify(saved));
        await db.put("settings", "config", saved);
        const disk = settings({ raw: true });
        const web = await browserSettings(db);
        for (const field of ["roles", "providers", "inviteService", "translateMode", "speechPipeline", "sttPlan", "farField", "saveAudio", "screenMode"])
          assert.deepEqual(web[field], disk[field], field);
        assert.equal(web.inviteService, invite === undefined ? "trial" : invite);
        assert.equal(web.translateMode, mode ?? (understood.length ? "gloss" : "full"));
        assert.equal(web.roles.notes, "personal::fast");
        assert.ok(!Object.values(web.roles).some((ref) => ref.startsWith("trial::")));
        assert.equal(web.screenMode, "image");
        assert.equal(web.farField, false);
        assert.deepEqual(await db.get("settings", "config"), saved);
      }
    }
  }
});

test("The browser follows its language only on first run", async (t) => {
  const original = globalThis.window;
  t.after(() => {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  });
  globalThis.window = { navigator: { language: "fr-CA" } };
  const db = createMemoryStorage();
  assert.equal((await browserSettings(db)).targetLang, "fr");
  await db.put("settings", "config", { targetLang: "de" });
  assert.equal((await browserSettings(db)).targetLang, "de");
});

test("Every combination of missing legacy archive collections can list, search, replay and merge without discarding speech", async () => {
  const optional = {
    screens: [{ n: 1, title: "Agenda", at: 101 }], checkpoints: [{ from: 101, to: 103, title: "Plan" }],
    answers: [], documents: [{ id: "doc1", name: "Minutes", text: "notes" }], speakers: { A: { name: "Jean" } }, returns: [],
  };
  const fields = Object.keys(optional);
  for (let mask = 0; mask < (1 << fields.length); mask++) {
    const db = createMemoryStorage();
    const runtime = createWebRuntime({ db, fetch: async () => { throw new Error("Unexpected network access"); } });
    const id = "legacy_1";
    const line = { at: 100, en: "Bonjour", zh: "你好", spk: "A" };
    const saved = { id, startedAt: 100, endedAt: 104, utterances: [line] };
    for (const [i, field] of fields.entries()) if (mask & (1 << i)) saved[field] = optional[field];
    await db.put("meetings", id, saved);
    const read = async (path, body) => {
      const response = await runtime.request("/api/meetings" + path, body
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : { method: "GET" });
      assert.equal(response.status, 200, "missing-field mask " + mask + ", path " + path);
      return response.json();
    };
    assert.equal((await read(""))[0].lines, 1);
    assert.equal((await read("/search?q=bonjour"))[0].translation, line.zh);
    const opened = await read("/" + id);
    for (const field of fields) assert.deepEqual(opened[field], saved[field] ?? (field === "speakers" ? {} : []));
    assert.deepEqual(await db.get("meetings", id), saved, "opening a meeting must not rewrite it");
    await read("", { id, checkpointOnly: true, session: {
      speechPipeline: "v2", utterances: [{ at: 200, en: "Encore", segmentIds: ["seg2"], translationStatus: "pending" }],
    } });
    const merged = await read("/" + id);
    assert.equal(merged.format, 3);
    assert.equal(merged.utterances.length, 2);
    assert.deepEqual(merged.utterances[0], line);
    assert.deepEqual(merged.utterances[1].segmentIds, ["seg2"]);
    assert.deepEqual(merged.documents, saved.documents ?? []);
  }
});
