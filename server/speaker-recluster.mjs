// Post-meeting offline speaker diarization and reclustering (pyannote-seg-3.0 + CAM++
// via sherpa-onnx-node, plus injectable mock extractor/diarizer for unit tests).

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { settings, writeAtomic } from "./config.mjs";
import { getMeeting, meetingFolder, updateArchivedMinutes } from "./history.mjs";
import {
  CAMPPLUS_MODEL,
  EMBEDDING_SAMPLE_RATE,
  createModelFileCache,
  isSherpaNativeAvailable,
  speakerModelsDirectory,
  toFloat32Pcm16k,
} from "./speaker-embedder.mjs";
import { audioSecondAt, lineStart } from "../src/lib/audio-timeline.mjs";
import { MEETING_FORMAT_VERSION, cleanSpeakerRef } from "../src/lib/meeting-format.mjs";
import { meetingFiles } from "../src/lib/meeting-markdown.mjs";
import {
  DEFAULT_CLUSTER_OPTIONS,
  cosineSimilarity,
  l2Normalize,
} from "../src/lib/speech/speaker-cluster.mjs";

const runExecFile = promisify(execFile);

/** @typedef {import("../src/lib/speech/contracts.ts").SpeakerRelabel} SpeakerRelabel */

export const PYANNOTE_SEG_MODEL = Object.freeze({
  id: "pyannote-segmentation-3.0",
  name: "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
  dirName: "sherpa-onnx-pyannote-segmentation-3-0",
  fileName: "model.onnx",
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
  size: 6_958_444,
  sha256: "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
});

/**
 * Verified on-demand cache for the pyannote-segmentation-3.0 ONNX model (~6.9 MB).
 * Respects privacy mode: returns null with zero network calls when uncached.
 */
export function createPyannoteCache({
  dir = speakerModelsDirectory(),
  model = PYANNOTE_SEG_MODEL,
  url = process.env.GLOSS_PYANNOTE_MODEL_URL || model.url,
  sourceFile = null,
  fetcher = fetch,
  privacy = () => Boolean(settings({ raw: true }).privacy),
} = {}) {
  const modelDir = path.join(dir, model.id);
  const modelFile = path.join(modelDir, model.fileName);
  const int8File = path.join(modelDir, "model.int8.onnx");
  const archive = createModelFileCache({
    dir: path.join(dir, "downloads"),
    model,
    url,
    bundled: null,
    sourceFile,
    fetcher,
    privacy,
  });
  let pending = null;

  async function existingModel() {
    for (const candidate of [modelFile, int8File]) {
      const info = await stat(candidate).catch(() => null);
      if (info?.isFile() && info.size > 0) return candidate;
    }
    return null;
  }

  async function materialize() {
    const present = await existingModel();
    if (present) return present;
    const archiveFile = await archive.ensure();
    if (!archiveFile) return null;

    await mkdir(modelDir, { recursive: true });
    const staging = await mkdtemp(path.join(dir, ".pyannote-extract-"));
    try {
      const tar =
        process.platform === "win32"
          ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
          : "tar";
      await runExecFile(
        tar,
        ["-xf", archiveFile, "-C", staging, "--strip-components=1", "--", `${model.dirName}/${model.fileName}`],
        { timeout: 90_000, windowsHide: true },
      );
      const extracted = path.join(staging, model.fileName);
      const info = await stat(extracted).catch(() => null);
      if (!info?.isFile() || info.size <= 0) {
        throw new Error("Extracted pyannote model is missing or empty.");
      }
      if (!(await existingModel())) {
        try {
          await rename(extracted, modelFile);
        } catch (error) {
          if (!(await existingModel())) throw error;
        }
      }
      return modelFile;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  return {
    path: modelFile,
    status: () => archive.status(),
    async isReady() {
      return Boolean(await existingModel());
    },
    ensure() {
      pending ??= materialize().finally(() => {
        pending = null;
      });
      return pending;
    },
  };
}

/**
 * Compute `[startSec, endSec, durationSec]` for an utterance relative to the meeting audio.
 */
export function utteranceAudioWindow(utterance, meeting = {}) {
  if (
    utterance?.span &&
    Number.isFinite(utterance.span.start) &&
    Number.isFinite(utterance.span.end)
  ) {
    const startSec = Math.max(0, utterance.span.start / 1000);
    const endSec = Math.max(startSec, utterance.span.end / 1000);
    return { startSec, endSec, durationSec: Math.max(0, endSec - startSec) };
  }
  const segments = meeting?.audio?.segments;
  if (Array.isArray(segments) && segments.length > 0) {
    const startSec = Math.max(0, audioSecondAt(segments, lineStart(utterance)));
    const endSec = Math.max(startSec, audioSecondAt(segments, utterance?.at));
    return { startSec, endSec, durationSec: Math.max(0, endSec - startSec) };
  }
  let origin = Number.isFinite(meeting?.startedAt) ? meeting.startedAt : 0;
  if (Array.isArray(meeting?.utterances)) {
    for (const item of meeting.utterances) {
      const candidate = Number.isFinite(item?.spokenAt) ? item.spokenAt : lineStart(item);
      if (Number.isFinite(candidate) && candidate > 0 && candidate < origin) {
        origin = candidate;
      }
    }
  }
  const startMs = Number.isFinite(utterance?.spokenAt) ? utterance.spokenAt : lineStart(utterance);
  const endMs = Number.isFinite(utterance?.at) ? utterance.at : startMs;
  const startSec = Math.max(0, (startMs - origin) / 1000);
  const endSec = Math.max(startSec, (endMs - origin) / 1000);
  return { startSec, endSec, durationSec: Math.max(0, endSec - startSec) };
}

/**
 * Align sherpa `OfflineSpeakerDiarization` time segments onto utterances by maximum overlap.
 * @param {any[]} utterances
 * @param {{ start: number, end: number, speaker: number | string }[]} diarizedSegments
 * @param {any} [meeting]
 * @returns {Map<number, { speakerKey: string, durationSec: number }>}
 */
export function alignDiarizationSegments(utterances, diarizedSegments, meeting = {}) {
  const result = new Map();
  const segments = Array.isArray(diarizedSegments) ? diarizedSegments : [];
  for (let idx = 0; idx < utterances.length; idx++) {
    const u = utterances[idx];
    if (!u || u.speaker === "me" || u.speakerRef?.id === "me") continue;
    const win = utteranceAudioWindow(u, meeting);
    const overlapBySpeaker = new Map();
    for (const seg of segments) {
      if (!seg || !Number.isFinite(seg.start) || !Number.isFinite(seg.end)) continue;
      const overlap = Math.min(win.endSec, seg.end) - Math.max(win.startSec, seg.start);
      if (overlap <= 0) continue;
      const key = String(seg.speaker);
      overlapBySpeaker.set(key, (overlapBySpeaker.get(key) ?? 0) + overlap);
    }
    let bestKey = "";
    let bestOverlap = 0;
    for (const [key, overlap] of overlapBySpeaker.entries()) {
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestKey = key;
      }
    }
    if (bestKey) {
      result.set(idx, { speakerKey: bestKey, durationSec: win.durationSec });
    }
  }
  return result;
}

/**
 * Offline agglomerative cosine clustering followed by 2-pass spherical k-means refinement.
 * When `numClusters > 0`, merges down to at most `numClusters` clusters.
 * @param {{ index: number, embedding: ArrayLike<number>, durationSec?: number }[]} items
 * @param {{ numClusters?: number, threshold?: number }} [options]
 */
export function clusterEmbeddingsOffline(items, { numClusters = -1, threshold = 0.5 } = {}) {
  const valid = [];
  for (const item of Array.isArray(items) ? items : []) {
    const vec = l2Normalize(item?.embedding);
    if (!vec) continue;
    const durationSec = Number.isFinite(item.durationSec) && item.durationSec > 0 ? item.durationSec : 0;
    valid.push({
      index: item.index,
      vec,
      durationSec,
      weight: durationSec > 0 ? durationSec : 1,
    });
  }
  if (valid.length === 0) {
    return { assignments: new Map(), clusters: [] };
  }

  const targetK = Number.isFinite(numClusters) && numClusters > 0 ? Math.floor(numClusters) : -1;
  let clusters = valid.map((item, pos) => {
    const sum = new Float64Array(item.vec.length);
    for (let d = 0; d < item.vec.length; d++) sum[d] = item.vec[d] * item.weight;
    return {
      members: [pos],
      sum,
      weight: item.weight,
      centroid: item.vec,
      durationSec: item.durationSec,
    };
  });

  while (clusters.length > 1) {
    if (targetK > 0 && clusters.length <= targetK) break;
    let bestI = 0;
    let bestJ = 1;
    let bestSim = -Infinity;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const sim = cosineSimilarity(clusters[i].centroid, clusters[j].centroid);
        if (sim > bestSim) {
          bestSim = sim;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (targetK <= 0 && bestSim < threshold) break;
    const keep = clusters[bestI];
    const drop = clusters[bestJ];
    for (let d = 0; d < keep.sum.length; d++) keep.sum[d] += drop.sum[d];
    keep.weight += drop.weight;
    keep.durationSec += drop.durationSec;
    keep.members.push(...drop.members);
    keep.centroid = l2Normalize(keep.sum) || keep.centroid;
    clusters.splice(bestJ, 1);
  }

  // Two spherical k-means refinement passes over duration-weighted centroids.
  if (clusters.length >= 2) {
    for (let pass = 0; pass < 2; pass++) {
      const buckets = clusters.map(() => []);
      for (let pos = 0; pos < valid.length; pos++) {
        const item = valid[pos];
        let bestC = 0;
        let bestSim = -Infinity;
        for (let c = 0; c < clusters.length; c++) {
          const sim = cosineSimilarity(item.vec, clusters[c].centroid);
          if (sim > bestSim) {
            bestSim = sim;
            bestC = c;
          }
        }
        buckets[bestC].push(pos);
      }
      const next = [];
      for (const members of buckets) {
        if (members.length === 0) continue;
        const dim = valid[members[0]].vec.length;
        const sum = new Float64Array(dim);
        let weight = 0;
        let durationSec = 0;
        for (const pos of members) {
          const item = valid[pos];
          for (let d = 0; d < dim; d++) sum[d] += item.vec[d] * item.weight;
          weight += item.weight;
          durationSec += item.durationSec;
        }
        const centroid = l2Normalize(sum);
        if (centroid) {
          next.push({ members, sum, weight, centroid, durationSec });
        }
      }
      if (next.length > 0) clusters = next;
    }
  }

  clusters.sort(
    (a, b) =>
      Math.min(...a.members.map((p) => valid[p].index)) -
      Math.min(...b.members.map((p) => valid[p].index)),
  );

  const assignments = new Map();
  const outClusters = clusters.map((c, clusterIndex) => ({
    indices: c.members.map((p) => valid[p].index).sort((a, b) => a - b),
    centroid: c.centroid,
    durationSec: c.durationSec,
    clusterIndex,
  }));

  for (let c = 0; c < clusters.length; c++) {
    for (const pos of clusters[c].members) {
      const item = valid[pos];
      const score = cosineSimilarity(item.vec, clusters[c].centroid);
      let secondScore = -Infinity;
      for (let other = 0; other < clusters.length; other++) {
        if (other === c) continue;
        const sim = cosineSimilarity(item.vec, clusters[other].centroid);
        if (sim > secondScore) secondScore = sim;
      }
      const margin = secondScore === -Infinity ? Infinity : score - secondScore;
      assignments.set(item.index, { clusterIndex: c, score, secondScore, margin });
    }
  }

  return { assignments, clusters: outClusters };
}

function existingUtteranceId(u) {
  if (typeof u?.speakerRef?.id === "string" && u.speakerRef.id.trim()) return u.speakerRef.id.trim();
  if (typeof u?.spk === "string" && /^[A-H]$/.test(u.spk)) return u.spk;
  return "";
}

function userNamedForUtterance(u, speakers) {
  const id = existingUtteranceId(u);
  if (u?.speakerRef?.source === "user" && typeof u.speakerRef.name === "string" && u.speakerRef.name.trim()) {
    return u.speakerRef.name.trim().slice(0, 80);
  }
  if (id && typeof speakers?.[id]?.name === "string" && speakers[id].name.trim() && speakers[id]?.confirmed !== false) {
    return speakers[id].name.trim().slice(0, 80);
  }
  return "";
}

/**
 * Assign canonical meeting speaker IDs (`S1`, `S2`, ... or preserved user-named IDs)
 * to offline clusters without reusing an ID across two distinct clusters.
 */
function resolveClusterIdentities(clusters, utterances, speakers) {
  const statsByCluster = clusters.map((c) => {
    const idStats = new Map();
    for (const idx of c.indices) {
      const u = utterances[idx];
      const id = existingUtteranceId(u);
      if (!id || id === "me") continue;
      const dur = utteranceAudioWindow(u).durationSec || 1;
      const named = userNamedForUtterance(u, speakers);
      const entry = idStats.get(id) ?? { id, duration: 0, count: 0, name: "" };
      entry.duration += dur;
      entry.count += 1;
      if (named && !entry.name) entry.name = named;
      idStats.set(id, entry);
    }
    return [...idStats.values()].sort(
      (a, b) => Number(Boolean(b.name)) - Number(Boolean(a.name)) || b.duration - a.duration || b.count - a.count,
    );
  });

  const assigned = new Array(clusters.length).fill(null);
  const claimed = new Set(["me"]);

  // Pass 1: preserve user-named speaker anchors first (strongest duration anchor wins conflicts).
  const anchorCandidates = [];
  for (let c = 0; c < clusters.length; c++) {
    for (const entry of statsByCluster[c]) {
      if (entry.name) anchorCandidates.push({ c, ...entry });
    }
  }
  anchorCandidates.sort((a, b) => b.duration - a.duration || b.count - a.count || a.c - b.c);
  for (const cand of anchorCandidates) {
    if (assigned[cand.c] || claimed.has(cand.id)) continue;
    claimed.add(cand.id);
    assigned[cand.c] = { id: cand.id, name: cand.name };
  }

  // Pass 2: preserve dominant existing speaker ID when unambiguous.
  for (let c = 0; c < clusters.length; c++) {
    if (assigned[c]) continue;
    const candidate = statsByCluster[c].find((entry) => !claimed.has(entry.id));
    if (candidate) {
      claimed.add(candidate.id);
      assigned[c] = { id: candidate.id, name: candidate.name };
    }
  }

  // Pass 3: allocate fresh S1, S2, ... IDs for remaining clusters.
  let seq = 1;
  for (let c = 0; c < clusters.length; c++) {
    if (assigned[c]) continue;
    while (claimed.has(`S${seq}`)) seq++;
    const id = `S${seq++}`;
    claimed.add(id);
    assigned[c] = { id, name: "" };
  }
  return assigned;
}

/**
 * Post-meeting offline speaker reclustering using pyannote-segmentation-3.0 + CAM++
 * (or an injected `extractor` / `diarizer`). Emits `SpeakerRelabel[]` with
 * `reason: "offline-recluster"` and writes updated speakers back to the meeting.
 *
 * @param {string | Record<string, any>} meetingOrId
 * @param {{
 *   samples?: Float32Array | Int16Array | ArrayLike<number>,
 *   sampleRate?: number,
 *   numClusters?: number,
 *   num_clusters?: number,
 *   speakerMax?: number,
 *   threshold?: number,
 *   confirmMinSeconds?: number,
 *   confirmMinMargin?: number,
 *   extractor?: (slice: Float32Array | null, ctx: { utterance: any, index: number, startSec: number, endSec: number, durationSec: number }) => Promise<any> | any,
 *   diarizer?: (ctx: { samples: Float32Array, sampleRate: number, numClusters: number, threshold: number }) => Promise<{ start: number, end: number, speaker: number | string }[]> | { start: number, end: number, speaker: number | string }[],
 *   createDiarizer?: (config: any) => { process: (samples: Float32Array) => { start: number, end: number, speaker: number | string }[] },
 *   nativeAvailable?: boolean,
 *   dir?: string,
 *   fetcher?: typeof fetch,
 *   privacy?: boolean | (() => boolean),
 *   numThreads?: number,
 *   bus?: { emit?: (topic: "speakerRelabel", payload: SpeakerRelabel) => void } | null,
 *   meetingPath?: string,
 *   persist?: boolean,
 *   ui?: string,
 * }} [options]
 */
export async function reclusterMeeting(meetingOrId, options = {}) {
  const meeting = typeof meetingOrId === "string" ? getMeeting(meetingOrId) : meetingOrId;
  if (!meeting || !Array.isArray(meeting.utterances)) {
    return { applied: false, reason: "meeting-not-found", meeting: null, relabels: [], clusterCount: 0 };
  }

  const rawNumClusters = options.numClusters ?? options.num_clusters ?? options.speakerMax;
  const numClusters = Number.isFinite(rawNumClusters) && rawNumClusters > 0 ? Math.floor(rawNumClusters) : -1;
  const threshold = Number.isFinite(options.threshold)
    ? options.threshold
    : DEFAULT_CLUSTER_OPTIONS.assignThreshold;
  const confirmMinSeconds = Number.isFinite(options.confirmMinSeconds)
    ? options.confirmMinSeconds
    : DEFAULT_CLUSTER_OPTIONS.confirmMinSeconds;
  const confirmMinMargin = Number.isFinite(options.confirmMinMargin)
    ? options.confirmMinMargin
    : DEFAULT_CLUSTER_OPTIONS.confirmMinMargin;

  const remoteIndices = [];
  for (let i = 0; i < meeting.utterances.length; i++) {
    const u = meeting.utterances[i];
    if (!u || u.speaker === "me" || u.speakerRef?.id === "me") continue;
    remoteIndices.push(i);
  }
  if (remoteIndices.length === 0) {
    return { applied: false, reason: "no-remote-utterances", meeting, relabels: [], clusterCount: 0 };
  }

  const pcm16k = options.samples
    ? toFloat32Pcm16k(options.samples, options.sampleRate ?? EMBEDDING_SAMPLE_RATE)
    : null;

  let assignments = new Map();
  let clusters = [];

  if (typeof options.extractor === "function") {
    const items = [];
    for (const idx of remoteIndices) {
      const u = meeting.utterances[idx];
      const win = utteranceAudioWindow(u, meeting);
      let slice = null;
      if (pcm16k && pcm16k.length > 0 && win.endSec > win.startSec) {
        const from = Math.max(0, Math.floor(win.startSec * EMBEDDING_SAMPLE_RATE));
        const to = Math.min(pcm16k.length, Math.ceil(win.endSec * EMBEDDING_SAMPLE_RATE));
        if (to > from) slice = pcm16k.subarray(from, to);
      } else if (u.samples) {
        slice = toFloat32Pcm16k(u.samples, options.sampleRate ?? EMBEDDING_SAMPLE_RATE);
      }
      const extracted = await options.extractor(slice, {
        utterance: u,
        index: idx,
        startSec: win.startSec,
        endSec: win.endSec,
        durationSec: win.durationSec,
      });
      const rawVec =
        extracted && typeof extracted === "object" && "embedding" in extracted
          ? extracted.embedding
          : extracted;
      const vec = l2Normalize(rawVec);
      if (!vec) continue;
      items.push({
        index: idx,
        embedding: vec,
        durationSec: Number.isFinite(extracted?.durationSec) ? extracted.durationSec : win.durationSec,
      });
    }
    if (items.length === 0) {
      return { applied: false, reason: "no-embeddings", meeting, relabels: [], clusterCount: 0 };
    }
    ({ assignments, clusters } = clusterEmbeddingsOffline(items, { numClusters, threshold }));
  } else {
    if (!pcm16k || pcm16k.length === 0) {
      return { applied: false, reason: "no-audio", meeting, relabels: [], clusterCount: 0 };
    }
    let diarizedSegments;
    if (typeof options.diarizer === "function") {
      diarizedSegments = await options.diarizer({
        samples: pcm16k,
        sampleRate: EMBEDDING_SAMPLE_RATE,
        numClusters,
        threshold,
      });
    } else {
      if (!options.createDiarizer && !(options.nativeAvailable ?? isSherpaNativeAvailable())) {
        return { applied: false, reason: "native-unavailable", meeting, relabels: [], clusterCount: 0 };
      }
      const modelsDir = options.dir ?? speakerModelsDirectory();
      const privacy = options.privacy ?? (() => Boolean(settings({ raw: true }).privacy));
      const fetcher = options.fetcher ?? fetch;
      const pyannoteCache = createPyannoteCache({ dir: modelsDir, fetcher, privacy });
      const campplusCache = createModelFileCache({ dir: modelsDir, model: CAMPPLUS_MODEL, fetcher, privacy });

      let segPath;
      let embPath;
      try {
        [segPath, embPath] = await Promise.all([pyannoteCache.ensure(), campplusCache.ensure()]);
      } catch {
        return { applied: false, reason: "download-failed", meeting, relabels: [], clusterCount: 0 };
      }
      if (!segPath || !embPath) {
        const blocked =
          pyannoteCache.status().phase === "blocked-privacy" ||
          campplusCache.status().phase === "blocked-privacy";
        return {
          applied: false,
          reason: blocked ? "privacy-model-missing" : "model-unavailable",
          meeting,
          relabels: [],
          clusterCount: 0,
        };
      }
      const numThreads = options.numThreads ?? Math.min(2, availableParallelism());
      const diarizerConfig = {
        segmentation: {
          pyannote: { model: segPath },
          numThreads,
          debug: false,
          provider: "cpu",
        },
        embedding: {
          model: embPath,
          numThreads,
          debug: false,
          provider: "cpu",
        },
        clustering: {
          numClusters: numClusters > 0 ? numClusters : -1,
          threshold,
        },
        minDurationOn: 0.3,
        minDurationOff: 0.5,
      };
      let diarizer;
      if (typeof options.createDiarizer === "function") {
        diarizer = await options.createDiarizer(diarizerConfig);
      } else {
        const mod = await import("sherpa-onnx-node");
        const sherpa = mod.default ?? mod;
        diarizer = new sherpa.OfflineSpeakerDiarization(diarizerConfig);
      }
      diarizedSegments = diarizer.process(pcm16k);
    }

    const aligned = alignDiarizationSegments(meeting.utterances, diarizedSegments, meeting);
    if (aligned.size === 0) {
      return { applied: false, reason: "no-diarized-segments", meeting, relabels: [], clusterCount: 0 };
    }
    const grouped = new Map();
    for (const [idx, info] of aligned.entries()) {
      let group = grouped.get(info.speakerKey);
      if (!group) {
        group = { indices: [], durationSec: 0 };
        grouped.set(info.speakerKey, group);
      }
      group.indices.push(idx);
      group.durationSec += info.durationSec;
    }
    clusters = [...grouped.values()]
      .sort((a, b) => a.indices[0] - b.indices[0])
      .map((g, clusterIndex) => ({ ...g, clusterIndex }));
    for (let c = 0; c < clusters.length; c++) {
      for (const idx of clusters[c].indices) {
        assignments.set(idx, { clusterIndex: c, score: 1, secondScore: -Infinity, margin: Infinity });
      }
    }
  }

  if (clusters.length === 0 || assignments.size === 0) {
    return { applied: false, reason: "no-clusters", meeting, relabels: [], clusterCount: 0 };
  }

  const speakers = meeting.speakers && typeof meeting.speakers === "object" ? meeting.speakers : {};
  const identities = resolveClusterIdentities(clusters, meeting.utterances, speakers);

  // Compute total speaking duration per cluster from utterance timelines when needed.
  const clusterDuration = clusters.map((c) => {
    if (c.durationSec > 0) return c.durationSec;
    return c.indices.reduce((sum, idx) => sum + utteranceAudioWindow(meeting.utterances[idx], meeting).durationSec, 0);
  });

  /** @type {Map<string, { from: string, to: string, segmentIds: string[] }>} */
  const relabelGroups = new Map();

  const updatedUtterances = meeting.utterances.map((u, idx) => {
    const assign = assignments.get(idx);
    if (!assign) return u;
    const identity = identities[assign.clusterIndex];
    const toId = identity.id;
    const anchorName = identity.name;
    const totalDur = clusterDuration[assign.clusterIndex] ?? 0;
    const confirmed = Boolean(anchorName) || (totalDur >= confirmMinSeconds && assign.margin >= confirmMinMargin);
    const nextRef = cleanSpeakerRef({
      id: toId,
      confirmed,
      ...(anchorName ? { name: anchorName } : {}),
      source: anchorName ? "user" : "embedding",
      ...(Number.isFinite(assign.score) ? { score: assign.score } : {}),
    });

    const oldId = existingUtteranceId(u);
    if (oldId !== toId) {
      const segs =
        Array.isArray(u.segmentIds) && u.segmentIds.length > 0
          ? u.segmentIds
          : u.id
            ? [u.id]
            : [];
      const key = `${oldId}\0${toId}`;
      let group = relabelGroups.get(key);
      if (!group) {
        group = { from: oldId, to: toId, segmentIds: [] };
        relabelGroups.set(key, group);
      }
      for (const s of segs) {
        if (s && !group.segmentIds.includes(s)) group.segmentIds.push(s);
      }
    }

    const next = { ...u, speakerRef: nextRef };
    if (/^[A-H]$/.test(toId) && u.spk !== undefined) {
      next.spk = toId;
    } else {
      delete next.spk;
    }
    return next;
  });

  /** @type {SpeakerRelabel[]} */
  const relabels = [...relabelGroups.values()].map((g) => ({
    from: g.from,
    to: g.to,
    segmentIds: g.segmentIds,
    reason: "offline-recluster",
  }));
  for (const relabel of relabels) {
    options.bus?.emit?.("speakerRelabel", relabel);
  }

  const updatedMeeting = {
    ...meeting,
    format: MEETING_FORMAT_VERSION,
    utterances: updatedUtterances,
  };

  if (options.meetingPath) {
    writeAtomic(options.meetingPath, JSON.stringify(updatedMeeting));
  } else if (typeof meetingOrId === "string" && options.persist !== false) {
    updateArchivedMinutes(meetingOrId, {
      format: MEETING_FORMAT_VERSION,
      utterances: updatedMeeting.utterances,
      speakers: updatedMeeting.speakers,
    });
    const folder = meetingFolder(meetingOrId);
    if (folder) {
      const ui = updatedMeeting.archiveLang ?? options.ui ?? "zh";
      const files = meetingFiles(updatedMeeting, ui);
      if (files["transcript.md"]) writeAtomic(path.join(folder, "transcript.md"), files["transcript.md"]);
      if (files["minutes.md"]) writeAtomic(path.join(folder, "minutes.md"), files["minutes.md"]);
    }
  }

  return {
    applied: true,
    reason: "ok",
    meeting: updatedMeeting,
    relabels,
    clusterCount: clusters.length,
  };
}
