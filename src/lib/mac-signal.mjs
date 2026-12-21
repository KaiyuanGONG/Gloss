/**
 * A track can be returned already ended when system audio access is denied.
 * @param {MediaStream} stream
 */
export function liveAudioTracks(stream) {
  return stream.getAudioTracks().filter(track => track.readyState === "live");
}

/**
 * A track ending and a meeting pause may both flush the same worklet. Share
 * the pending flush, but allow a later retry of an untranscribed tail.
 * @param {() => Promise<boolean>} drain
 */
export function sharePendingDrain(drain) {
  /** @type {Promise<boolean> | undefined} */
  let pending;
  return () => (pending ??= drain().finally(() => { pending = undefined; }));
}

/** Reduce the existing PCM stream to a peak for one UI interval. Never keep samples. */
export function createSignalMeter() {
  let peak = 0;
  let lastFrame, started;
  return {
    /** @param {Int16Array | Float32Array} samples @param {number} now */
    push(samples, now) {
      if (!samples.length) return;
      lastFrame = now;
      const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
      for (let i = 0; i < samples.length; i++) {
        const amplitude = Math.abs(samples[i]) * scale;
        if (amplitude > peak) peak = amplitude;
      }
    },
    /** @param {number} now */
    read(now, muted = false) {
      started ??= now;
      const level = Math.min(1, peak);
      peak = 0;
      if (muted) return { phase: "muted", level: 0 };
      if (now - (lastFrame ?? started) >= 3000) return { phase: "stalled", level: 0 };
      if (lastFrame === undefined) return { phase: "waiting", level: 0 };
      // -54 dBFS is only a display threshold. Silence never implies missing consent.
      if (level < 0.002) return { phase: "quiet", level: 0 };
      return { phase: "signal", level: Math.round(Math.sqrt(level) * 100) };
    },
  };
}
