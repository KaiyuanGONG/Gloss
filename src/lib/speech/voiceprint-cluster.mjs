// The handcrafted MFCC features have different units, and pitch can be
// missing. Use the same scaled distance and two-observation rule as v1.
import { MeetingSpeakers, SEGMENT_SEPARATION } from "../meeting-speakers.mjs";
import { voiceDistance } from "../voiceprint.mjs";

export class VoiceprintClusters {
  constructor(separation, max) {
    const threshold = Object.hasOwn(SEGMENT_SEPARATION, separation)
      ? SEGMENT_SEPARATION[separation] : SEGMENT_SEPARATION.normal;
    this.maxPeople = max;
    this.tracker = new MeetingSpeakers({ threshold, max });
    // Keep acoustic centres separate from the public speaker IDs. After a
    // manual merge either sound still maps to the user's chosen speaker.
    this.labels = new Map();
    this.enrolling = new Map();
    this.previous = undefined;
    this.pending = null;
  }

  merge(from, to) {
    this.enrolling.clear();
    for (const [letter, id] of this.labels) {
      if (id === from) this.labels.set(letter, to);
    }
    this.pending = null;
    this.tracker.pending = null;
    this.syncLimit();
  }

  syncLimit() {
    // A hand merge frees a place for a different person. Retain the old
    // acoustic prototypes without counting both against the user's cap.
    const retired = this.labels.size - new Set(this.labels.values()).size;
    this.tracker.max = Math.min(8, this.maxPeople + retired);
  }

  snapshot(id) {
    return this.tracker.snapshot().filter(s => this.labels.get(s.id) === id);
  }

  restore(items) {
    this.pending = null;
    this.enrolling.clear();
    this.previous = undefined;
    this.labels.clear();
    this.tracker = new MeetingSpeakers({ threshold: this.tracker.threshold, max: this.maxPeople });
    for (const item of items) {
      if (!item || typeof item.id !== "string" || !item.id.trim() || !Array.isArray(item.voiceprints)) continue;
      for (const profile of item.voiceprints) {
        if (!profile || !/^[A-H]$/.test(profile.id) || this.labels.has(profile.id)) continue;
        this.tracker.restore([profile]);
        if (this.tracker.speakers.some(s => s.id === profile.id)) this.labels.set(profile.id, item.id.trim());
      }
    }
    this.syncLimit();
  }

  // Two unusual turns can form a tentative centre just outside an existing
  // voice. Only reconsider during enrolment, after two more independent
  // updates point back inside the same established voice's distance bound.
  // Restored and hand-merged profiles do not start a new enrolment.
  convergence(letter, id) {
    const state = this.enrolling.get(id);
    if (!state) return;
    const { speakers, threshold } = this.tracker;
    const current = speakers.find(s => s.id === letter);
    if (!current || current.count === state.count) return;
    state.count = current.count;
    if (current.count > 5) { this.enrolling.delete(id); return; }
    if (current.count < 3) return;
    const others = speakers.filter(s => this.labels.get(s.id) !== id)
      .map(s => ({ s, distance: voiceDistance(s.centroid, current.centroid) }))
      .sort((a, b) => a.distance - b.distance);
    const nearest = others[0];
    if (!nearest || nearest.s.count < 4 || nearest.distance >= threshold ||
        (others[1] && others[1].distance - nearest.distance <= 0.2 * threshold)) {
      state.candidate = undefined;
      return;
    }
    const prior = this.labels.get(nearest.s.id);
    if (prior && state.candidate === prior) return prior;
    state.candidate = prior;
  }

  observe(embedding, seconds, segmentId, allocate) {
    if (embedding?.length !== 25 || !(seconds > 0)) return null;
    const vector = Array.from(embedding);
    if (!vector.slice(0, 24).every(Number.isFinite)) return null;
    const tracker = this.tracker;
    // Use the same one second of useful voice required to train an
    // existing centre before anchoring the entire meeting to its first one.
    if (!tracker.speakers.length && seconds < 1) return null;
    let training = vector;
    // Two dissimilar turns on the edge of a known voice are not strong
    // evidence of another person. Require the same margin used to confirm
    // identities below before promoting the pending observation.
    if (tracker.pending?.vector && seconds >= 0.65) {
      const gap = voiceDistance(tracker.pending.vector, vector);
      const nearest = tracker.speakers.map(s => ({ s, distance: voiceDistance(s.centroid, vector) }))
        .sort((a, b) => a.distance - b.distance)[0];
      if (nearest.distance - gap <= 0.2 * tracker.threshold) {
        tracker.pending = null;
        this.pending = null;
      } else if (nearest.distance >= tracker.threshold && gap < tracker.threshold &&
          tracker.pending.seconds >= 1 && seconds >= 1 && this.labels.get(nearest.s.id) === this.pending?.id) {
        // Check the actual proposed centre. Pitch can move either side of
        // the original voice, leaving both samples outside the radius even
        // though their mean matches. Only pool observations of the same
        // tentative owner. Confidence below still uses the unpooled signal.
        const prior = tracker.pending.vector;
        const proposed = vector.map((v, i) => !Number.isFinite(v) ? prior[i] :
          !Number.isFinite(prior[i]) ? v : (v + prior[i]) / 2);
        const distance = voiceDistance(proposed, nearest.s.centroid);
        if (distance < tracker.threshold &&
            tracker.speakers.every(s => s === nearest.s || voiceDistance(proposed, s.centroid) > distance)) {
          training = proposed;
          tracker.pending = null;
          this.pending = null;
        }
      }
    }
    const before = tracker.pending;
    const ticket = tracker.observe({ vector: training, seconds }, this.previous);
    // V2 relabels a pending segment immediately. It needs no history of
    // prior feature vectors for the v1 end-of-meeting refinement pass.
    tracker.turns.length = 0;
    if (!ticket.id) return null;
    this.previous = ticket.id;
    const fresh = !this.labels.has(ticket.id);
    if (fresh) this.labels.set(ticket.id, allocate());
    const id = this.labels.get(ticket.id);
    if (fresh && before) this.enrolling.set(id, { count: 2 });
    const rejoins = this.convergence(ticket.id, id);
    const moved = fresh && before?.id === ticket.id ? this.pending : null;
    if (tracker.pending === ticket) this.pending = { id, seconds, segmentId };
    else if (!tracker.pending) this.pending = null;

    // Require separation from competing people, not from other exemplars
    // the user has merged into this same person.
    let best = Infinity, other = Infinity;
    for (const centre of tracker.speakers) {
      const d = voiceDistance(vector, centre.centroid);
      if (this.labels.get(centre.id) === id) best = Math.min(best, d);
      else other = Math.min(other, d);
    }
    const capped = best >= tracker.threshold && tracker.speakers.length >= tracker.max;
    const confident = !ticket.uncertain && tracker.pending !== ticket &&
      best < tracker.threshold && other - best > 0.2 * tracker.threshold;
    return { id, moved, confident, fresh, capped, rejoins };
  }
}
