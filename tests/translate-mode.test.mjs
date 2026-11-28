import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Translate, only gloss hard words, or neither: one setting, with settings
// from before it existed read the way they behaved.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-translate-mode-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
const { settings, updateSettings } = await import("../server/config.mjs");
const write = (value) => writeFileSync(path.join(dir, "settings.json"), JSON.stringify(value));
test.after(() => {
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true });
});

test("What is said is translated unless the user chose otherwise", () => {
  assert.equal(settings().translateMode, "full");
  for (const mode of ["gloss", "off", "full"]) assert.equal(updateSettings({ translateMode: mode }).translateMode, mode);
  assert.equal(updateSettings({ translateMode: "everything" }).translateMode, "full", "unknown values are ignored");
});

test("Older settings that follow the meeting's language mean glosses", () => {
  write({ meetingLang: "en", targetLang: "zh", understood: ["en"] });
  assert.equal(settings().translateMode, "gloss");
  // A language the user follows that is not this meeting's changes nothing.
  write({ meetingLang: "fr", targetLang: "zh", understood: ["en"] });
  assert.equal(settings().translateMode, "full");
  // Once chosen, the choice stands whatever the older list says.
  write({ meetingLang: "en", targetLang: "zh", understood: ["en"], translateMode: "full" });
  assert.equal(settings().translateMode, "full");
});

test("The first save keeps what the older settings meant", () => {
  write({ meetingLang: "en", targetLang: "zh", understood: ["en"] });
  updateSettings({ scene: "client" });
  write({ ...settings({ raw: true }), understood: [] });
  assert.equal(settings().translateMode, "gloss");
});
