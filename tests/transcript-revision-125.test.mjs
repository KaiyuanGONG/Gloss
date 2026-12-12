import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { compileFunction } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { create } from "zustand";
import * as revision from "../src/lib/transcript-revision.mjs";
import * as notes from "../src/lib/checkpoints.mjs";
import * as voices from "../src/lib/speech/speaker-cluster.mjs";
import * as speechDefaults from "../src/lib/speech/defaults.mjs";
import * as usage from "../src/lib/speech-usage.mjs";
import * as languages from "../src/lib/detect-lang.mjs";
import * as format from "../src/lib/meeting-format.mjs";
import { archiveInput, mergeSession, writeSession } from "../src/lib/session-merge.mjs";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";

const tmp = await mkdtemp(join(tmpdir(), "gloss-revisions-"));
process.env.GLOSS_DATA_DIR = tmp;
process.env.GLOSS_LIBRARY_DIR = join(tmp, "library");
const { archiveMeeting, getMeeting } = await import("../server/history.mjs");
const { writeMeetingMinutes } = await import("../server/archived-minutes.mjs");
test.after(async () => { await rm(tmp, { recursive: true, force: true, maxRetries: 3 }); });
const time = Date.UTC(2026, 11, 12, 12);
const row = (n, en) => ({ id: "row-" + n, at: time + 1000 * n, spokenAt: time + 1000 * n, heardAt: time + 1000 * n + 850,
  en, speaker: "them", spk: "A", captionStatus: "final", segmentIds: ["seg-" + n], revision: 1 });
const speakers = { A: { name: "Ann", confirmed: true } };
const checkpoint = rows => ({
  id: "note-" + rows[0].id, n: 1, at: rows.at(-1).at, from: rows[0].at, to: rows.at(-1).at,
  status: "ready", trigger: "manual", raw: "Old text", title: "Old name", points: ["announced"], coverage: revision.coverage(rows, speakers),
});
const answer = source => ({ id: "ans", status: "ready", question: source.en, raw: "Original answer", at: source.at + 500,
  utteranceId: source.id, sourceKey: revision.sourceKey(source, speakers), sourceSegments: source.segmentIds });

test("Revision fingerprints account for numbers, negation, confirmed speakers and late rows", () => {
  const one = row(1, "We can ship Tuesday."), three = row(3, "Please confirm."), five = row(5, "Nothing else.");
  const first = checkpoint([one, three]), next = checkpoint([five]);
  const source = { utterances: [one, three, five], speakers, answers: [answer(one)], checkpoints: [first, next] };
  assert.deepEqual(revision.reconcileTranscript(source), {});
  assert.deepEqual(revision.reconcileTranscript({ ...source, utterances: [{ ...one, en: "We can ship Tuesday!" }, three, five] }), {});
  assert.notEqual(revision.wordKey("3.5"), revision.wordKey("35"));
  for (const revised of ["We cannot ship Tuesday.", "We can ship Thursday."]) {
    const patch = revision.reconcileTranscript({ ...source, utterances: [{ ...one, en: revised }, three, five] });
    assert.equal(patch.answers[0].sourceRevised, true);
    assert.equal(patch.answers[0].question, one.en);
    assert.equal(patch.answers[0].raw, "Original answer");
    assert.equal(patch.checkpoints[0].needsRefresh, true);
    assert.equal(patch.checkpoints[1], next);
  }
  const relabeled = revision.reconcileTranscript({ ...source, speakers: { A: { name: "Bea" } } });
  assert.equal(relabeled.answers[0].sourceRevised, true);
  assert.ok(relabeled.checkpoints.every(note => note.needsRefresh));
  const two = row(2, "We can't confirm yet.");
  const speech = [one, two, three, five];
  const repaired = revision.reconcileTranscript({ ...source, utterances: speech });
  assert.equal(repaired.checkpoints[1], next);
  assert.deepEqual(notes.planCheckpoint({ speech, screens: [], checkpoints: repaired.checkpoints, now: five.at, intervalMs: 120000 }),
    { from: one.at, to: three.at, trigger: "manual", replaceId: first.id });
  const four = row(4, "Late question.");
  assert.deepEqual(notes.planCheckpoint({ speech: [one, three, four, five], screens: [], checkpoints: source.checkpoints, now: five.at, intervalMs: 120000 }),
    { from: four.at, to: four.at, trigger: "time" });
  assert.equal(revision.finalSpeech({ ...one, captionStatus: "closed" }), false);
  assert.equal(revision.finalSpeech({ ...one, captionStatus: "partial" }), false);
  assert.equal(revision.finalSpeech({ en: "Legacy." }), true);
});

test("Merged rows cannot return via delayed local/session writes, and manual speaker overrides survive a newer ASR revision", () => {
  const old = row(1, "This."), newer = { ...row(1, "This is complete."), revision: 2 };
  const manual = { ...old, spk: "B", speakerRef: { source: "user", confirmed: true, id: "S2" } };
  const corrected = revision.mergeSpeechRow(manual, newer);
  assert.equal(corrected.spk, "B");
  assert.equal(corrected.en, newer.en);
  assert.deepEqual(revision.mergeSpeechRow(corrected, old), corrected);
  const meetingId = "mtg_revision125";
  const active = { meetingId, utterances: [old], answers: [answer(old)], screens: [], checkpoints: [] };
  const merged = { ...row(2, "This is correct."), segmentIds: ["seg-1", "seg-2"] };
  const changes = { withdrawnUtteranceIds: [old.id], utterances: [merged] };
  const saved = mergeSession(active, changes);
  const retry = writeSession(saved, { meetingId, write: { writer: "slow", seq: 1 }, utterances: [old] }).session;
  assert.deepEqual(retry.utterances, [merged]);
  const archive = archiveInput(retry, meetingId, active, null);
  assert.deepEqual(archive.utterances, [merged]);
  const revised = revision.reconcileTranscript(archive, true);
  assert.equal(revised.answers[0].utteranceId, merged.id);
  assert.equal(revised.answers[0].sourceRevised, true);
});

function moduleFixture(file, modules) {
  const src = readFileSync(new URL("../src/lib/" + file, import.meta.url), "utf8");
  const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  compileFunction(js, ["exports", "require"])(exports, key => modules[key] ?? {});
  return exports;
}
function questions() {
  let n = 0;
  const calls = [], effects = [], notices = [];
  const modules = {
    zustand: { create }, "./utils": { uid: () => "id-" + n++ }, "./transcript-revision.mjs": revision,
    "./speech/speaker-cluster.mjs": voices, "./speech/defaults.mjs": speechDefaults, "./speech-usage.mjs": usage,
    "./detect-lang.mjs": languages, "./detect-question": { isQuestion: s => s.endsWith("?") },
    "./meeting-format.mjs": format, "./i18n": { tr: (_, en) => en }, "./checkpoints.mjs": notes,
    "./ai": { streamRequest(path, body, send, signal) {
      assert.equal(path, "/api/ask");
      const d = Promise.withResolvers();
      calls.push({ body, send, signal, resolve: d.resolve, reject: d.reject });
      return d.promise;
    } },
    react: { useRef: current => ({ current }), useCallback: f => f, useMemo: f => f(), useEffect: f => effects.push(f) },
    sonner: { toast: { message: (text, options) => notices.push({ text, options }) } },
    "./live-translation": { LiveTranslation: class {} }, "./screen-controller": { ScreenController: class {} },
    "./checkpoint-runner": { CheckpointRunner: class {} }, "./search-client": { availableSearch: () => null },
    "./question-screen.mjs": { questionScreen: () => undefined }, "./presentation": { slideForQuestion: () => undefined },
  };
  modules["./store"] = { ...moduleFixture("store.ts", modules), showAnswers() {} };
  modules["./meeting-memory"] = moduleFixture("meeting-memory.ts", modules);
  for (const [key, value] of Object.entries(modules)) if (key.startsWith("./")) modules["@/lib/" + key.slice(2)] = value;
  const meeting = moduleFixture("../hooks/use-meeting.ts", modules).useMeeting();
  // Subscribe to source revisions, keeping device and browser effects disabled.
  effects[0]();
  const store = modules["./store"].useGlossStore;
  const one = row(1, "Can we ship Tuesday?");
  store.setState({ config: {}, speakers, meetingId: "mtg_one", utterances: [one] });
  const ask = (extra = {}) => meeting.ask({ question: one.en, utteranceId: one.id, asker: "them", mode: "reply", ...extra });
  const card = id => store.getState().answers.find(a => a.id === id);
  return { calls, notices, meeting, store, one, ask, card };
}

test("A correction cancels the stale request, preserves displayed text and allows a fresh answer to the same sentence", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, store, one, ask, card } = questions();
  const id = ask({ automatic: true });
  assert.equal(ask(), undefined);
  calls[0].send({ type: "delta", delta: "Tuesday" });
  store.getState().updateUtterance(one.id, { en: "Can we ship Tuesday?!" });
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(calls.length, 1);
  store.getState().updateUtterance(one.id, { en: "Can we ship Thursday?" });
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(card(id).sourceRevised, true);
  assert.equal(card(id).status, "cancelled");
  assert.equal(card(id).question, one.en);
  calls[0].send({ type: "delta", delta: " stale" });
  calls[0].send({ type: "done" });
  assert.equal(card(id).raw, "Tuesday");
  const next = ask();
  assert.equal(calls[1].body.question, "Can we ship Thursday?");
  calls[1].send({ type: "delta", delta: "Thursday" });
  calls[1].send({ type: "done" });
  t.mock.timers.tick(130000);
  assert.equal(card(next).status, "ready");
  assert.equal(card(next).raw, "Thursday");
});

test("An idle answer frees the same card for continuation, independent of a late transport close", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, store, ask, card } = questions();
  const id = ask();
  calls[0].send({ type: "delta", delta: "First" });
  calls[0].send({ type: "done", truncated: true });
  assert.equal(ask({ continueId: id }), id);
  t.mock.timers.tick(59000);
  calls[1].send({ type: "delta", delta: "Second" });
  t.mock.timers.tick(59000);
  assert.equal(card(id).status, "pending");
  t.mock.timers.tick(1001);
  assert.equal(calls[1].signal.aborted, true);
  assert.equal(card(id).status, "error");
  assert.match(card(id).error, /timed out/);
  assert.equal(store.getState().utterances[0].answered, false);
  assert.equal(ask({ continueId: id }), id);
  calls[0].resolve();
  calls[1].reject(new Error("delayed abort"));
  await new Promise(resolve => setImmediate(resolve));
  calls[2].send({ type: "delta", delta: "draft" });
  calls[2].send({ type: "reset" });
  calls[2].send({ type: "delta", delta: "Third" });
  calls[2].send({ type: "done" });
  assert.equal(card(id).raw, "First\n\nSecond\n\nThird");
  assert.equal(card(id).status, "ready");
});

test("Explicit questions may use a marked complete sentence, never a partial. Asking by id picks up pending refinements", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, store, one, meeting, notices } = questions();
  const closed = { ...row(2, "Can we meet?"), captionStatus: "closed" };
  const draft = { ...row(3, "Hidden draft"), captionStatus: "partial" };
  store.setState({ utterances: [one, closed, draft] });
  meeting.ask({ question: "What did they just say?", asker: "typed", mode: "reply" });
  assert.deepEqual(calls[0].body.memory.map(m => m.text), [one.en, "[Provisional transcript, awaiting confirmation] " + closed.en]);
  assert.deepEqual(revision.questionSpeech([one, closed, draft], true), [one]);
  meeting.answerNow(closed.id);
  t.mock.timers.tick(500);
  store.getState().updateUtterance(closed.id, { en: "Can we meet tomorrow?", captionStatus: "final" });
  t.mock.timers.tick(900);
  assert.equal(calls[1].body.question, "Can we meet tomorrow?");
  meeting.answerNow(draft.id);
  t.mock.timers.tick(1500);
  assert.equal(calls.length, 2);
  assert.equal(notices.length, 1);
  notices[0].options.action.onClick();
  assert.equal(calls[2].body.question, draft.en);
});

test("Closing while a request is in flight rechecks late speech before writing the last single decision", async () => {
  let n = 0;
  const calls = [];
  const deferred = Promise.withResolvers();
  const modules = {
    zustand: { create }, "./utils": { uid: () => "id-" + n++ }, "./transcript-revision.mjs": revision,
    "./speech/speaker-cluster.mjs": voices, "./speech/defaults.mjs": speechDefaults, "./speech-usage.mjs": usage,
    "./detect-lang.mjs": languages, "./detect-question": { isQuestion: s => s.endsWith("?") },
    "./meeting-format.mjs": format, "./i18n": { tr: (_, en) => en }, "./checkpoints.mjs": notes,
    "./ai": { async streamRequest(path, body, send) {
      assert.equal(path, "/api/checkpoint");
      calls.push(body);
      if (calls.length === 1) await deferred.promise;
      send({ type: "delta", delta: "TITLE: Update\n- " + body.entries.map(e => e.text).join(" ") });
      send({ type: "done" });
    } },
    sonner: { toast: { error: assert.fail } },
  };
  modules["./store"] = moduleFixture("store.ts", modules);
  modules["./meeting-memory"] = moduleFixture("meeting-memory.ts", modules);
  const { CheckpointRunner } = moduleFixture("checkpoint-runner.ts", modules);
  const store = modules["./store"].useGlossStore;
  const one = row(1, "Ship Tuesday."), three = row(3, "We can."), four = row(4, "Decision: wait.");
  store.setState({ config: { checkpoints: true }, speakers, utterances: [one, three] });
  const runner = new CheckpointRunner();
  const original = runner.now();
  assert.equal(calls.length, 1);
  const closing = runner.stop(true);
  store.setState({ utterances: [one, row(2, "Correction."), { ...three, en: "We cannot." }, four,
    { ...row(5, "Unfinished"), captionStatus: "partial" }] });
  deferred.resolve();
  await Promise.all([original, closing]);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1].entries.map(e => e.text), ["Ship Tuesday.", "Correction.", "We cannot."]);
  assert.deepEqual(calls[2].entries.map(e => e.text), ["Decision: wait."]);
  const saved = store.getState().checkpoints;
  assert.equal(saved.length, 2);
  assert.equal(saved[0].coverage.length, 3);
  assert.ok(saved.every(note => note.status === "ready"));
  assert.doesNotMatch(JSON.stringify(saved), /Unfinished|We can\./);
  await runner.stop(true);
  assert.equal(calls.length, 3);
});

for (const web of [false, true]) {
  test((web ? "PWA" : "local") + " • archived checkpoints, merged rows and user revisions stay consistent after reopening", async () => {
    const id = "mtg_revision125";
    const runtime = createWebRuntime({ db: createMemoryStorage(), fetcher() { assert.fail("unexpected provider"); } });
    async function save(session) {
      if (!web) {
        archiveMeeting(session, id);
        return getMeeting(id);
      }
      const result = await runtime.request("/api/meetings", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, session }) });
      assert.ok(result.ok, await result.text());
      return (await runtime.request("/api/meetings/" + id)).json();
    }
    const old = row(1, "This."), second = row(2, "Decision Tuesday.");
    const session = { utterances: [old, second], answers: [answer(old)], speakers, screens: [], checkpoints: [checkpoint([old, second])] };
    const seen = await save(session);
    assert.equal(seen.checkpoints[0].coverage.length, 2);
    const combined = { ...row(2, "Decision Thursday."), revision: 2, segmentIds: ["seg-1", "seg-2"],
      speakerRef: { source: "user", confirmed: true, id: "S1" } };
    const updated = await save({ ...session, withdrawnUtteranceIds: [old.id], utterances: [combined], checkpoints: [], answers: [] });
    assert.equal(updated.utterances.length, 1);
    assert.equal(updated.utterances[0].heardAt, combined.heardAt);
    assert.equal(updated.checkpoints.length, 0);
    assert.equal(updated.answers[0].sourceRevised, true);
    assert.equal(updated.answers[0].question, old.en);
    assert.equal(updated.answers[0].utteranceId, second.id);
    const afterRetry = await save(session);
    assert.equal(afterRetry.utterances.length, 1);
    assert.equal(afterRetry.utterances[0].en, combined.en);
    assert.equal(afterRetry.utterances[0].speakerRef.source, "user");
    assert.equal(afterRetry.checkpoints.length, 0);
    assert.equal(afterRetry.answers[0].sourceRevised, true);
  });
}

test("A superseded answer never becomes a source for the final minutes", async () => {
  await writeMeetingMinutes({ entries: [
    { at: time, kind: "speech", text: "Thursday." }, { at: time + 1, kind: "speech", text: "Confirmed." },
  ], answers: [{ question: "Tuesday?", raw: "stale", at: time, sourceRevised: true }],
  config: { minutesModel: "fixture", meetingLang: "en", targetLang: "zh", deepEffort: "low", myNames: [], scene: "general" } },
  { async completeJson(request) {
    assert.match(request.user, /Thursday/);
    assert.doesNotMatch(request.user, /Tuesday|stale/);
    return { data: { summary: ["Confirmed."] }, model: "fixture" };
  } });
});
