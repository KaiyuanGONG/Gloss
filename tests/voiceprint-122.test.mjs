import assert from "node:assert/strict";
import test from "node:test";
import { SpeakerClusterer, cosineSimilarity } from "../src/lib/speech/speaker-cluster.mjs";
import { voiceDistance } from "../src/lib/voiceprint.mjs";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";

// Equal spectral deviations give these different sounds a high raw cosine.
// They are artificial feature vectors, independent of meeting recordings.
const print = (value, pitch = 0) => [
  ...Array.from({ length: 12 }, (_, i) => (i % 2 ? -1 : 1) * value), ...Array(12).fill(10), pitch,
];
const hear = (tracker, segmentId, value, voiceSeconds = 3) =>
  tracker.assign({ embedding: print(value), durationSec: 8, voiceSeconds, segmentId });

test("Only the explicit voiceprint branch uses MFCC distance and evidence from a second turn", () => {
  assert.ok(cosineSimilarity(print(0), print(6)) > 0.8);
  assert.ok(voiceDistance(print(0), print(6)) > 1.5);
  const normal = new SpeakerClusterer();
  for (const [i, x] of [0, 6, 6].entries()) hear(normal, String(i), x);
  assert.equal(normal.listClusters().length, 1);
  const events = [];
  const voices = new SpeakerClusterer({ voiceprint: true, onRelabel: event => events.push(event) });
  assert.equal(hear(voices, "one", 0).speakerRef.id, "S1");
  assert.equal(hear(voices, "two", 6).action, "uncertain");
  assert.equal(voices.getCluster("A").durationSec, 3);
  const next = hear(voices, "three", 6);
  assert.equal(next.speakerRef.id, "S2");
  assert.deepEqual(next.relabels, events);
  assert.deepEqual(events, [{
    from: "S1", to: "S2", segmentIds: ["two"], reason: "merge",
    speakerRef: { id: "S2", confirmed: false, source: "embedding" },
  }]);
  assert.deepEqual(voices.getCluster("A").segmentIds, ["one"]);
  assert.deepEqual(voices.getCluster("B").segmentIds, ["two", "three"]);
  assert.equal(voices.getCluster("A").count, 1);
  assert.equal(voices.getCluster("B").durationSec, 6);
  assert.equal(voices.getCluster("B").count, 2);
  assert.equal(hear(voices, "four", 0).speakerRef.id, "S1");
  hear(voices, "five", -6);
  assert.equal(hear(voices, "six", -6).speakerRef.id, "S3");
  assert.equal(voices.listClusters().length, 3);
  assert.ok(voices.snapshot().every(s => s.centroid === null));
  assert.deepEqual(voices.autoMergeAround(voices.getClusterInternal("A")), []);
});

test("Voiceprints tolerate absent pitch and reject weak, interrupted or malformed evidence", () => {
  const t = new SpeakerClusterer({ voiceprint: true, confirmMinSeconds: 6 });
  for (const embedding of [[], [0, 1], print(NaN), new Array(25).fill(Infinity)]) {
    assert.equal(t.assign({ embedding, durationSec: 5 }).speakerRef.id, null);
  }
  assert.equal(hear(t, "tiny", 6, .3).speakerRef.id, null);
  assert.equal(t.assign({ embedding: print(0, NaN), durationSec: 3 }).speakerRef.id, "S1");
  assert.equal(hear(t, "a", 0).speakerRef.confirmed, true);
  assert.equal(hear(t, "first", 6, 1).speakerRef.confirmed, false);
  assert.equal(hear(t, "second", 6, 1).speakerRef.confirmed, false);
  hear(t, "another", 0);
  hear(t, "different", -6);
  hear(t, "same", 0);
  assert.equal(t.listClusters().length, 1);
  assert.equal(t.getCluster("A").durationSec, 12);
  assert.equal(t.assign({ channel: "mic" }).speakerRef.id, "me");
});

test("brief startup noise stays unassigned without capping later speakers", () => {
  const t = new SpeakerClusterer({ voiceprint: true });
  assert.equal(hear(t, "noise", 12, 0.85).speakerRef.id, null);
  assert.equal(t.listClusters().length, 0);
  for (const [i, v] of [0, 0, 6, 6, -6, -6].entries()) hear(t, String(i), v);
  assert.equal(t.listClusters().length, 3);
  assert.equal(hear(t, "again", 0).speakerRef.id, "S1");
});

test("two individually distant samples do not spawn a voice inside an existing centre", () => {
  const t = new SpeakerClusterer({ voiceprint: true });
  const x = .93 / voiceDistance(print(1), print(0));
  const high = print(x, 3.5), low = print(x, -3.5);
  assert.ok(voiceDistance(high, print(0)) > .95 && voiceDistance(low, print(0)) > .95);
  assert.ok(voiceDistance(high, low) < .95);
  const hearPrint = (vector, id) => t.assign({ segmentId: id, embedding: vector, durationSec: 4 });
  hearPrint(print(0), "first");
  hearPrint(high, "higher");
  const next = hearPrint(low, "lower");
  assert.equal(next.speakerRef.id, "S1");
  assert.deepEqual(next.relabels, []);
  assert.equal(t.listClusters().length, 1);
  // Distinct sustained evidence must still admit a second participant.
  hearPrint(print(-6), "next");
  assert.equal(hearPrint(print(-6), "again").speakerRef.id, "S2");
});

test("a new acoustic variant needs repeated convergence to rejoin an established, unnamed speaker", () => {
  const scale = voiceDistance(print(1), print(0));
  for (const protect of ["none", "older", "newer", "drift back"]) {
    const t = new SpeakerClusterer({ voiceprint: true });
    const observe = (id, x) => hear(t, id, x / scale);
    for (let i = 0; i < 6; i++) observe("known" + i, 0);
    observe("variant1", 1.01);
    assert.equal(observe("variant2", 1.01).speakerRef.id, "S2");
    if (protect === "older") t.nameSpeaker("S1", "Sam");
    if (protect === "newer") t.nameSpeaker("S2", "Lee");
    assert.equal(observe("variant3", 0.72).speakerRef.id, "S2");
    assert.equal(t.listClusters().length, 2, "one crossing is insufficient");
    const result = observe("variant4", protect === "drift back" ? 1.2 : .8);
    if (protect === "none") {
      assert.equal(result.speakerRef.id, "S1");
      assert.equal(t.listClusters().length, 1);
      assert.deepEqual(result.relabels.map(r => [r.from, r.to, r.segmentIds]), [
        ["S2", "S1", ["variant1", "variant2", "variant3"]],
      ]);
      assert.equal(observe("again", 1.01).speakerRef.id, "S1");
    } else {
      assert.equal(result.speakerRef.id, "S2");
      assert.equal(t.listClusters().length, 2);
    }
  }
});

test("MFCC respects configured separation and speaker cap without contaminating an established voice", () => {
  const capped = new SpeakerClusterer({ voiceprint: true, speakerMax: 1 });
  hear(capped, "a", 0);
  const before = capped.snapshot()[0].voiceprints;
  assert.equal(hear(capped, "b", 6).action, "capped");
  assert.equal(hear(capped, "c", 6).speakerRef.confirmed, false);
  assert.deepEqual(capped.snapshot()[0].voiceprints, before);
  assert.equal(capped.listClusters().length, 1);
  for (const [separation, count] of [["fewer", 1], ["more", 2]]) {
    const t = new SpeakerClusterer({ voiceprint: true, separation });
    for (const [i, v] of [0, 3, 3].entries()) hear(t, String(i), v);
    assert.equal(t.listClusters().length, count);
  }
});

test("A hand merge keeps both acoustic profiles mapped to the chosen person even after a snapshot", () => {
  const t = new SpeakerClusterer({ voiceprint: true, speakerMax: 2 });
  for (const [i, v] of [0, 6, 6].entries()) hear(t, String(i), v);
  t.nameSpeaker("A", "Chosen");
  assert.equal(t.merge("B", "A").reason, "user");
  assert.equal(t.resolveId("B"), "S1");
  assert.equal(t.snapshot()[0].voiceprints.length, 2);
  const restored = new SpeakerClusterer({ voiceprint: true, speakerMax: 2 });
  restored.restore(JSON.parse(JSON.stringify(t.snapshot())));
  for (const tracker of [t, restored]) {
    for (const [i, v] of [6, 6, 0, 0, 6, 0].entries()) {
      const { speakerRef } = hear(tracker, "again" + i, v);
      assert.equal(speakerRef.id, "S1");
      assert.equal(speakerRef.name, "Chosen");
    }
    assert.equal(tracker.listClusters().length, 1);
    hear(tracker, "new-1", -6);
    assert.equal(hear(tracker, "new-2", -6).speakerRef.id, "S3");
    assert.equal(tracker.listClusters().length, 2);
  }
});

test("V2 moves only the provisional turn whether the caption or its fingerprint arrived first", async () => {
  for (const earlyCaption of [true, false]) {
    let emit;
    const outputs = new Map();
    const pipeline = createV2SpeechPipeline({
      meetingId: "local", channel: "system", translateEnabled: false,
      config: { meetingLang: "en", sttPlan: "chunked", diarize: true, separation: "normal" },
      createEngine: () => ({ async start(_, callback) { emit = callback; }, push() {}, gate() {}, async stop() {} }),
      extractVoiceprint: ({ samples }) => ({ vector: print(samples[0]), seconds: 3 }),
      onCaption: row => outputs.set(row.segmentIds[0], row.speakerRef),
    });
    await pipeline.start();
    for (const [i, value] of [0, 6, 6, 0].entries()) {
      const start = 5000 * i, end = start + 4000;
      pipeline.pushGateEvent({ channel: "system", type: "speech-start", at: start });
      pipeline.pushFrame({ channel: "system", at: start, sampleRate: 16_000,
        samples: new Int16Array(64000).fill(value) });
      const submit = () => emit({
        type: "final", channel: "system", segmentId: "engine-" + i, span: { start, end },
        text: "The next item is number " + (i + 1) + ".", rev: 1, source: "chunk", language: "en",
      });
      if (earlyCaption) submit();
      pipeline.pushGateEvent({ channel: "system", type: "speech-end", at: end });
      await new Promise(resolve => setImmediate(resolve));
      if (!earlyCaption) submit();
    }
    await pipeline.stop("user");
    const review = await pipeline.recluster();
    assert.equal(review.clusters.length, 2);
    assert.deepEqual(review.relabels, []);
    assert.deepEqual([...outputs.values()].map(s => s.id), ["S1", "S2", "S2", "S1"]);
    assert.ok([...outputs.values()].every(s => !s.confirmed && s.source === "embedding"));
  }
});
