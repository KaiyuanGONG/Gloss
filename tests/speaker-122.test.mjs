import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { create } from "zustand";
import * as revisions from "../src/lib/transcript-revision.mjs";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as clusters from "../src/lib/speech/speaker-cluster.mjs";
import * as format from "../src/lib/meeting-format.mjs";
import { normalizeSpeechUsage } from "../src/lib/speech-usage.mjs";
import { captionLanguage } from "../src/lib/detect-lang.mjs";
import { speakerTag } from "../src/lib/caption-context.mjs";
import { memoryLine } from "../src/lib/memory.mjs";
import { speakerOf } from "../src/lib/meeting-markdown.mjs";
import { cleanSpeakerRef } from "../src/lib/meeting-format.mjs";
import { mergeSession, sessionChanges } from "../src/lib/session-merge.mjs";

// Exercise the real Zustand actions in memory, without loading a browser or its API client.
function inMemory(file) {
  const source = readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
  const init = compileFunction(ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, ["exports", "require"]);
  return modules => {
    const exports = {};
    init(exports, key => modules[key] ?? {});
    return exports;
  };
}
const init = inMemory("lib/store.ts");
const { buildMemory, participants } = inMemory("lib/meeting-memory.ts")({ "./meeting-format.mjs": format });
const chips = inMemory("components/app/speaker-chip.tsx");
function renderChip(u, speakers, farField) {
  const tr = (_, en) => en;
  const { SpeakerChip } = chips({
    react: React, "react/jsx-runtime": jsx, "@/lib/i18n": { tr, useTr: () => ({ tr, lang: "en" }) },
    "@/lib/speech/speaker-cluster.mjs": clusters, "@/lib/meeting-format.mjs": format,
    "@/lib/store": { useGlossStore: read => read({ config: { farField }, speakers, nameSuggestions: {} }) },
  });
  return renderToStaticMarkup(React.createElement(SpeakerChip, { u }));
}
function fixture(session) {
  const modules = {
    "./transcript-revision.mjs": revisions,
    zustand: { create }, "./utils": { uid: () => "meeting" },
    "./speech/speaker-cluster.mjs": clusters, "./speech-usage.mjs": { normalizeSpeechUsage }, "./meeting-format.mjs": format,
    "./detect-lang.mjs": { captionLanguage }, "./detect-question": { isQuestion: () => false },
    "./scenes.mjs": { sceneDefaults: () => ({ autoAnswer: false }) },
    "./ai": { api: async path => ({
      "/api/config": { presets: [], scene: "general" }, "/api/documents": [], "/api/session/open": session,
      "/api/glossary": { entries: [] },
    })[path] },
  };
  const exports = init(modules);
  const store = exports.useGlossStore;
  store.hydrate = exports.hydrateGlossStore;
  store.setState({ speakers: { A: { name: "Ann" }, B: { name: "Bob" }, C: {} } });
  return store;
}
const row = (id, speaker = "S1", segment = "shared") => ({
  id, segmentIds: [segment], text: "An update.", status: "final", textSource: "stream", wall: { start: 1000, end: 2000 },
  speakerRef: { id: speaker, source: "embedding", confirmed: true, score: 0.91 },
});
const first = store => store.getState().utterances[0];

test("A tentative match to a named speaker stays anonymous on screen, in exports and in live memory", () => {
  const store = fixture();
  const actions = store.getState();
  actions.nameSpeaker("A", "Ann");
  const tentative = { id: "S1", source: "embedding", confirmed: false, name: "Guess" };
  actions.upsertV2CaptionRow({ ...row("weak"), speakerRef: tentative });
  const weak = first(store);
  assert.equal(weak.speakerRef.confirmed, false);
  assert.equal(weak.speakerRef.name, undefined);
  assert.equal(weak.spk, "A"); // Still accessible to manual correction.
  const speakers = store.getState().speakers;
  for (const farField of [true, false]) {
    const label = renderChip(weak, speakers, farField);
    assert.match(label, /data-speaker-confirm/);
    assert.doesNotMatch(label, /Ann|Guess/);
  }
  assert.doesNotMatch(speakerOf(weak, speakers, "en"), /Ann|Guess/);
  assert.equal(speakerTag(weak, speakers), "[Speaker ?]");
  const [entry] = buildMemory([weak], []);
  assert.doesNotMatch(memoryLine(entry, participants(speakers)), /Ann|Guess/);
  actions.applyV2SpeakerRelabel({ from: "S1", to: "S2", reason: "merge", segmentIds: ["shared"],
    speakerRef: { ...tentative, id: "S2" } });
  assert.equal(first(store).speakerRef.confirmed, false);
  assert.equal(first(store).speakerRef.name, undefined);
  actions.applyV2SpeakerRelabel({ from: "S2", to: "S2", reason: "merge", segmentIds: ["shared"],
    speakerRef: { id: "S2", source: "embedding", confirmed: true } });
  assert.equal(first(store).speakerRef.name, "Bob");
  actions.setLineVoice("weak", "A");
  assert.equal(first(store).speakerRef.name, "Ann");
  assert.equal(first(store).speakerRef.source, "user");
});

test("Batch naming confirms selected existing lines, never a future uncertain line; legacy names still display", () => {
  const store = fixture();
  const actions = store.getState();
  const add = id => actions.upsertV2CaptionRow({ ...row(id), speakerRef: { id: "S3", source: "embedding", confirmed: false } });
  add("before");
  actions.nameSpeaker("C", "Cam");
  add("after");
  const { utterances: [before, after], speakers } = store.getState();
  assert.equal(before.speakerRef.source, "user");
  assert.equal(before.speakerRef.name, "Cam");
  assert.equal(after.speakerRef.confirmed, false);
  assert.equal(after.speakerRef.name, undefined);
  const old = { at: 100, speaker: "them", spk: "C", en: "Older speech." };
  for (const line of [before, old]) {
    assert.equal(speakerOf(line, speakers, "en"), "Cam");
    assert.match(renderChip(line, speakers, true), /Cam/);
    assert.match(memoryLine(buildMemory([line], [])[0], participants(speakers)), /Cam:/);
  }
});

test("Legacy uncertain lines get a name only after the user explicitly confirms the group", () => {
  const store = fixture();
  const old = { id: "legacy", at: 100, speaker: "them", spk: "A", en: "Older speech.", speakerUncertain: true };
  store.setState({ utterances: [old] });
  assert.doesNotMatch(speakerOf(old, store.getState().speakers, "en"), /Ann/);
  store.getState().nameSpeaker("A", "Alice");
  assert.equal(speakerOf(first(store), store.getState().speakers, "en"), "Alice");
  assert.equal(first(store).speakerRef.source, "user");
  assert.equal(first(store).speakerUncertain, undefined);
});

test("Single-line correction keeps speaker, far-field label, memory, export and restored draft aligned", () => {
  const store = fixture();
  const actions = store.getState();
  actions.upsertV2CaptionRow(row("first"));
  actions.upsertV2CaptionRow(row("sibling"));
  actions.suggestSpeakerName("C", "Ann", "first");
  const before = store.getState();
  actions.setLineVoice("first", "B");
  const { utterances, speakers, nameSuggestions } = store.getState();
  const [changed, untouched] = utterances;
  assert.equal(untouched.spk, "A");
  assert.equal(changed.spk, "B");
  assert.deepEqual(changed.speakerRef, { id: "S2", confirmed: true, name: "Bob", source: "user" });
  assert.equal(nameSuggestions.C, undefined);
  assert.equal(clusters.formatSpeakerDisplay(changed.speakerRef, { farField: true }).label, "Bob");
  assert.equal(speakerOf(changed, speakers, "en"), "Bob");
  assert.match(memoryLine({ ...changed, kind: "speech", text: changed.en }, speakers), /Bob: An update/);
  const changes = sessionChanges({ utterances: before.utterances }, { utterances });
  const restored = mergeSession({ utterances: before.utterances }, JSON.parse(JSON.stringify(changes)));
  assert.deepEqual(cleanSpeakerRef(restored.utterances[0].speakerRef), changed.speakerRef);
});

test("Later caption, echo, translation and offline relabels never overwrite a corrected choice or explicit unassignment", () => {
  const store = fixture();
  const actions = store.getState();
  for (const id of ["corrected", "unknown", "sibling"]) actions.upsertV2CaptionRow(row(id));
  actions.upsertV2CaptionRow(row("separate", "S1", "another-capture"));
  actions.setLineVoice("corrected", "B");
  actions.setLineVoice("unknown", undefined);
  for (const id of ["corrected", "unknown"]) {
    actions.upsertV2CaptionRow({
      ...row(id), text: "A revised update.", textSource: "refine", translation: { status: "final", text: "进展。" },
    });
    actions.updateUtterance(id, { speakerRef: row(id).speakerRef });
  }
  actions.applyV2SpeakerRelabel({ from: "S1", to: "S3", reason: "offline-recluster", segmentIds: ["shared"] });
  const [changed, unknown, sibling, separate] = store.getState().utterances;
  assert.equal(changed.spk, "B");
  assert.equal(changed.speakerRef.name, "Bob");
  assert.equal(changed.zh, "进展。");
  assert.equal(changed.en, "A revised update.");
  assert.equal(unknown.spk, undefined);
  assert.deepEqual(unknown.speakerRef, { id: null, confirmed: false, source: "user" });
  assert.equal(sibling.spk, "C");
  assert.equal(sibling.speakerRef.name, undefined);
  assert.equal(separate.spk, "A");
  assert.equal(store.getState().speakers.C.name, undefined);
});

test("Renaming, clearing and explicit merges resolve the selected identity without reviving an obsolete name", () => {
  const store = fixture();
  const actions = store.getState();
  actions.upsertV2CaptionRow(row("first"));
  actions.setLineVoice("first", "S2");
  actions.nameSpeaker("A", "A different name");
  assert.equal(first(store).speakerRef.name, "Bob");
  actions.nameSpeaker("S2", "Ben");
  assert.equal(first(store).speakerRef.name, "Ben");
  assert.equal(store.getState().speakers.B.name, "Ben");
  assert.equal(store.getState().speakers.S2, undefined);
  actions.nameSpeaker("B", "");
  actions.upsertV2CaptionRow(row("first"));
  assert.equal(first(store).speakerRef.name, undefined);
  assert.equal(first(store).speakerRef.confirmed, false);
  actions.mergeSpeaker("B", "A");
  actions.upsertV2CaptionRow(row("first", "S2"));
  assert.equal(first(store).spk, "A");
  assert.equal(first(store).speakerRef.id, "S1");
  assert.equal(first(store).speakerRef.name, "A different name");
  assert.equal(store.getState().speakers.B, undefined);
});

test("Merging display letters also merges the engine's S1/S2 identities for future speech", () => {
  const clusterer = new clusters.SpeakerClusterer();
  const say = label => clusterer.observeEngineSpeaker({ label, sessionId: "test" }, { segmentId: label });
  assert.equal(say("alpha").speakerRef.id, "S1");
  assert.equal(say("beta").speakerRef.id, "S2");
  const merged = clusterer.merge("A", "B", "user");
  assert.equal(merged.from, "S1");
  assert.equal(merged.to, "S2");
  assert.equal(say("alpha").speakerRef.id, "S2");
  assert.equal(clusterer.getCluster("A").id, "S2");
  assert.equal(clusterer.listClusters().length, 1);
});

test("Legacy draft restores a corrected letter and does not send its obsolete reference to memory", async () => {
  const store = fixture({
    meetingId: "meeting", answers: [], speakers: { A: { name: "Ann" }, B: { name: "Bob" } },
    utterances: [{
      id: "legacy", at: 1000, en: "Earlier words", speaker: "them", spk: "B",
      speakerRef: { id: "S1", source: "user", confirmed: true, name: "Ann" },
    }],
  });
  await store.hydrate();
  assert.equal(first(store).speakerRef.id, "S2");
  assert.equal(first(store).speakerRef.name, "Bob");
  assert.equal(first(store).speakerRef.source, "user");
});

test("Mic self labels and system echoes stay consistent even if the engine supplies another cluster", () => {
  const store = fixture();
  const actions = store.getState();
  actions.upsertV2CaptionRow(row("mic"), { origin: { channel: "mic", speaker: "me" } });
  assert.equal(first(store).spk, undefined);
  assert.equal(first(store).speakerRef.id, "me");
  actions.updateUtterance("mic", { speaker: "them", speakerRef: row("other", "S2").speakerRef });
  assert.equal(first(store).spk, "B");
  assert.equal(first(store).speakerRef.name, "Bob");
});
