// Speaker clustering for complete ASR segments. Frame-level features are local to
// this meeting and are released with the tracker. They are never sent to STT.
import { voiceDistance } from "./voiceprint.mjs";

export const SPEAKER_FEATURE_VERSION = "mfcc25-v1";
// Calibrated on the development recordings in docs/P4评测.md. These distances
// apply to the handcrafted features only, never to neural embeddings.
export const SEGMENT_SEPARATION = { fewer: 1.10, normal: 0.95, more: 0.85 };
const LETTERS = "ABCDEFGH";
const MIN_ANALYSIS_SECONDS = 0.65;
const MIN_NEW_SECONDS = 2;

function nearest(centres, vector) {
  let index = 0, distance = Infinity;
  for (let i = 0; i < centres.length; i++) {
    const next = voiceDistance(vector, centres[i].centroid);
    if (next < distance) { distance = next; index = i; }
  }
  return { index, distance };
}

function accumulator(id, dims) {
  return { id, count: 0, sums: Array(dims).fill(0), weights: Array(dims).fill(0), centroid: Array(dims).fill(NaN) };
}

function add(speaker, vector, weight = 1) {
  speaker.count++;
  for (let i = 0; i < vector.length; i++) {
    const value = vector[i];
    if (!Number.isFinite(value)) continue;
    speaker.sums[i] += value * weight;
    speaker.weights[i] += weight;
    speaker.centroid[i] = speaker.sums[i] / speaker.weights[i];
  }
}

function validVector(v) {
  return Array.isArray(v) && v.length === 25 && v.slice(0, 24).every(Number.isFinite);
}

/**
 * A ticket follows an ASR segment through transcription. It can own multiple
 * transcript rows or none. Pending tickets are mutable so a late ASR result
 * sees the corrected speaker even if the second piece of evidence arrived first.
 * @typedef {{id?: string, vector: number[] | null, seconds: number, rows: string[], fixed?: boolean, shortMatch?: boolean, uncertain?: boolean}} SpeakerTicket
 */
export class MeetingSpeakers {
  constructor({ threshold = SEGMENT_SEPARATION.normal, max = 8 } = {}) {
    this.threshold = threshold;
    this.max = max;
    /** @type {ReturnType<typeof accumulator>[]} */
    this.speakers = [];
    /** @type {SpeakerTicket[]} */
    this.turns = [];
    /** @type {SpeakerTicket | null} */
    this.pending = null;
    this.fixedRows = new Set();
    this.changedRows = new Map();
    this.reserved = new Set();
  }

  restore(list) {
    for (const { id, centroid, count = 1, featureVersion } of list) {
      if (!/^[A-H]$/.test(id)) continue;
      this.reserved.add(id);
      // Old meetings didn't record a feature version. Their 25-value vectors
      // use the same representation. Reserve incompatible labels for history.
      if ((featureVersion && featureVersion !== SPEAKER_FEATURE_VERSION) || !validVector(centroid)) continue;
      const centre = accumulator(id, 25);
      const n = Math.min(5, Math.max(1, Number.isFinite(count) ? count : 1));
      add(centre, centroid, n);
      centre.count = n;
      this.speakers.push(centre);
    }
  }

  newCentre() {
    const id = [...LETTERS].find(k => !this.reserved.has(k));
    if (!id || this.speakers.length >= this.max) return null;
    this.reserved.add(id);
    const centre = accumulator(id, 25);
    this.speakers.push(centre);
    return centre;
  }

  /** @param {{vector: number[], seconds: number} | null} print @param {string} [previous] @returns {SpeakerTicket} */
  observe(print, previous) {
    const prior = this.speakers.some(s => s.id === previous) ? previous : undefined;
    /** @type {SpeakerTicket} */
    const ticket = { id: prior, vector: null, seconds: print?.seconds ?? 0, rows: [] };
    this.turns.push(ticket);
    if (!print || !validVector(print.vector)) {
      ticket.uncertain = true;
      return ticket;
    }
    if (print.seconds < MIN_ANALYSIS_SECONDS) {
      // Short interjections cannot create or update an identity. A strong match
      // to an established voice can still identify a returning speaker.
      if (print.seconds >= 0.40 && this.speakers.length >= 2) {
        const ordered = this.speakers.map(speaker => ({ speaker, d: voiceDistance(speaker.centroid, print.vector) }))
          .sort((a, b) => a.d - b.d);
        const [first, second] = ordered;
        if (first.speaker.count >= 2 && first.d < 0.82 * this.threshold && second.d - first.d > 0.2 * this.threshold) {
          ticket.id = first.speaker.id;
          ticket.shortMatch = true;
        }
      }
      if (!ticket.shortMatch) ticket.uncertain = true;
      return ticket;
    }
    ticket.vector = print.vector;
    if (!this.speakers.length) {
      const first = this.newCentre();
      if (first) { add(first, print.vector); ticket.id = first.id; }
      return ticket;
    }

    const { index, distance } = nearest(this.speakers, print.vector);
    const best = this.speakers[index];
    ticket.id = best.id;
    if (distance < this.threshold || this.speakers.length >= this.max) {
      if (distance < this.threshold && print.seconds >= 1) add(best, print.vector);
      this.pending = null;
      return ticket;
    }
    const p = this.pending;
    if (p?.vector && Math.max(print.seconds, p.seconds) >= MIN_NEW_SECONDS &&
        voiceDistance(p.vector, print.vector) < this.threshold) {
      const centre = this.newCentre();
      if (centre) {
        add(centre, p.vector);
        add(centre, print.vector);
        this.setLabel(p, centre.id);
        ticket.id = centre.id;
      }
      this.pending = null;
    } else {
      if (print.seconds < 1.2 && prior) ticket.id = prior;
      this.pending = ticket;
    }
    return ticket;
  }

  /** Transcript IDs arrive after the recognizer finishes. */
  attach(ticket, rowId) {
    if (ticket && rowId) ticket.rows.push(rowId);
  }

  setLabel(ticket, id) {
    if (ticket.fixed || ticket.id === id) return;
    ticket.id = id;
    for (const row of ticket.rows) if (!this.fixedRows.has(row)) this.changedRows.set(row, id);
  }

  lockRow(rowId) {
    this.fixedRows.add(rowId);
    this.changedRows.delete(rowId);
  }

  drainChanges() {
    const changed = this.changedRows;
    this.changedRows = new Map();
    return changed;
  }

  /** Reassign the meeting's turns to its confirmed voices before writing minutes.
   * Each refinement pass uses duration-weighted centroids. Names and manual
   * edits anchor earlier labels. Current audio is not required for this pass.
   */
  refine(named = []) {
    if (this.speakers.length < 2) return;
    const anchored = new Set(named);
    let centres = this.speakers.map(({ id, centroid }) => ({ id, centroid }));
    for (let pass = 0; pass < 2; pass++) {
      const next = centres.map(c => accumulator(c.id, 25));
      let previous;
      for (const ticket of this.turns) {
        if (ticket.fixed || anchored.has(ticket.id) || ticket.rows.some(id => this.fixedRows.has(id))) {
          previous = ticket.id;
          continue;
        }
        let id = ticket.shortMatch ? ticket.id : previous;
        if (ticket.vector) {
          const index = nearest(centres, ticket.vector).index;
          id = centres[index].id;
          add(next[index], ticket.vector, ticket.seconds);
        }
        if (pass === 1 && id) this.setLabel(ticket, id);
        previous = id;
      }
      centres = centres.map((c, i) => next[i].count && !anchored.has(c.id) ? next[i] : c);
    }
  }

  /** A hand merge remains authoritative through subsequent refinement. */
  merge(from, into) {
    if (from === into) return;
    const a = this.speakers.find(s => s.id === from), b = this.speakers.find(s => s.id === into);
    if (!a || !b) return;
    for (let i = 0; i < b.sums.length; i++) {
      b.sums[i] += a.sums[i];
      b.weights[i] += a.weights[i];
      b.centroid[i] = b.weights[i] ? b.sums[i] / b.weights[i] : NaN;
    }
    b.count += a.count;
    for (const turn of this.turns) {
      if (turn.id === from || turn.id === into) { turn.id = into; turn.fixed = true; }
    }
    this.speakers = this.speakers.filter(s => s !== a);
    // Keep retired IDs reserved so they cannot refer to a second identity.
    this.pending = null;
    this.changedRows.clear();
  }

  snapshot() {
    return this.speakers.map(({ id, centroid, count }) => ({ id, centroid, count, featureVersion: SPEAKER_FEATURE_VERSION }));
  }
}
