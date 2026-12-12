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
    this.previous = undefined;
    this.pending = null;
  }

  merge(from, to) {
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

  observe(embedding, seconds, segmentId, allocate) {
    if (embedding?.length !== 25 || !(seconds > 0)) return null;
    const vector = Array.from(embedding);
    if (!vector.slice(0, 24).every(Number.isFinite)) return null;
    const tracker = this.tracker;
    const before = tracker.pending;
    const ticket = tracker.observe({ vector, seconds }, this.previous);
    // V2 relabels a pending segment immediately. It needs no history of
    // prior feature vectors for the v1 end-of-meeting refinement pass.
    tracker.turns.length = 0;
    if (!ticket.id) return null;
    this.previous = ticket.id;
    const fresh = !this.labels.has(ticket.id);
    if (fresh) this.labels.set(ticket.id, allocate());
    const id = this.labels.get(ticket.id);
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
    return { id, moved, confident, fresh, capped };
  }
}
