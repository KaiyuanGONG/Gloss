// Gloss v1.2.0 — pure speech-gate policy state machine (browser + server safe).

import { DEFAULT_GATE_POLICY } from "./defaults.mjs";

/** @typedef {import("./contracts.ts").ChannelId} ChannelId */
/** @typedef {import("./contracts.ts").GateEvent} GateEvent */
/** @typedef {import("./contracts.ts").GatePolicy} GatePolicy */
/** @typedef {import("./contracts.ts").MonoMs} MonoMs */

const DEFAULT_FRAME_MS = 32; // Silero VAD v5 512-sample frame @ 16 kHz
const HARD_MAX_LOOKBACK_MS = 4_000;

/**
 * @typedef {{ at: MonoMs, end: MonoMs, prob: number }} FrameRecord
 * @typedef {{
 *   inSpeech: boolean,
 *   voiceStartAt: MonoMs,
 *   segmentStartAt: MonoMs,
 *   lastVoicedEnd: MonoMs,
 *   lastAt: MonoMs | null,
 *   lastFrameEnd: MonoMs,
 *   lastEndAt: MonoMs,
 *   silenceMs: number,
 *   recentFrames: FrameRecord[],
 * }} ChannelState
 */

/** @returns {ChannelState} */
function makeChannelState() {
  return {
    inSpeech: false,
    voiceStartAt: 0,
    segmentStartAt: 0,
    lastVoicedEnd: 0,
    lastAt: null,
    lastFrameEnd: 0,
    lastEndAt: 0,
    silenceMs: 0,
    recentFrames: [],
  };
}

/**
 * Create a multi-channel Silero/energy speech-gate state machine adhering to `GatePolicy`.
 * @param {Partial<GatePolicy>} [policy]
 */
export function createSpeechGate(policy = DEFAULT_GATE_POLICY) {
  /** @type {Readonly<GatePolicy>} */
  const cfg = Object.freeze({ ...DEFAULT_GATE_POLICY, ...(policy || {}) });
  /** @type {Map<ChannelId, ChannelState>} */
  const channels = new Map();

  /** @param {ChannelId} channel */
  function getState(channel) {
    let st = channels.get(channel);
    if (!st) {
      st = makeChannelState();
      channels.set(channel, st);
    }
    return st;
  }

  /**
   * @param {ChannelState} st
   * @param {MonoMs} endAt
   */
  function endUtterance(st, endAt) {
    st.inSpeech = false;
    st.silenceMs = 0;
    st.recentFrames = [];
    st.lastEndAt = endAt;
  }

  /**
   * @param {ChannelState} st
   * @param {ChannelId} channel
   * @param {MonoMs} fAt
   * @param {MonoMs} fEnd
   * @param {number} fProb
   * @param {GateEvent[]} events
   * @param {boolean} allowHardCut
   */
  function stepFrame(st, channel, fAt, fEnd, fProb, events, allowHardCut) {
    if (!st.inSpeech) {
      if (fProb >= cfg.onProb) {
        const startAt = Math.max(0, st.lastEndAt, fAt - cfg.preRollMs);
        st.inSpeech = true;
        st.voiceStartAt = fAt;
        st.segmentStartAt = startAt;
        st.lastVoicedEnd = fEnd;
        st.silenceMs = 0;
        st.recentFrames = [{ at: fAt, end: fEnd, prob: fProb }];
        events.push({ type: "speech-start", channel, at: startAt, prob: fProb });
      }
      return;
    }

    st.recentFrames.push({ at: fAt, end: fEnd, prob: fProb });
    const lookbackFloor = fEnd - HARD_MAX_LOOKBACK_MS;
    while (st.recentFrames.length > 1 && st.recentFrames[0].end <= lookbackFloor) {
      st.recentFrames.shift();
    }

    if (fProb >= cfg.onProb) {
      st.silenceMs = 0;
      st.lastVoicedEnd = fEnd;
    } else if (fProb < cfg.offProb) {
      st.silenceMs += fEnd - fAt;
    } else if (st.silenceMs === 0) {
      // Hysteresis band [offProb, onProb): stay voiced unless already in a pause.
      st.lastVoicedEnd = fEnd;
    }

    const voicedSpanMs = st.lastVoicedEnd - st.voiceStartAt;
    if (voicedSpanMs >= cfg.softMaxMs && st.silenceMs >= cfg.softPauseMs) {
      const endAt = Math.max(st.segmentStartAt, Math.min(fEnd, st.lastVoicedEnd + cfg.postRollMs));
      events.push({ type: "speech-end", channel, at: endAt, reason: "soft-max" });
      endUtterance(st, endAt);
      return;
    }

    if (st.silenceMs >= cfg.minSilenceMs) {
      const endAt = Math.max(st.segmentStartAt, Math.min(fEnd, st.lastVoicedEnd + cfg.postRollMs));
      events.push({ type: "speech-end", channel, at: endAt, reason: "pause" });
      endUtterance(st, endAt);
      return;
    }

    if (allowHardCut && fEnd - st.voiceStartAt >= cfg.hardMaxMs) {
      const windowStart = Math.max(st.voiceStartAt, fEnd - HARD_MAX_LOOKBACK_MS);
      const candidates = st.recentFrames.filter((frame) => frame.end > windowStart);
      const pool = candidates.length ? candidates : st.recentFrames;
      let best = pool[pool.length - 1];
      for (let i = pool.length - 2; i >= 0; i--) {
        if (pool[i].prob < best.prob) best = pool[i];
      }
      const cutAt = Math.max(st.segmentStartAt, best.end);
      const tail = st.recentFrames.filter((frame) => frame.at >= best.end);
      events.push({ type: "speech-end", channel, at: cutAt, reason: "hard-max" });
      endUtterance(st, cutAt);
      for (const frame of tail) {
        stepFrame(st, channel, frame.at, frame.end, frame.prob, events, false);
      }
    }
  }

  /**
   * Advance the gate by one VAD frame on `channel`.
   * @param {ChannelId} channel
   * @param {MonoMs} at
   * @param {number} prob
   * @param {number} [frameDurationMs]
   * @returns {GateEvent[]}
   */
  function push(channel, at, prob, frameDurationMs) {
    const st = getState(channel);
    const p = Number.isFinite(prob) ? Math.max(0, Math.min(1, prob)) : 0;
    let dur = DEFAULT_FRAME_MS;
    if (Number.isFinite(frameDurationMs) && frameDurationMs > 0) {
      dur = frameDurationMs;
    } else if (st.lastAt !== null && at > st.lastAt && at - st.lastAt <= 250) {
      dur = at - st.lastAt;
    }
    const frameEnd = at + dur;
    st.lastAt = at;
    st.lastFrameEnd = frameEnd;
    /** @type {GateEvent[]} */
    const events = [];
    stepFrame(st, channel, at, frameEnd, p, events, true);
    return events;
  }

  /**
   * Close any active utterance immediately with `reason: "flush"`.
   * @param {MonoMs} [at]
   * @param {ChannelId} [channel]
   * @returns {GateEvent[]}
   */
  function flush(at, channel) {
    /** @type {ChannelId[]} */
    const targets = channel !== undefined ? [channel] : [...channels.keys()];
    /** @type {GateEvent[]} */
    const events = [];
    for (const ch of targets) {
      const st = channels.get(ch);
      if (!st?.inSpeech) continue;
      const flushAt = Number.isFinite(at) ? at : st.lastFrameEnd;
      const rawEnd = st.silenceMs > 0
        ? Math.min(flushAt, st.lastVoicedEnd + cfg.postRollMs)
        : flushAt;
      const endAt = Math.max(st.segmentStartAt, rawEnd);
      events.push({ type: "speech-end", channel: ch, at: endAt, reason: "flush" });
      endUtterance(st, endAt);
    }
    return events;
  }

  /**
   * Reset state for one channel or all channels.
   * @param {ChannelId} [channel]
   */
  function reset(channel) {
    if (channel !== undefined) channels.delete(channel);
    else channels.clear();
  }

  /**
   * Whether `channel` currently has an open speech segment.
   * @param {ChannelId} channel
   * @returns {boolean}
   */
  function isSpeaking(channel) {
    return Boolean(channels.get(channel)?.inSpeech);
  }

  return { policy: cfg, push, flush, reset, isSpeaking };
}
