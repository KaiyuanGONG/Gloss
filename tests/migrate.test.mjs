// Upgrading from earlier versions on a data folder that is not quite as
// expected: settings of version 1 beside keys already in the new form, and
// old meeting files that are empty, broken or were half moved.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-migrate-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
for (const name of ["OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"]) delete process.env[name];
const library = process.env.GLOSS_LIBRARY_DIR;
const read = (name) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));

// Version 1 settings; the keys were already moved to the new form.
writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ qaModel: "custom/deepseek-chat", deepModel: "claude-sonnet-5-5", customBaseUrl: "https://api.deepseek.com", meetingLang: "en" }));
const KEYS = { providers: { custom: "sk-deepseek-new-format-0001", anthropic: "sk-ant-new-format-00000002" } };
writeFileSync(path.join(dir, "secrets.json"), JSON.stringify(KEYS));

// Old meeting files: one fine, one empty, one broken, one with nothing in it,
// and one whose move was cut short (its folder has meeting.json, no Markdown).
const T = new Date(2026, 9, 1, 10, 0).getTime();
const old = (id, title) => ({
  id,
  title,
  startedAt: T,
  endedAt: T + 60_000,
  utterances: [{ at: T, en: `Words of ${title}.`, speaker: "them" }],
  screens: [],
  checkpoints: [],
  minutes: null,
  answers: [],
  speakers: {},
});
mkdirSync(path.join(dir, "meetings"));
writeFileSync(path.join(dir, "meetings", "mtg_fine_0001.json"), JSON.stringify(old("mtg_fine_0001", "Fine")));
writeFileSync(path.join(dir, "meetings", "mtg_empty_001.json"), "");
writeFileSync(path.join(dir, "meetings", "mtg_broken_01.json"), '{"id": "mtg_broken_01", "utterances": [');
writeFileSync(path.join(dir, "meetings", "mtg_hollow_01.json"), JSON.stringify({ ...old("mtg_hollow_01", "Hollow"), utterances: [] }));
writeFileSync(path.join(dir, "meetings", "mtg_halfway_1.json"), JSON.stringify(old("mtg_halfway_1", "Halfway")));
const halfway = path.join(library, "2026-10-01 1000 Halfway");
mkdirSync(halfway, { recursive: true });
writeFileSync(path.join(halfway, "meeting.json"), JSON.stringify({ format: 2, ...old("mtg_halfway_1", "Halfway") }));

const { providerKey } = await import("../server/config.mjs");
const { getMeeting } = await import("../server/history.mjs");
test.after(() => {
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true, force: true });
});

test("Version 1 settings beside keys in the new form: the keys are used as they are", () => {
  const settings = read("settings.json");
  assert.equal(settings.version, 2);
  assert.deepEqual(settings.providers.map((p) => p.id).sort(), ["anthropic", "custom"]);
  assert.equal(settings.roles.answer, "custom::deepseek-chat");
  assert.equal(settings.roles.deep, "anthropic::claude-sonnet-5-5");
  assert.deepEqual(read("secrets.json"), KEYS, "the keys file is left as it was");
  assert.equal(providerKey("custom"), "sk-deepseek-new-format-0001");
});

test("Old meetings: unreadable and empty files are set aside, a half-moved one is finished, and the folder is marked done", () => {
  assert.equal(getMeeting("mtg_fine_0001")?.title, "Fine");
  for (const name of ["transcript.md", "meeting.json"]) assert.ok(existsSync(path.join(halfway, name)), name);
  assert.equal(readdirSync(library).filter((f) => f.includes("Halfway")).length, 1, "finished in its own folder");
  assert.equal(existsSync(path.join(dir, "meetings")), false, "the old folder is marked as moved");
  assert.ok(existsSync(path.join(dir, "meetings.migrated")));
  assert.deepEqual(readdirSync(path.join(dir, "meetings.unreadable")).sort(), ["mtg_broken_01.json", "mtg_empty_001.json", "mtg_hollow_01.json"]);
});
