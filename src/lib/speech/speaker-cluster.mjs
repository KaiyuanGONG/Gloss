// Gloss v1.2.0 — online speaker clustering, confirmation gating, far-field display,
// and engine/channel compatibility (pure JS, zero node: imports).
import { VoiceprintClusters } from "./voiceprint-cluster.mjs";

/** @typedef {import("./contracts.ts").SpeakerRef} SpeakerRef */
/** @typedef {import("./contracts.ts").SpeakerRelabel} SpeakerRelabel */
/** @typedef {import("./contracts.ts").EngineSpeaker} EngineSpeaker */
/** @typedef {import("./contracts.ts").ChannelId} ChannelId */

export const SPEAKER_LETTERS = "ABCDEFGH";

export const DEFAULT_CLUSTER_OPTIONS = Object.freeze({
  assignThreshold: 0.5,
  newClusterThreshold: 0.35,
  mergeThreshold: 0.6,
  speakerMax: 8,
  confirmMinSeconds: 60,
  confirmMinMargin: 0.15,
});

/**
 * L2-normalize an embedding vector into a unit-length Float32Array.
 * Returns null if empty, non-finite, or near-zero norm.
 * @param {ArrayLike<number> | null | undefined} vector
 * @returns {Float32Array | null}
 */
export function l2Normalize(vector) {
  if (!vector || typeof vector.length !== "number" || vector.length === 0) return null;
  let normSq = 0;
  for (let i = 0; i < vector.length; i++) {
    const v = vector[i];
    if (!Number.isFinite(v)) return null;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm <= 1e-12) return null;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = vector[i] / norm;
  return out;
}

/**
 * Cosine similarity between two vectors, clamped to [-1, 1].
 * Returns 0 on invalid, mismatched, or zero-norm vectors.
 * @param {ArrayLike<number> | null | undefined} a
 * @param {ArrayLike<number> | null | undefined} b
 * @returns {number}
 */
export function cosineSimilarity(a, b) {
  if (!a || !b || typeof a.length !== "number" || typeof b.length !== "number") return 0;
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return 0;
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (!Number.isFinite(denom) || denom <= 1e-12) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

/**
 * Map a cluster ID ("S1".."S8" or "A".."H") to a display letter A..H, else "".
 * @param {string | null | undefined} id
 * @returns {string}
 */
export function speakerLetter(id) {
  if (typeof id !== "string") return "";
  const trimmed = id.trim();
  if (/^[A-H]$/.test(trimmed)) return trimmed;
  const m = /^S([1-9]\d*)$/.exec(trimmed);
  if (!m) return "";
  const idx = Number(m[1]) - 1;
  return idx >= 0 && idx < SPEAKER_LETTERS.length ? SPEAKER_LETTERS[idx] : "";
}

/** Project a display letter back to the meeting's stable cluster id. */
export function speakerClusterId(id) {
  const letter = speakerLetter(id);
  return letter ? "S" + (SPEAKER_LETTERS.indexOf(letter) + 1) : id || null;
}

/**
 * Channel-based SpeakerRef fallback when no embedding or engine diarization is present.
 * @param {ChannelId} [channel]
 * @returns {SpeakerRef}
 */
export function channelSpeakerRef(channel = "system") {
  if (channel === "mic") {
    return { id: "me", confirmed: true, source: "channel" };
  }
  return { id: null, confirmed: false, source: "channel" };
}

/**
 * Wrap an engine-supplied diarization speaker label into a SpeakerRef,
 * or fall back to an unassigned channel SpeakerRef when missing.
 * @param {EngineSpeaker | null | undefined} engineSpeaker
 * @param {{ name?: string, confirmed?: boolean }} [options]
 * @returns {SpeakerRef}
 */
export function speakerRefFromEngine(engineSpeaker, options = {}) {
  const rawLabel = typeof engineSpeaker?.label === "string" ? engineSpeaker.label.trim() : "";
  if (!rawLabel) {
    return { id: null, confirmed: false, source: "channel" };
  }
  const cleanName = typeof options.name === "string" && options.name.trim()
    ? options.name.trim().slice(0, 80)
    : undefined;
  const confirmed = Boolean(options.confirmed ?? Boolean(cleanName));
  return {
    id: rawLabel,
    confirmed,
    ...(cleanName ? { name: cleanName } : {}),
    source: "engine",
  };
}

/**
 * Format how a speaker should be presented in the UI.
 * In far-field mode (`farField: true`), letter/code badges (A/B/C/S1) are never
 * emitted for unnamed speakers; only speaker-change separators are shown.
 * @param {SpeakerRef | null | undefined} speakerRef
 * @param {{ farField?: boolean, previous?: SpeakerRef | null | undefined, ui?: string }} [options]
 */
export function formatSpeakerDisplay(speakerRef, { farField = false, previous = null, ui = "zh" } = {}) {
  const currId = typeof speakerRef?.id === "string" && speakerRef.id ? speakerRef.id : null;
  const prevId = typeof previous?.id === "string" && previous.id ? previous.id : null;
  const changed = Boolean(currId && prevId && currId !== prevId);
  const separator = changed ? "—" : "";
  const confirmedName =
    speakerRef?.confirmed === true && typeof speakerRef.name === "string" && speakerRef.name.trim()
      ? speakerRef.name.trim()
      : "";

  if (farField) {
    if (confirmedName) {
      return {
        label: confirmedName,
        showLabel: true,
        showLetter: false,
        letter: "",
        showSeparator: changed,
        separator,
      };
    }
    return {
      label: "",
      showLabel: false,
      showLetter: false,
      letter: "",
      showSeparator: changed,
      separator,
    };
  }

  if (speakerRef?.id === "me" && speakerRef?.source === "channel") {
    return {
      label: ui === "en" ? "Me" : "我",
      showLabel: true,
      showLetter: false,
      letter: "",
      showSeparator: changed,
      separator,
    };
  }

  if (confirmedName) {
    return {
      label: confirmedName,
      showLabel: true,
      showLetter: false,
      letter: "",
      showSeparator: changed,
      separator,
    };
  }

  if (speakerRef?.confirmed === true && speakerRef.id) {
    const letter = speakerLetter(speakerRef.id);
    const label = letter ? (ui === "en" ? `Speaker ${letter}` : `说话人 ${letter}`) : speakerRef.id;
    return {
      label,
      showLabel: true,
      showLetter: Boolean(letter),
      letter,
      showSeparator: changed,
      separator,
    };
  }

  return {
    label: ui === "en" ? "the other speaker" : "对方",
    showLabel: true,
    showLetter: false,
    letter: "",
    showSeparator: changed,
    separator,
  };
}

function addWeightedVector(sum, vec, weight) {
  for (let i = 0; i < vec.length; i++) sum[i] += vec[i] * weight;
}

function pushUnique(list, item) {
  if (item && !list.includes(item)) list.push(item);
}

/**
 * Dual-threshold online cosine speaker clusterer with centroid auto-merge,
 * confirmation gating, and SpeechBus `speakerRelabel` event emission.
 */
export class SpeakerClusterer {
  /**
   * @param {{
   *   assignThreshold?: number,
   *   newClusterThreshold?: number,
   *   mergeThreshold?: number,
   *   speakerMax?: number,
   *   confirmMinSeconds?: number,
   *   confirmMinMargin?: number,
   *   voiceprint?: boolean,
   *   separation?: "fewer" | "normal" | "more",
   *   bus?: { emit?: (topic: "speakerRelabel", payload: SpeakerRelabel) => void } | null,
   *   onRelabel?: ((relabel: SpeakerRelabel) => void) | null,
   * }} [options]
   */
  constructor(options = {}) {
    const {
      assignThreshold = DEFAULT_CLUSTER_OPTIONS.assignThreshold,
      newClusterThreshold = DEFAULT_CLUSTER_OPTIONS.newClusterThreshold,
      mergeThreshold = DEFAULT_CLUSTER_OPTIONS.mergeThreshold,
      speakerMax = DEFAULT_CLUSTER_OPTIONS.speakerMax,
      confirmMinSeconds = DEFAULT_CLUSTER_OPTIONS.confirmMinSeconds,
      confirmMinMargin = DEFAULT_CLUSTER_OPTIONS.confirmMinMargin,
      bus = null,
      onRelabel = null,
    } = options;
    this.assignThreshold = assignThreshold;
    this.newClusterThreshold = newClusterThreshold;
    this.mergeThreshold = mergeThreshold;
    this.speakerMax =
      Number.isFinite(speakerMax) && speakerMax > 0
        ? Math.floor(speakerMax)
        : DEFAULT_CLUSTER_OPTIONS.speakerMax;
    this.confirmMinSeconds = confirmMinSeconds;
    this.confirmMinMargin = confirmMinMargin;
    this.voiceprintMode = options.voiceprint === true;
    this.voiceprints = this.voiceprintMode ? new VoiceprintClusters(options.separation, this.speakerMax) : null;
    this.bus = bus;
    this.onRelabel = onRelabel;

    /** @type {{ id: string, order: number, sum: Float64Array | null, weight: number, centroid: Float32Array | null, durationSec: number, count: number, segmentIds: string[], name?: string, namedByUser: boolean }[]} */
    this.clusters = [];
    this.nextSeq = 1;
    /** @type {Map<string, string>} */
    this.aliasMap = new Map();
    /** @type {Map<string, string>} */
    this.engineMap = new Map();
  }

  /** @param {SpeakerRelabel} relabel */
  emitRelabel(relabel) {
    this.bus?.emit?.("speakerRelabel", relabel);
    this.onRelabel?.(relabel);
  }

  /**
   * Resolve a possibly retired cluster ID to its active target ID.
   * @param {string | null | undefined} id
   * @returns {string | null}
   */
  resolveId(id) {
    if (typeof id !== "string" || !id) return null;
    // The correction dialog uses A..H. Prefer literal ids for older snapshots.
    let current = /^[A-H]$/.test(id) && !this.aliasMap.has(id) && !this.clusters.some(c => c.id === id)
      ? speakerClusterId(id) : id;
    const seen = new Set();
    while (this.aliasMap.has(current) && !seen.has(current)) {
      seen.add(current);
      current = /** @type {string} */ (this.aliasMap.get(current));
    }
    return current;
  }

  getClusterInternal(id) {
    const resolved = this.resolveId(id);
    if (!resolved) return null;
    return this.clusters.find((c) => c.id === resolved) ?? null;
  }

  mergePair(fromCluster, toCluster, reason) {
    if (!fromCluster || !toCluster || fromCluster === toCluster) return null;

    if (fromCluster.sum && toCluster.sum && fromCluster.sum.length === toCluster.sum.length) {
      for (let i = 0; i < toCluster.sum.length; i++) {
        toCluster.sum[i] += fromCluster.sum[i];
      }
      toCluster.weight += fromCluster.weight;
      toCluster.centroid = l2Normalize(toCluster.sum) || toCluster.centroid;
    } else if (!toCluster.sum && fromCluster.sum) {
      toCluster.sum = new Float64Array(fromCluster.sum);
      toCluster.weight = fromCluster.weight;
      toCluster.centroid = fromCluster.centroid ? new Float32Array(fromCluster.centroid) : null;
    }

    toCluster.durationSec += fromCluster.durationSec;
    toCluster.count += fromCluster.count;
    for (const segId of fromCluster.segmentIds) pushUnique(toCluster.segmentIds, segId);

    if (!toCluster.namedByUser && fromCluster.namedByUser && fromCluster.name) {
      toCluster.name = fromCluster.name;
      toCluster.namedByUser = true;
    } else if (!toCluster.name && fromCluster.name) {
      toCluster.name = fromCluster.name;
    }

    this.clusters = this.clusters.filter((c) => c !== fromCluster);
    this.voiceprints?.merge(fromCluster.id, toCluster.id);
    this.aliasMap.set(fromCluster.id, toCluster.id);
    for (const [k, v] of this.aliasMap.entries()) {
      if (v === fromCluster.id) this.aliasMap.set(k, toCluster.id);
    }
    for (const [k, v] of this.engineMap.entries()) {
      if (v === fromCluster.id) this.engineMap.set(k, toCluster.id);
    }

    /** @type {SpeakerRelabel} */
    const relabel = {
      from: fromCluster.id,
      to: toCluster.id,
      segmentIds: [...fromCluster.segmentIds],
      reason,
    };
    this.emitRelabel(relabel);
    return relabel;
  }

  autoMergeAround(cluster) {
    if (this.voiceprintMode) return [];
    /** @type {SpeakerRelabel[]} */
    const relabels = [];
    let current = cluster;
    while (current && current.centroid && this.clusters.length >= 2) {
      let bestOther = null;
      let bestSim = -Infinity;
      for (const other of this.clusters) {
        if (other === current || !other.centroid) continue;
        const sim = cosineSimilarity(current.centroid, other.centroid);
        if (sim > bestSim) {
          bestSim = sim;
          bestOther = other;
        }
      }
      if (!bestOther || bestSim < this.mergeThreshold) break;
      let to;
      if (current.namedByUser !== bestOther.namedByUser) {
        to = current.namedByUser ? current : bestOther;
      } else {
        to = current.order <= bestOther.order ? current : bestOther;
      }
      const from = to === current ? bestOther : current;
      const relabel = this.mergePair(from, to, "merge");
      if (relabel) relabels.push(relabel);
      current = to;
    }
    return relabels;
  }

  /**
   * Observe an engine-provided speaker label (web/cloud diarization path).
   * Returns a channel fallback `{ id: null, confirmed: false, source: "channel" }` if blank.
   * @param {EngineSpeaker | null | undefined} engineSpeaker
   * @param {{ segmentId?: string, durationSec?: number }} [options]
   * @returns {{ speakerRef: SpeakerRef, relabels: SpeakerRelabel[], action: "engine" | "channel" }}
   */
  observeEngineSpeaker(engineSpeaker, { segmentId = "", durationSec = 0 } = {}) {
    const rawLabel = typeof engineSpeaker?.label === "string" ? engineSpeaker.label.trim() : "";
    if (!rawLabel) {
      return { speakerRef: { id: null, confirmed: false, source: "channel" }, relabels: [], action: "channel" };
    }
    const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    const key = `${engineSpeaker?.sessionId ?? ""}:${rawLabel}`;
    let cluster = this.getClusterInternal(this.engineMap.get(key));
    if (!cluster) {
      const order = this.nextSeq++;
      const id = `S${order}`;
      cluster = {
        id,
        order,
        sum: null,
        weight: 0,
        centroid: null,
        durationSec: 0,
        count: 0,
        segmentIds: [],
        namedByUser: false,
      };
      this.clusters.push(cluster);
      this.engineMap.set(key, id);
    }
    cluster.durationSec += dur;
    cluster.count += 1;
    pushUnique(cluster.segmentIds, segmentId);

    const confirmed = Boolean(cluster.namedByUser && cluster.name);
    /** @type {SpeakerRef} */
    const speakerRef = {
      id: cluster.id,
      confirmed,
      ...(confirmed ? { name: cluster.name } : {}),
      source: cluster.namedByUser ? "user" : "engine",
    };
    return { speakerRef, relabels: [], action: "engine" };
  }

  /** Handcrafted fingerprints use their own scale and never populate cosine centroids. */
  assignVoiceprint(embedding, seconds, segmentId) {
    const match = this.voiceprints.observe(embedding, seconds, segmentId, () => {
      const order = this.nextSeq++;
      const id = `S${order}`;
      this.clusters.push({ id, order, centroid: null, sum: null, weight: 0,
        count: 0, durationSec: 0, segmentIds: [], namedByUser: false });
      return id;
    });
    if (!match) {
      return { speakerRef: channelSpeakerRef("system"), relabels: [], action: "unassigned" };
    }
    let target = this.getClusterInternal(match.id);
    /** @type {SpeakerRelabel[]} */
    const relabels = [];
    if (match.rejoins && !target.namedByUser) {
      const prior = this.getClusterInternal(match.rejoins);
      if (prior && !prior.namedByUser && prior.order < target.order) {
        const change = this.mergePair(target, prior, "merge");
        if (change) {
          relabels.push(change);
          target = prior;
        }
      }
    }
    const moved = match.moved;
    if (moved) {
      // The second piece of evidence reassigns only the provisional segment.
      // It does not merge or retire the speaker who preceded it.
      const previous = this.getClusterInternal(moved.id);
      previous.segmentIds = previous.segmentIds.filter(id => id !== moved.segmentId);
      previous.count = Math.max(0, previous.count - 1);
      pushUnique(target.segmentIds, moved.segmentId);
      target.count++;
      target.durationSec += moved.seconds;
    }
    pushUnique(target.segmentIds, segmentId);
    target.count++;
    if (match.confident) target.durationSec += seconds;
    const named = Boolean(match.confident && target.namedByUser && target.name);
    /** @type {SpeakerRef} */
    const speakerRef = {
      id: target.id, confirmed: named || (match.confident && target.durationSec >= this.confirmMinSeconds),
      source: named ? "user" : "embedding", ...(named ? { name: target.name } : {}),
    };
    if (moved?.segmentId) {
      relabels.push({ from: moved.id, to: target.id, segmentIds: [moved.segmentId], reason: "merge", speakerRef });
      this.emitRelabel(relabels[0]);
    }
    const action = match.fresh ? "new" : match.capped ? "capped" : match.confident ? "assign" : "uncertain";
    return { speakerRef, relabels, action };
  }

  /**
   * Assign a speech segment embedding (or fall back to channel / engine speaker).
   * @param {{
   *   embedding?: ArrayLike<number> | null,
   *   voiceSeconds?: number,
   *   segmentId?: string,
   *   durationSec?: number,
   *   channel?: ChannelId,
   *   engineSpeaker?: EngineSpeaker | null,
   * }} [input]
   * @returns {{ speakerRef: SpeakerRef, relabels: SpeakerRelabel[], action: "new" | "assign" | "uncertain" | "capped" | "channel" | "unassigned" | "engine" }}
   */
  assign({ embedding = null, segmentId = "", durationSec = 0, voiceSeconds, channel = "system", engineSpeaker = null } = {}) {
    const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    if (channel === "mic" && !embedding) {
      return { speakerRef: channelSpeakerRef("mic"), relabels: [], action: "channel" };
    }
    if (engineSpeaker && !embedding) {
      return this.observeEngineSpeaker(engineSpeaker, { segmentId, durationSec: dur });
    }
    if (this.voiceprintMode) {
      const seconds = Number.isFinite(voiceSeconds) ? Math.min(dur, voiceSeconds) : dur;
      return this.assignVoiceprint(embedding, seconds, segmentId);
    }
    const vec = l2Normalize(embedding);
    if (!vec) {
      return { speakerRef: channelSpeakerRef(channel), relabels: [], action: "unassigned" };
    }

    const vectorClusters = this.clusters.filter((c) => c.centroid !== null);
    if (vectorClusters.length === 0) {
      const order = this.nextSeq++;
      const id = `S${order}`;
      const w = dur || 1;
      const sum = new Float64Array(vec.length);
      addWeightedVector(sum, vec, w);
      const cluster = {
        id,
        order,
        sum,
        weight: w,
        centroid: vec,
        durationSec: dur,
        count: 1,
        segmentIds: segmentId ? [segmentId] : [],
        namedByUser: false,
      };
      this.clusters.push(cluster);
      const confirmed = dur >= this.confirmMinSeconds;
      return {
        speakerRef: { id, confirmed, source: "embedding", score: 1 },
        relabels: [],
        action: "new",
      };
    }

    let best = null;
    let bestSim = -Infinity;
    for (const c of vectorClusters) {
      const sim = cosineSimilarity(vec, c.centroid);
      if (sim > bestSim) {
        bestSim = sim;
        best = c;
      }
    }

    if (best && bestSim >= this.assignThreshold) {
      const w = dur || 1;
      if (best.sum && best.sum.length === vec.length) {
        addWeightedVector(best.sum, vec, w);
        best.weight += w;
        best.centroid = l2Normalize(best.sum) || best.centroid;
      }
      best.durationSec += dur;
      best.count += 1;
      pushUnique(best.segmentIds, segmentId);

      const relabels = this.autoMergeAround(best);
      const target = this.getClusterInternal(best.id) ?? best;

      let confirmed = false;
      if (target.namedByUser && target.name) {
        confirmed = true;
      } else {
        let secondAfter = -Infinity;
        for (const other of this.clusters) {
          if (other === target || !other.centroid) continue;
          const sim = cosineSimilarity(vec, other.centroid);
          if (sim > secondAfter) secondAfter = sim;
        }
        const margin = secondAfter === -Infinity ? Infinity : bestSim - secondAfter;
        confirmed = target.durationSec >= this.confirmMinSeconds && margin >= this.confirmMinMargin;
      }

      return {
        speakerRef: {
          id: target.id,
          confirmed,
          ...(target.namedByUser && target.name ? { name: target.name } : {}),
          source: target.namedByUser ? "user" : "embedding",
          score: bestSim,
        },
        relabels,
        action: "assign",
      };
    }

    if (bestSim < this.newClusterThreshold) {
      if (vectorClusters.length < this.speakerMax) {
        const order = this.nextSeq++;
        const id = `S${order}`;
        const w = dur || 1;
        const sum = new Float64Array(vec.length);
        addWeightedVector(sum, vec, w);
        const cluster = {
          id,
          order,
          sum,
          weight: w,
          centroid: vec,
          durationSec: dur,
          count: 1,
          segmentIds: segmentId ? [segmentId] : [],
          namedByUser: false,
        };
        this.clusters.push(cluster);
        const margin = 1 - bestSim;
        const confirmed = dur >= this.confirmMinSeconds && margin >= this.confirmMinMargin;
        return {
          speakerRef: { id, confirmed, source: "embedding", score: 1 },
          relabels: [],
          action: "new",
        };
      }
      if (best) pushUnique(best.segmentIds, segmentId);
      return {
        speakerRef: {
          id: best?.id ?? null,
          confirmed: false,
          source: "embedding",
          score: bestSim,
        },
        relabels: [],
        action: "capped",
      };
    }

    if (best) pushUnique(best.segmentIds, segmentId);
    return {
      speakerRef: {
        id: best?.id ?? null,
        confirmed: false,
        source: "embedding",
        score: bestSim,
      },
      relabels: [],
      action: "uncertain",
    };
  }

  /**
   * Explicitly name (or clear the name of) a speaker cluster.
   * User naming immediately satisfies confirmation.
   * @param {string} id
   * @param {string} name
   * @returns {SpeakerRef | null}
   */
  nameSpeaker(id, name) {
    const cluster = this.getClusterInternal(id);
    if (!cluster) return null;
    const clean = typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (clean) {
      cluster.name = clean;
      cluster.namedByUser = true;
    } else {
      delete cluster.name;
      cluster.namedByUser = false;
    }
    return {
      id: cluster.id,
      confirmed: Boolean(cluster.namedByUser && cluster.name),
      ...(cluster.name ? { name: cluster.name } : {}),
      source: cluster.namedByUser ? "user" : "embedding",
    };
  }

  /**
   * Manually merge `fromId` into `toId` and emit a SpeakerRelabel event.
   * @param {string} fromId
   * @param {string} toId
   * @param {"merge" | "offline-recluster" | "user"} [reason]
   * @returns {SpeakerRelabel | null}
   */
  merge(fromId, toId, reason = "user") {
    const fromCluster = this.getClusterInternal(fromId);
    const toCluster = this.getClusterInternal(toId);
    if (!fromCluster || !toCluster || fromCluster === toCluster) return null;
    return this.mergePair(fromCluster, toCluster, reason);
  }

  /**
   * Inspect a cluster's current metadata.
   * @param {string} id
   */
  getCluster(id) {
    const c = this.getClusterInternal(id);
    if (!c) return null;
    return {
      id: c.id,
      order: c.order,
      durationSec: c.durationSec,
      count: c.count,
      segmentIds: [...c.segmentIds],
      ...(c.name ? { name: c.name } : {}),
      namedByUser: c.namedByUser,
      confirmed: Boolean(c.namedByUser && c.name) || c.durationSec >= this.confirmMinSeconds,
    };
  }

  listClusters() {
    return this.clusters.map((c) => ({
      id: c.id,
      order: c.order,
      durationSec: c.durationSec,
      count: c.count,
      segmentIds: [...c.segmentIds],
      ...(c.name ? { name: c.name } : {}),
      namedByUser: c.namedByUser,
    }));
  }

  snapshot() {
    return this.clusters.map((c) => ({
      id: c.id,
      order: c.order,
      centroid: c.centroid ? Array.from(c.centroid) : null,
      ...(this.voiceprints ? { voiceprints: this.voiceprints.snapshot(c.id) } : {}),
      weight: c.weight,
      durationSec: c.durationSec,
      count: c.count,
      segmentIds: [...c.segmentIds],
      ...(c.name ? { name: c.name } : {}),
      namedByUser: c.namedByUser,
    }));
  }

  restore(items = []) {
    this.clusters = [];
    this.aliasMap.clear();
    this.engineMap.clear();
    this.voiceprints?.restore(Array.isArray(items) ? items : []);
    let maxSeq = 0;
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item.id !== "string" || !item.id.trim()) continue;
      const id = item.id.trim();
      const seqMatch = /^S([1-9]\d*)$/.exec(id);
      const seq = seqMatch ? Number(seqMatch[1]) : this.clusters.length + 1;
      if (seq > maxSeq) maxSeq = seq;
      const centroid = this.voiceprintMode ? null : l2Normalize(item.centroid);
      const weight = Number.isFinite(item.weight) && item.weight > 0 ? item.weight : 1;
      const sum = centroid ? Float64Array.from(centroid, (v) => v * weight) : null;
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 80) : undefined;
      this.clusters.push({
        id,
        order: Number.isFinite(item.order) ? item.order : seq,
        sum,
        weight: centroid ? weight : 0,
        centroid,
        durationSec: Number.isFinite(item.durationSec) && item.durationSec >= 0 ? item.durationSec : 0,
        count: Number.isFinite(item.count) && item.count >= 0 ? item.count : 0,
        segmentIds: Array.isArray(item.segmentIds) ? item.segmentIds.filter((s) => typeof s === "string" && s) : [],
        ...(name ? { name } : {}),
        namedByUser: Boolean(item.namedByUser && name),
      });
    }
    // A manually retired voice may still have a live acoustic prototype.
    this.nextSeq = Math.max(maxSeq, this.voiceprints?.labels.size ?? 0) + 1;
  }
}

export function createSpeakerClusterer(options = {}) {
  return new SpeakerClusterer(options);
}
