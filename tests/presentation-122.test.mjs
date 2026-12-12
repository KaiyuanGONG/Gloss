import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { create } from "zustand";
import * as revisions from "../src/lib/transcript-revision.mjs";
import { captionLanguage } from "../src/lib/detect-lang.mjs";
import * as scenes from "../src/lib/scenes.mjs";
import * as cues from "../src/lib/slide-cues.mjs";
import { normalizeSpeechUsage } from "../src/lib/speech-usage.mjs";
import * as speakers from "../src/lib/speech/speaker-cluster.mjs";

// Mount the real tracker against a fresh in-memory store. No DOM, microphone,
// API client or network access is needed for caption updates.
function compile(name) {
  const source = readFileSync(new URL("../src/lib/" + name, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  return compileFunction(outputText, ["exports", "require"], { filename: name });
}
const initStore = compile("store.ts");
const initTracker = compile("presentation.ts");
const point = { text: "Revenue grew 20%" };
const covered = [cues.coverKey(1, point)];
const mic = { channel: "mic", speaker: "me" };
const system = { channel: "system", speaker: "them" };

function fixture(t, source) {
  const store = {}, tracker = {};
  const modules = {
    "./transcript-revision.mjs": revisions,
    zustand: { create }, "./utils": { uid: () => "meeting" },
    "./detect-question": { isQuestion: () => false }, "./detect-lang.mjs": { captionLanguage },
    "./speech/speaker-cluster.mjs": speakers, "./speech-usage.mjs": { normalizeSpeechUsage },
    "./store": store, "./scenes.mjs": scenes, "./slide-cues.mjs": cues,
    react: { useEffect: mount => t.after(mount()) },
  };
  const load = key => modules[key] ?? {};
  initStore(store, load);
  initTracker(tracker, load);
  const { getState, setState } = store.useGlossStore;
  setState({
    source, config: { scene: "presentation", meetingLang: "en" },
    presentation: { slide: 1, cues: [{ n: 1, title: "Results", points: [point] }] },
  });
  tracker.usePresentationTracker();
  return {
    say(id, status, origin, text = point.text) {
      getState().upsertV2CaptionRow({ id, status, text, segmentIds: [id], textSource: "stream" }, { origin });
    },
    rows: () => getState().utterances,
    ticks: () => getState().presentation.covered ?? [],
  };
}

test("A single microphone checks a presentation cue on a final V2 line without a dual-channel origin", t => {
  const { say, rows, ticks } = fixture(t, "mic");
  say("solo", "final");
  assert.equal(rows()[0].speaker, "them", "single-input V2 uses the default speaker label");
  assert.deepEqual(ticks(), covered);
});

test("Dual capture checks a cue on the same row's final event even when its text did not change", t => {
  const { say, rows, ticks } = fixture(t, "both");
  for (const status of ["partial", "closed", "final"]) {
    say("presenter", status, mic);
    assert.equal(rows().length, 1);
    assert.equal(rows()[0].speaker, "me");
    assert.deepEqual(ticks(), status === "final" ? covered : [], status);
  }
  say("presenter", "final", mic, "This quarter, revenue grew 20%.");
  assert.deepEqual(ticks(), covered, "a corrected final must not duplicate a tick");
});

test("A cue first heard in the final part of a dual-channel sentence does not need a new row", t => {
  const { say, rows, ticks } = fixture(t, "both");
  say("presenter", "partial", mic, "This quarter");
  assert.deepEqual(ticks(), []);
  say("presenter", "final", mic, "This quarter, revenue grew 20%.");
  assert.equal(rows().length, 1);
  assert.deepEqual(ticks(), covered);
});

test("A remote final cannot tick a cue or accidentally count the presenter's unfinished draft", t => {
  const { say, ticks } = fixture(t, "both");
  say("remote", "final", system);
  assert.deepEqual(ticks(), []);
  say("presenter", "closed", mic);
  say("other", "final", system, "Next slide please.");
  assert.deepEqual(ticks(), []);
  say("presenter", "final", mic, "This quarter, revenue grew 25%.");
  assert.deepEqual(ticks(), [], "the discarded 20% draft cannot count toward the cue");
  say("presenter", "final", mic);
  assert.deepEqual(ticks(), covered, "a corrected final can mark a previously missed cue");
});
