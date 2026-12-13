// A live socket cannot undo an append. Bound each *shared* PCM window before
// either engine sees it, even when a delayed VAD cut is behind the live cursor.
// Keep headroom under the invitation gateway's 22-second WAV limit.
const WINDOW_MS = 21_000;

/**
 * @typedef {import("./contracts.ts").GateEvent} GateEvent
 * @typedef {import("./contracts.ts").PcmFrame} PcmFrame
 *
 * @param {(event: GateEvent, detectedAt?: number) => void} gate
 * @param {(frame: PcmFrame) => void} send
 */
export function pairedFrames(gate, send) {
  let start = null;
  let openAt = null;
  let firstSlice = true;
  let through = -Infinity;
  let backlog = [];

  function close(reason, detectedAt = through) {
    if (openAt === null) return;
    openAt = null;
    // Both recognizers keep the bytes already on the wire. The local
    // fingerprint can still stop at the actual speech boundary.
    gate({ type: "speech-end", channel: start.channel, at: through, reason }, Math.min(through, detectedAt));
  }

  function forward(frame, until) {
    const { channel, samples, sampleRate, at } = frame;
    const index = time => Math.round((time - at) * sampleRate / 1000);
    let offset = Math.max(0, index(Math.max(start.at, through)));
    const limit = Math.min(samples.length, index(until));
    while (offset < limit) {
      const first = at + offset * 1000 / sampleRate;
      if (openAt !== null && index(openAt + WINDOW_MS) <= offset) close("hard-max");
      if (openAt === null) {
        openAt = first;
        gate({ ...start, at: first }, firstSlice ? start.at : first);
        firstSlice = false;
      }
      const end = Math.min(limit, index(openAt + WINDOW_MS));
      through = at + end * 1000 / sampleRate;
      send({ channel, at: first, sampleRate, samples: samples.subarray(offset, end) });
      offset = end;
    }
  }

  function drain(until) {
    const buffered = backlog;
    backlog = [];
    for (const frame of buffered) forward(frame, until);
  }

  function end(at, reason) {
    if (!start) return;
    drain(at);
    close(reason, at);
    start = null;
  }

  return {
    /** @param {GateEvent} event @param {PcmFrame[]} lead */
    gate(event, lead) {
      if (event.type === "speech-start") {
        if (start) end(event.at, "pause");
        start = event;
        firstSlice = true;
        // A worker can post several historical gate pairs in one callback.
        // Wait at most one capture frame to see if the end is already known.
        backlog = lead;
      } else if (event.type === "speech-end") {
        end(event.at, event.reason);
      } else {
        gate(event);
      }
    },
    /** @param {PcmFrame} frame */
    push(frame) {
      if (!start) return;
      if (backlog.length) drain(Infinity);
      forward(frame, Infinity);
    },
    stop(flush) {
      if (flush) end(Infinity, "flush");
      start = null;
      backlog = [];
    },
  };
}
