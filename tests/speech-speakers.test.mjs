import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const rootDir = mkdtempSync(path.join(tmpdir(), "gloss-speech-speakers-test-"));
process.env.GLOSS_DATA_DIR = rootDir;
process.env.GLOSS_LIBRARY_DIR = path.join(rootDir, "library");

const { createSpeechBus } = await import("../src/lib/speech/bus.mjs");
const {
  DEFAULT_CLUSTER_OPTIONS,
  SpeakerClusterer,
  channelSpeakerRef,
  cosineSimilarity,
  createSpeakerClusterer,
  formatSpeakerDisplay,
  l2Normalize,
  speakerRefFromEngine,
} = await import("../src/lib/speech/speaker-cluster.mjs");
const { memoryChunks, memoryLine } = await import("../src/lib/memory.mjs");
const { displayMinutes, ownerLabel, speakerText } = await import("../src/lib/minutes.mjs");
const { askParts, checkpointSystem, minutesEmailSystem, minutesSystem } = await import("../server/prompts.mjs");
const { archiveMeeting, getMeeting } = await import("../server/history.mjs");
const {
  CAMPPLUS_MODEL,
  MIN_EMBEDDING_SECONDS,
  createModelFileCache,
  createSpeakerEmbedder,
} = await import("../server/speaker-embedder.mjs");
const {
  PYANNOTE_SEG_MODEL,
  alignDiarizationSegments,
  clusterEmbeddingsOffline,
  reclusterMeeting,
} = await import("../server/speaker-recluster.mjs");

test.after(() => {
  if (path.resolve(rootDir).startsWith(path.resolve(tmpdir()) + path.sep)) {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

function unitVec(x, y, z = 0, w = 0) {
  return l2Normalize(new Float32Array([x, y, z, w]));
}

function makeAudio(seconds, freq = 220, sampleRate = 16_000) {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = 0.2 * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

test("dual-threshold online clustering assigns, defers gray zone, spawns, caps, and emits merge relabels", () => {
  assert.equal(DEFAULT_CLUSTER_OPTIONS.assignThreshold, 0.5);
  assert.equal(DEFAULT_CLUSTER_OPTIONS.newClusterThreshold, 0.35);
  assert.equal(DEFAULT_CLUSTER_OPTIONS.mergeThreshold, 0.6);

  const bus = createSpeechBus();
  const relabels = [];
  bus.on("speakerRelabel", (event) => relabels.push(event));

  const clusterer = createSpeakerClusterer({ speakerMax: 3, bus });

  // S1 anchored near [1, 0, 0, 0]
  const r1 = clusterer.assign({ embedding: unitVec(1, 0, 0, 0), segmentId: "seg-1", durationSec: 4 });
  assert.equal(r1.action, "new");
  assert.equal(r1.speakerRef.id, "S1");
  assert.equal(r1.speakerRef.confirmed, false);
  assert.equal(r1.speakerRef.source, "embedding");

  // Same voice (cos ~ 0.96 >= 0.5) assigns to S1
  const r2 = clusterer.assign({ embedding: unitVec(0.96, 0.28, 0, 0), segmentId: "seg-2", durationSec: 5 });
  assert.equal(r2.action, "assign");
  assert.equal(r2.speakerRef.id, "S1");

  // Gray-zone vector (0.35 <= cos < 0.5): does NOT spawn new cluster or update centroid
  const s1Before = clusterer.listClusters()[0];
  const rGray = clusterer.assign({ embedding: unitVec(0.42, 0, 0.9075, 0), segmentId: "seg-gray", durationSec: 3 });
  assert.equal(rGray.action, "uncertain");
  assert.equal(rGray.speakerRef.id, "S1");
  assert.equal(rGray.speakerRef.confirmed, false);
  assert.equal(clusterer.listClusters().length, 1);
  assert.equal(clusterer.getCluster("S1").durationSec, s1Before.durationSec);

  // Distinct second voice (cos < 0.35): spawns S2
  const r3 = clusterer.assign({ embedding: unitVec(0, 1, 0, 0), segmentId: "seg-3", durationSec: 4 });
  assert.equal(r3.action, "new");
  assert.equal(r3.speakerRef.id, "S2");
  assert.equal(clusterer.listClusters().length, 2);

  // Distinct third voice on Z axis: spawns S3 (hits speakerMax=3)
  const r4 = clusterer.assign({ embedding: unitVec(0, 0, 1, 0), segmentId: "seg-4", durationSec: 4 });
  assert.equal(r4.action, "new");
  assert.equal(r4.speakerRef.id, "S3");
  assert.equal(clusterer.listClusters().length, 3);

  // Fourth distinct voice on W axis is capped at speakerMax=3
  const rCap = clusterer.assign({ embedding: unitVec(0, 0, 0, 1), segmentId: "seg-cap", durationSec: 4 });
  assert.equal(rCap.action, "capped");
  assert.equal(rCap.speakerRef.confirmed, false);
  assert.equal(clusterer.listClusters().length, 3);

  // Centroid drift pulls S2 closer to S1 until cosine(S1, S2) >= 0.6 -> merge relabel emitted
  const bridge = unitVec(0.5, 0.866, 0, 0);
  let mergedResult = null;
  for (let i = 0; i < 6; i++) {
    const res = clusterer.assign({ embedding: bridge, segmentId: `seg-bridge-${i}`, durationSec: 12 });
    if (res.relabels.length > 0) {
      mergedResult = res;
      break;
    }
  }
  assert.ok(mergedResult, "expected centroid drift to trigger auto-merge");
  assert.equal(mergedResult.relabels[0].from, "S2");
  assert.equal(mergedResult.relabels[0].to, "S1");
  assert.equal(mergedResult.relabels[0].reason, "merge");
  assert.ok(mergedResult.relabels[0].segmentIds.includes("seg-3"));
  assert.equal(clusterer.resolveId("S2"), "S1");
  assert.equal(relabels.length, 1);
  assert.deepEqual(relabels[0], mergedResult.relabels[0]);
});

test("confirmation gate requires user naming OR >=60s duration and >=0.15 cosine margin", () => {
  const clusterer = new SpeakerClusterer();

  // Orthogonal voices: margin is 1.0 (>= 0.15), but duration < 60s -> stays unconfirmed
  const a1 = clusterer.assign({ embedding: unitVec(1, 0, 0, 0), segmentId: "s1-1", durationSec: 30 });
  assert.equal(a1.speakerRef.confirmed, false);
  const b1 = clusterer.assign({ embedding: unitVec(0, 1, 0, 0), segmentId: "s2-1", durationSec: 30 });
  assert.equal(b1.speakerRef.confirmed, false);

  // Bring S1 to 60s total, but feed an ambiguous vector where bestSim - secondSim < 0.15
  // Note: S1=[1,0], S2=[0,1]. vec=[0.74, 0.672] has cos(S1)=0.74, cos(S2)=0.672 -> margin=0.068 < 0.15
  const amb = clusterer.assign({ embedding: unitVec(0.74, 0.672, 0, 0), segmentId: "s1-amb", durationSec: 35 });
  assert.equal(amb.speakerRef.id, "S1");
  assert.ok(clusterer.getCluster("S1").durationSec >= 60);
  assert.equal(amb.speakerRef.confirmed, false, "margin < 0.15 must stay unconfirmed even at >= 60s");

  // Clean utterance on S1 with >= 60s total and margin >= 0.15 -> confirmed: true
  const clear = clusterer.assign({ embedding: unitVec(0.99, 0.14, 0, 0), segmentId: "s1-clear", durationSec: 5 });
  assert.equal(clear.speakerRef.id, "S1");
  assert.equal(clear.speakerRef.confirmed, true);

  // Explicit user naming confirms S2 immediately regardless of duration
  const named = clusterer.nameSpeaker("S2", "Claire");
  assert.deepEqual(named, { id: "S2", confirmed: true, name: "Claire", source: "user" });
  const b2 = clusterer.assign({ embedding: unitVec(0, 1, 0, 0), segmentId: "s2-2", durationSec: 2 });
  assert.equal(b2.speakerRef.confirmed, true);
  assert.equal(b2.speakerRef.name, "Claire");
  assert.equal(b2.speakerRef.source, "user");
});

test("far-field display hides A/B/C letter labels and emits only speaker-change separators", () => {
  const s1Confirmed = { id: "S1", confirmed: true, source: "embedding", score: 0.92 };
  const s2Unconfirmed = { id: "S2", confirmed: false, source: "embedding", score: 0.78 };
  const s2Named = { id: "S2", confirmed: true, name: "Marc", source: "user" };
  const channelUnknown = channelSpeakerRef("system");

  // First utterance: no separator, no letter in far-field mode
  const d1 = formatSpeakerDisplay(s1Confirmed, { farField: true, previous: null, ui: "zh" });
  assert.equal(d1.showLetter, false);
  assert.equal(d1.label, "");
  assert.equal(d1.showLabel, false);
  assert.equal(d1.showSeparator, false);
  assert.doesNotMatch(`${d1.label}${d1.letter}`, /[A-H]|S\d+|说话人|Speaker/);

  // Same speaker repeats -> no separator
  const d1Repeat = formatSpeakerDisplay(s1Confirmed, { farField: true, previous: s1Confirmed, ui: "en" });
  assert.equal(d1Repeat.showSeparator, false);
  assert.equal(d1Repeat.label, "");

  // Speaker switches S1 -> S2 -> separator shown, still no A/B/C letter
  const d2Switch = formatSpeakerDisplay(s2Unconfirmed, { farField: true, previous: s1Confirmed, ui: "zh" });
  assert.equal(d2Switch.showSeparator, true);
  assert.ok(d2Switch.separator.length > 0);
  assert.equal(d2Switch.showLetter, false);
  assert.equal(d2Switch.label, "");

  // User-confirmed name may still be shown without letter code
  const d2Named = formatSpeakerDisplay(s2Named, { farField: true, previous: s1Confirmed, ui: "zh" });
  assert.equal(d2Named.label, "Marc");
  assert.equal(d2Named.showLetter, false);
  assert.equal(d2Named.showSeparator, true);

  // Unknown-to-unknown channel fallback never shows spurious separator
  const dUnknown = formatSpeakerDisplay(channelUnknown, { farField: true, previous: channelUnknown, ui: "zh" });
  assert.equal(dUnknown.showSeparator, false);
  assert.equal(dUnknown.label, "");

  // Near-field comparison
  assert.equal(formatSpeakerDisplay(s1Confirmed, { farField: false, ui: "zh" }).label, "说话人 A");
  assert.equal(formatSpeakerDisplay(s1Confirmed, { farField: false, ui: "en" }).label, "Speaker A");
  assert.equal(formatSpeakerDisplay(s2Unconfirmed, { farField: false, ui: "zh" }).label, "对方");
  assert.equal(formatSpeakerDisplay(s2Unconfirmed, { farField: false, ui: "en" }).label, "the other speaker");
});

test("web-runtime compatibility wraps engine speakers and falls back to channel when unlabeled", () => {
  const fromEngine = speakerRefFromEngine({ label: "spk_0", sessionId: "sess-1" });
  assert.deepEqual(fromEngine, { id: "spk_0", confirmed: false, source: "engine" });

  assert.deepEqual(speakerRefFromEngine(null), { id: null, confirmed: false, source: "channel" });
  assert.deepEqual(speakerRefFromEngine({ label: "  ", sessionId: "sess-1" }), {
    id: null,
    confirmed: false,
    source: "channel",
  });
  assert.deepEqual(channelSpeakerRef("mic"), { id: "me", confirmed: true, source: "channel" });
  assert.deepEqual(channelSpeakerRef("system"), { id: null, confirmed: false, source: "channel" });

  const clusterer = new SpeakerClusterer();
  const a = clusterer.assign({ engineSpeaker: { label: "spk_0", sessionId: "s1" }, segmentId: "seg1", durationSec: 5 });
  assert.equal(a.action, "engine");
  assert.equal(a.speakerRef.source, "engine");
  assert.equal(a.speakerRef.id, "S1");
  assert.equal(a.speakerRef.confirmed, false);

  const b = clusterer.assign({ engineSpeaker: { label: "", sessionId: "s1" }, segmentId: "seg2", durationSec: 5 });
  assert.equal(b.action, "channel");
  assert.deepEqual(b.speakerRef, { id: null, confirmed: false, source: "channel" });
});

test("CAM++ pins the November 2026 asset and accepts only known size and hash pairs", async () => {
  // GitHub release asset 766772763 replaced the file under the same name on 2026-11-19.
  assert.equal(CAMPPLUS_MODEL.size, 29_596_979);
  assert.equal(CAMPPLUS_MODEL.sha256, "98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5");
  assert.deepEqual(CAMPPLUS_MODEL.previous, [
    { size: 29_596_978, sha256: "357a834f702b80161e5b981182c038e18553c1f2ca752ed6cec2052365d4129b" },
  ]);

  const current = Buffer.from("cam012"), older = Buffer.from("cam01");
  const spec = data => ({ size: data.length, sha256: createHash("sha256").update(data).digest("hex") });
  const model = { name: "voice.onnx", url: "https://models.example.invalid/cam", ...spec(current), previous: [spec(older)] };
  for (const data of [older, current]) {
    const dir = mkdtempSync(path.join(rootDir, "revision-"));
    let fetches = 0;
    const cache = createModelFileCache({ dir, model, privacy: false, fetcher: async () => {
      fetches++;
      return new Response(data);
    } });
    const [file, concurrent] = await Promise.all([cache.ensure(), cache.ensure()]);
    assert.equal(file, concurrent);
    assert.equal(fetches, 1);
    assert.deepEqual(readFileSync(file), data);
    assert.deepEqual(await readdir(dir), [model.name]);
    const offline = createModelFileCache({ dir, model, privacy: true, fetcher: () => assert.fail("offline") });
    assert.equal(await offline.ensure(), file);
    assert.equal(offline.status().received, data.length);
    assert.equal(offline.status().total, data.length);
    await writeFile(file, Buffer.alloc(data.length));
    await utimes(file, 100, 100); // Ensure a distinct timestamp even on coarse filesystems.
    assert.equal(await offline.ensure(), null);
    assert.equal(offline.status().phase, "blocked-privacy");
  }

  for (const bytes of [Buffer.alloc(older.length), Buffer.alloc(current.length), Buffer.concat([current, Buffer.of(0)])]) {
    const dir = mkdtempSync(path.join(rootDir, "wrong-revision-"));
    const cache = createModelFileCache({ dir, model, privacy: false, fetcher: async () => new Response(bytes) });
    await assert.rejects(cache.ensure(), /checksum mismatch|exceeds the expected size/);
    assert.deepEqual(await readdir(dir), []);
  }
  const swapped = { ...model, sha256: spec(older).sha256, previous: [{ ...spec(older), sha256: model.sha256 }] };
  const dir = mkdtempSync(path.join(rootDir, "wrong-size-"));
  await assert.rejects(createModelFileCache({
    dir, model: swapped, privacy: false, fetcher: async () => new Response(current),
  }).ensure(), /checksum mismatch/);
  assert.deepEqual(await readdir(dir), []);
});

test("desktop speaker-embedder enforces >=1s VAD gate, caches model atomically, and respects privacy mode", async () => {
  const modelBytes = Buffer.from("ONNX-CAMPPLUS-FIXTURE");
  const modelSpec = {
    id: CAMPPLUS_MODEL.id,
    name: "campplus-fixture.onnx",
    url: "https://models.example.invalid/campplus-fixture.onnx",
    size: modelBytes.length,
    sha256: createHash("sha256").update(modelBytes).digest("hex"),
  };
  assert.ok(CAMPPLUS_MODEL.size > 29_000_000);
  assert.match(CAMPPLUS_MODEL.sha256, /^[0-9a-f]{64}$/);
  assert.equal(MIN_EMBEDDING_SECONDS, 1.0);

  // 1. Privacy mode with no cached model: 0 network calls, graceful null fallback
  const privDir = path.join(rootDir, "models-privacy");
  let privFetches = 0;
  const privEmbedder = createSpeakerEmbedder({
    dir: privDir,
    model: modelSpec,
    privacy: () => true,
    nativeAvailable: true,
    fetcher: async () => {
      privFetches++;
      return new Response(modelBytes);
    },
    createExtractor: () => {
      throw new Error("should not construct extractor without model");
    },
  });
  const privOut = await privEmbedder.extract(makeAudio(1.5), { sampleRate: 16_000 });
  assert.equal(privOut, null);
  assert.equal(privFetches, 0);
  assert.equal(privEmbedder.status().reason, "privacy-model-missing");

  // 2. Short VAD segment (< 1s): skipped before download or extractor creation
  const dlDir = path.join(rootDir, "models-dl");
  let fetches = 0;
  let extractorCalls = 0;
  const fakeExtractor = {
    createStream: () => ({
      samples: null,
      acceptWaveform(wave) {
        this.samples = wave.samples;
      },
      inputFinished() {},
    }),
    isReady: () => true,
    compute(stream, enableExternalBuffer) {
      extractorCalls++;
      assert.equal(enableExternalBuffer, false);
      assert.ok(stream.samples.length >= 16_000);
      return new Float32Array([3, 4, 0]);
    },
  };
  const embedder = createSpeakerEmbedder({
    dir: dlDir,
    model: modelSpec,
    privacy: () => false,
    nativeAvailable: true,
    fetcher: async (url) => {
      fetches++;
      assert.equal(url, modelSpec.url);
      return new Response(modelBytes);
    },
    createExtractor: async (modelPath) => {
      assert.equal(readFileSync(modelPath).equals(modelBytes), true);
      return fakeExtractor;
    },
  });

  const tooShort = await embedder.extract(makeAudio(0.95), { sampleRate: 16_000 });
  assert.equal(tooShort, null);
  assert.equal(fetches, 0, "< 1s must not trigger download");
  assert.equal(extractorCalls, 0);

  // 3. >= 1s segment downloads atomically once, verifies sha256, extracts normalized embedding
  const [resA, resB] = await Promise.all([
    embedder.extract(makeAudio(1.2), { sampleRate: 16_000 }),
    embedder.extract(makeAudio(1.5), { sampleRate: 16_000 }),
  ]);
  assert.equal(fetches, 1, "concurrent calls share a single verified download");
  assert.equal(extractorCalls, 2);
  assert.ok(resA && resB);
  assert.equal(resA.dim, 3);
  assert.ok(Math.abs(resA.embedding[0] - 0.6) < 1e-5);
  assert.ok(Math.abs(resA.embedding[1] - 0.8) < 1e-5);
  assert.deepEqual(await readdir(dlDir), [modelSpec.name]);

  // 4. Privacy mode ON with cached model already present: succeeds offline with 0 fetches
  let offlineFetches = 0;
  const offlineCache = createModelFileCache({
    dir: dlDir,
    model: modelSpec,
    privacy: () => true,
    fetcher: async () => {
      offlineFetches++;
      return new Response(modelBytes);
    },
  });
  const cachedPath = await offlineCache.ensure();
  assert.equal(cachedPath, path.join(dlDir, modelSpec.name));
  assert.equal(offlineFetches, 0);

  // 5. Checksum mismatch never persists partial/corrupt model file
  const badDir = path.join(rootDir, "models-bad");
  const badCache = createModelFileCache({
    dir: badDir,
    model: modelSpec,
    privacy: () => false,
    fetcher: async () => new Response(Buffer.alloc(modelBytes.length)),
  });
  await assert.rejects(badCache.ensure(), /checksum mismatch/);
  await writeFile(path.join(badDir, ".keep"), "");
  assert.deepEqual(await readdir(badDir), [".keep"]);
});

test("offline recluster merges over-split voices with num_clusters=2, preserves names, emits relabels, and writes back", async () => {
  assert.match(PYANNOTE_SEG_MODEL.sha256, /^[0-9a-f]{64}$/);
  assert.ok(PYANNOTE_SEG_MODEL.size > 6_000_000);

  const bus = createSpeechBus();
  const emitted = [];
  bus.on("speakerRelabel", (ev) => emitted.push(ev));

  const id = "mtg_recluster_01";
  const baseAt = 1_700_000_000_000;
  archiveMeeting(
    {
      title: "Architecture sync",
      speakers: { S1: { name: "Alice" } },
      utterances: [
        {
          id: "u1",
          spokenAt: baseAt,
          at: baseAt + 35_000,
          en: "First point from Alice.",
          zh: "Alice 第一点。",
          speaker: "them",
          segmentIds: ["seg-1"],
          speakerRef: { id: "S1", confirmed: true, name: "Alice", source: "user" },
        },
        {
          id: "u2",
          spokenAt: baseAt + 36_000,
          at: baseAt + 76_000,
          en: "Second point from Bob.",
          zh: "Bob 第一点。",
          speaker: "them",
          segmentIds: ["seg-2"],
          speakerRef: { id: "S2", confirmed: false, source: "embedding" },
        },
        {
          id: "u3",
          spokenAt: baseAt + 77_000,
          at: baseAt + 112_000,
          en: "Alice following up.",
          zh: "Alice 跟进。",
          speaker: "them",
          segmentIds: ["seg-3"],
          // Over-split online as S3, actually voice 1 (Alice)
          speakerRef: { id: "S3", confirmed: false, source: "embedding" },
        },
        {
          id: "u4",
          spokenAt: baseAt + 113_000,
          at: baseAt + 148_000,
          en: "Bob confirming.",
          zh: "Bob 确认。",
          speaker: "them",
          segmentIds: ["seg-4"],
          speakerRef: { id: "S2", confirmed: false, source: "embedding" },
        },
        {
          id: "u5",
          spokenAt: baseAt + 149_000,
          at: baseAt + 159_000,
          en: "My own note.",
          zh: "我自己的备注。",
          speaker: "me",
          segmentIds: ["seg-me"],
          speakerRef: { id: "me", confirmed: true, source: "channel" },
        },
      ],
    },
    id,
  );

  // Inject mock extractor: u1 & u3 share voice 1 ([1, 0]), u2 & u4 share voice 2 ([0, 1])
  const vectorsByUtterance = {
    u1: unitVec(0.99, 0.05, 0, 0),
    u2: unitVec(0.05, 0.99, 0, 0),
    u3: unitVec(0.97, 0.08, 0, 0),
    u4: unitVec(0.08, 0.97, 0, 0),
  };
  const result = await reclusterMeeting(id, {
    num_clusters: 2,
    bus,
    extractor: async (_slice, { utterance }) => vectorsByUtterance[utterance.id],
  });

  assert.equal(result.applied, true);
  assert.equal(result.clusterCount, 2);
  assert.equal(result.relabels.length, 1);
  assert.deepEqual(result.relabels[0], {
    from: "S3",
    to: "S1",
    segmentIds: ["seg-3"],
    reason: "offline-recluster",
  });
  assert.deepEqual(emitted, result.relabels);

  // Persisted meeting.json reflects relabeled speakers and confirmation gate
  const saved = getMeeting(id);
  assert.equal(saved.format, 3);
  assert.deepEqual(saved.utterances[0].speakerRef, {
    id: "S1",
    confirmed: true,
    name: "Alice",
    source: "user",
    score: result.meeting.utterances[0].speakerRef.score,
  });
  assert.equal(saved.utterances[2].speakerRef.id, "S1");
  assert.equal(saved.utterances[2].speakerRef.confirmed, true);
  assert.equal(saved.utterances[2].speakerRef.name, "Alice");
  // S2 has >= 60s total (40s + 35s = 75s) and clear margin -> confirmed: true (still unnamed)
  assert.equal(saved.utterances[1].speakerRef.id, "S2");
  assert.equal(saved.utterances[1].speakerRef.confirmed, true);
  assert.equal(saved.utterances[3].speakerRef.id, "S2");
  // Local user utterance ("me") untouched
  assert.deepEqual(saved.utterances[4].speakerRef, { id: "me", confirmed: true, source: "channel" });

  // Downstream memory entries derived from persisted meeting never leak S1/S2/THEM-A..H
  const memLines = saved.utterances.map((u) =>
    memoryLine(
      { at: u.at, kind: "speech", who: u.speaker, speakerRef: u.speakerRef, text: u.en },
      saved.speakers,
    ),
  );
  const joinedMem = memLines.join("\n");
  assert.match(joinedMem, /Alice: First point from Alice\./);
  assert.match(joinedMem, /Alice: Alice following up\./);
  assert.match(joinedMem, /THEM: Second point from Bob\./);
  assert.match(joinedMem, /ME \(the user\): My own note\./);
  assert.doesNotMatch(joinedMem, /THEM-[A-H]|SPEAKER-[A-H]|说话人\s*[A-H]|\bS[1-9]\b/);

  // Diarizer injection forwards numClusters=2 and aligns segments; privacy blocks uncached models
  let capturedNumClusters = null;
  const diarizedRes = await reclusterMeeting(saved, {
    samples: makeAudio(160),
    numClusters: 2,
    persist: false,
    diarizer: ({ numClusters }) => {
      capturedNumClusters = numClusters;
      return [
        { start: 0, end: 36, speaker: 0 },
        { start: 36, end: 77, speaker: 1 },
        { start: 77, end: 113, speaker: 0 },
        { start: 113, end: 150, speaker: 1 },
      ];
    },
  });
  assert.equal(capturedNumClusters, 2);
  assert.equal(diarizedRes.applied, true);
  assert.equal(diarizedRes.clusterCount, 2);

  // Align helper sanity check
  const aligned = alignDiarizationSegments(saved.utterances, [
    { start: 0, end: 35, speaker: 0 },
    { start: 36, end: 76, speaker: 1 },
  ], saved);
  assert.equal(aligned.get(0).speakerKey, "0");
  assert.equal(aligned.get(1).speakerKey, "1");

  // Clusterer offline helper with k=2 merges 3 vectors into 2
  const clustered = clusterEmbeddingsOffline(
    [
      { index: 0, embedding: unitVec(1, 0, 0, 0), durationSec: 10 },
      { index: 1, embedding: unitVec(0.85, 0.52, 0, 0), durationSec: 10 },
      { index: 2, embedding: unitVec(0, 0, 1, 0), durationSec: 10 },
    ],
    { numClusters: 2 },
  );
  assert.equal(clustered.clusters.length, 2);
  assert.equal(clustered.assignments.get(0).clusterIndex, clustered.assignments.get(1).clusterIndex);

  // Privacy mode with uncached pyannote/CAM++ models makes 0 network calls
  let netCalls = 0;
  const privRecluster = await reclusterMeeting(saved, {
    samples: makeAudio(10),
    dir: path.join(rootDir, "empty-recluster-models"),
    privacy: () => true,
    nativeAvailable: true,
    fetcher: async () => {
      netCalls++;
      return new Response();
    },
  });
  assert.equal(privRecluster.applied, false);
  assert.equal(privRecluster.reason, "privacy-model-missing");
  assert.equal(netCalls, 0);
});

test("memory, minutes, and prompts produce zero THEM-[A-H] or 说话人 [A-H] leaks for unconfirmed speakers", () => {
  const leakPattern = /THEM-[A-H]|SPEAKER-[A-H]|说话人\s*[A-H]|Speaker\s+[A-H]/;

  // 1. memoryLine & memoryChunks
  const entries = [
    { at: 1000, kind: "speech", who: "them", spk: "A", text: "Unconfirmed legacy letter A." },
    { at: 2000, kind: "speech", spk: "B", text: "Unconfirmed legacy letter B without who." },
    {
      at: 3000,
      kind: "speech",
      who: "them",
      speakerRef: { id: "S1", confirmed: false, name: "UnconfirmedGuess", source: "embedding" },
      text: "Tentative name must not leak.",
    },
    {
      at: 4000,
      kind: "speech",
      who: "them",
      speakerRef: { id: "S2", confirmed: true, source: "embedding" },
      text: "Confirmed unnamed S2 stays neutral THEM.",
    },
    {
      at: 5000,
      kind: "speech",
      who: "them",
      speakerRef: { id: "S3", confirmed: true, name: "Lin", source: "user" },
      text: "Confirmed named speaker.",
    },
    { at: 6000, kind: "speech", who: "me", text: "My reply." },
  ];
  const speakers = { A: { name: "ShouldNotAppear" }, S1: { name: "ShouldNotAppearEither" } };
  const lines = entries.map((e) => memoryLine(e, speakers));
  assert.match(lines[0], /\] THEM: Unconfirmed legacy letter A\.$/);
  assert.match(lines[1], /\] THEM: Unconfirmed legacy letter B without who\.$/);
  assert.match(lines[2], /\] THEM: Tentative name must not leak\.$/);
  assert.match(lines[3], /\] THEM: Confirmed unnamed S2 stays neutral THEM\.$/);
  assert.match(lines[4], /\] Lin: Confirmed named speaker\.$/);
  assert.match(lines[5], /\] ME \(the user\): My reply\.$/);
  for (const line of lines) {
    assert.doesNotMatch(line, leakPattern);
    assert.doesNotMatch(line, /ShouldNotAppear/);
  }
  const chunked = memoryChunks(entries, 10_000, [], speakers);
  assert.doesNotMatch(chunked.chunks.join("\n"), leakPattern);

  const parts = askParts({
    question: "What did they agree on?",
    hits: [],
    retrievalMode: "search",
    memory: chunked,
  });
  assert.doesNotMatch(parts.map((p) => p.text).join("\n"), leakPattern);

  // 2. minutes.mjs: speakerText, displayMinutes, ownerLabel
  assert.equal(speakerText("THEM-A 同意，SPEAKER-B 跟进，说话人 C 补充", { A: { name: "Lin" } }, "zh"), "Lin 同意，对方 跟进，对方 补充");
  assert.equal(speakerText("THEM-A agreed and SPEAKER-C followed up", { A: { name: "Lin" } }, "en"), "Lin agreed and the other speaker followed up");
  assert.equal(ownerLabel("THEM-C", "zh", {}), "对方");
  assert.equal(ownerLabel("THEM-C", "en", {}), "the other speaker");
  assert.equal(ownerLabel("THEM-B", "zh", { B: { name: "Lin" } }), "Lin");

  const renderedZh = displayMinutes(
    {
      title: "THEM-A 汇报与 SPEAKER-B 讨论",
      summary: ["THEM-A 提出方案", "说话人 C 提出补充"],
      decisions: ["由 THEM-A 牵头"],
      actions: [
        { owner: "THEM-A", task: "发报价" },
        { owner: "THEM-B", task: "确认日程" },
      ],
      open: ["SPEAKER-D 是否参加？"],
      email: { subject: "THEM-B 跟进", body: "感谢 THEM-A 与 SPEAKER-B。" },
      emailTranslation: { subject: "THEM-B follow-up", body: "Thanks THEM-A and SPEAKER-B." },
    },
    { A: { name: "Lin" } },
    "zh",
  );
  assert.equal(renderedZh.actions[0].owner, "Lin");
  assert.equal(renderedZh.actions[1].owner, "对方");
  assert.doesNotMatch(JSON.stringify(renderedZh), leakPattern);

  const renderedEn = displayMinutes(
    {
      title: "THEM-B update",
      summary: ["SPEAKER-B confirmed timeline"],
      actions: [{ owner: "THEM-B", task: "Send spec" }],
    },
    {},
    "en",
  );
  assert.equal(renderedEn.actions[0].owner, "the other speaker");
  assert.match(renderedEn.summary[0], /the other speaker confirmed timeline/);
  assert.doesNotMatch(JSON.stringify(renderedEn), leakPattern);

  // 3. prompts.mjs: explicit prohibition and zero leak examples in templates
  const ckPrompt = checkpointSystem("zh");
  const minPrompt = minutesSystem({ userLang: "zh", meetingLang: "en", date: Date.now() });
  const mailPrompt = minutesEmailSystem({ userLang: "zh", meetingLang: "en" });
  for (const p of [ckPrompt, minPrompt, mailPrompt]) {
    assert.match(p, /Never output internal voiceprint or speaker codes/i);
    assert.doesNotMatch(p, leakPattern);
  }
});
