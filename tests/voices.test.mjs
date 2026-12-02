// System voices for reading translations aloud: by language, best first, and
// in privacy mode only the voices that run on this computer.
import test from "node:test";
import assert from "node:assert/strict";
import { pickVoices } from "../src/lib/voices.mjs";

const voice = (name, lang, localService) => ({ name, lang, localService, voiceURI: name });
const voices = [
  voice("Microsoft Xiaoxiao Online (Natural)", "zh-CN", false),
  voice("Microsoft Huihui", "zh-CN", true),
  voice("Google 粤語（香港）", "zh-HK", false),
  voice("Microsoft David", "en-US", true),
];

test("Voices for a language: the exact region first, natural voices before plain ones", () => {
  assert.deepEqual(
    pickVoices(voices, "zh").map((v) => v.name),
    ["Microsoft Xiaoxiao Online (Natural)", "Microsoft Huihui", "Google 粤語（香港）"],
  );
});

test("Privacy mode only offers voices that run on this computer", () => {
  assert.deepEqual(pickVoices(voices, "zh", { localOnly: true }).map((v) => v.name), ["Microsoft Huihui"]);
  assert.deepEqual(pickVoices(voices.filter((v) => !v.localService), "zh", { localOnly: true }), []);
});
