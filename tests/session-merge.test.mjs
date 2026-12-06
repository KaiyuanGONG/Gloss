import assert from "node:assert/strict";
import test from "node:test";
import { mergeSession, numberArchivedScreens, openSession, rowKey, sessionChanges, withEarlierRows, writeSession } from "../src/lib/session-merge.mjs";

test("separate writers preserve corrections, speaker removal, and an explicit new meeting", () => {
  const first = openSession(null, "mtg_one");
  assert.equal(openSession(first, "mtg_two"), first);
  const a = { meetingId: first.meetingId, utterances: [{ id: "a", en: "first", at: 1 }], speakers: { A: { name: "Ann" } }, write: { writer: "a", seq: 1 } };
  const b = { meetingId: first.meetingId, utterances: [{ id: "b", en: "second", at: 1 }], speakers: { B: { name: "Bob" } }, write: { writer: "b", seq: 1 } };
  let saved = writeSession(writeSession(first, a).session, b).session;
  assert.deepEqual(saved.utterances.map(row => row.en), ["first", "second"]);
  const changes = sessionChanges(saved, { ...saved, utterances: [{ ...saved.utterances[0], en: "corrected" }, saved.utterances[1]], speakers: { B: saved.speakers.B } });
  saved = writeSession(saved, { ...changes, meetingId: first.meetingId, write: { writer: "a", seq: 2 } }).session;
  assert.equal(saved.utterances[0].en, "corrected");
  assert.deepEqual(saved.speakers, b.speakers);
  assert.equal(writeSession(saved, a).session, saved);
  const next = writeSession(saved, { meetingId: "mtg_two", utterances: [], answers: [], write: { writer: "a", seq: 3, replaces: first.meetingId } }).session;
  assert.equal(next.utterances.length, 0);
  assert.equal(writeSession(next, b).active, false);
  assert.equal(writeSession(next, { ...a, write: undefined }).active, false);
  const reset = writeSession(saved, { meetingId: first.meetingId, reset: true, utterances: [], answers: [] });
  assert.equal(reset.session.utterances.length, 0);
});

test("each row family retains distinct stable IDs with identical legacy keys and upgrades old rows", () => {
  for (const [field, key] of Object.entries(rowKey)) {
    const old = { at: 1, n: 1, from: 1, en: "same", question: "same" };
    const a = { ...old, id: "a" }, b = { ...old, id: "b" };
    const rows = withEarlierRows([old], [a, b], key);
    assert.deepEqual(rows.map(row => row.id), ["a", "b"], field);
    const result = mergeSession({ [field]: rows }, { [field]: [{ ...b, edited: true }] });
    assert.equal(result[field].length, 2);
    assert.equal(result[field].find(row => row.id === "b").edited, true);
  }
});

test("archived captures keep their picture numbers and associated answers when inputs are retried in reverse order", () => {
  const red = { id: "red", n: 1 }, blue = { id: "blue", n: 1 };
  const answers = [{ screenId: "blue", screenN: 1 }];
  const first = numberArchivedScreens({ screens: [red, blue], answers });
  assert.deepEqual(first.screens.map(s => s.n), [1, 2]);
  assert.equal(first.answers[0].screenN, 2);
  const retry = numberArchivedScreens({ screens: [blue, red, { id: "green", n: 2 }], answers }, first.screens);
  assert.deepEqual(retry.screens.map(s => s.n), [2, 1, 3]);
  assert.equal(retry.answers[0].screenN, 2);
  const legacy = { at: 10, n: 1, image: "screens/001.jpg" };
  const upgraded = numberArchivedScreens({ screens: [
    { id: "later", n: 1, at: 20 }, { id: "original", n: 1, at: 10 },
  ] }, [legacy]);
  assert.deepEqual(upgraded.screens.map(s => s.n), [2, 1]);
});
