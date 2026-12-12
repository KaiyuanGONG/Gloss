/** A muted track can still deliver buffers filled with zeros. A suspended
 * context, on the other hand, can stop delivering buffers altogether. Never
 * infer either failure from the volume of a quiet room. */
export function monitorCapture(
  context: AudioContext,
  stream: MediaStream,
  onLost?: () => void,
  now: () => number = () => performance.now(),
  onRestored?: () => void,
  onLag?: (cause: "stalled" | "slow" | null) => void,
) {
  const tracks = stream.getAudioTracks();
  const page = globalThis.document;
  const host = globalThis.window;
  let lastFrame = now();
  let windowStart = lastFrame;
  let receivedMs = 0;
  let hasClock = false;
  let lag: "stalled" | "slow" | null = null;
  function setLag(value: typeof lag) {
    if (lag !== value) {
      lag = value;
      onLag?.(value);
    }
  }
  function resetWindow(at: number) {
    windowStart = at;
    receivedMs = 0;
    hasClock = false;
  }
  let stopped = false;
  let hidden = Boolean(page?.hidden);
  let notified = false;
  let resuming = false;
  const muted = new Set(tracks.filter(track => track.muted));

  function resume() {
    if (stopped || page?.hidden || resuming ||
        (context.state !== "suspended" && String(context.state) !== "interrupted")) return;
    resuming = true;
    void context.resume().catch(() => {
      // Some mobile browsers require the next user gesture to resume audio.
    }).finally(() => { resuming = false; });
  }
  function visibility() {
    if (page?.hidden) {
      hidden = true;
      setLag(null);
      return;
    }
    // Time spent with a frozen page is not evidence that the mic failed.
    if (hidden) {
      lastFrame = now();
      resetWindow(lastFrame);
    }
    hidden = false;
    resume();
  }
  function mute(event: Event) {
    muted.add(event.currentTarget as MediaStreamTrack);
  }
  function unmute(event: Event) {
    muted.delete(event.currentTarget as MediaStreamTrack);
    resume();
  }
  function frame(samples?: number, sampleRate?: number) {
    if (!stopped && muted.size < tracks.length && (!context.state || context.state === "running")
        && tracks.some(track => track.readyState !== "ended" && !muted.has(track))) {
      lastFrame = now();
      if (lag === "stalled" || notified) {
        setLag(null);
        resetWindow(lastFrame);
      }
      if (!hidden && samples && sampleRate && samples > 0 && sampleRate > 0) {
        receivedMs += samples * 1000 / sampleRate;
        hasClock = true;
      }
      if (notified) onRestored?.();
      notified = false;
    }
  }
  const timer = setInterval(() => {
    if (stopped || page?.hidden) return;
    visibility();
    const at = now();
    const gap = at - lastFrame;
    if (!notified && gap >= 6000) {
      setLag(null);
      notified = true;
      onLost?.();
    } else if (!notified && gap >= 2000) {
      setLag("stalled");
    } else if (!notified && at - windowStart >= 5000) {
      // Silence still delivers samples. An underfilled interval can also
      // mean delayed delivery, so it never forces a stop or invents a gap.
      const span = at - windowStart;
      setLag(hasClock && receivedMs < span * 0.85 && span - receivedMs >= 1000 ? "slow" : null);
      resetWindow(at);
    }
  }, 1000);
  context.addEventListener?.("statechange", resume);
  page?.addEventListener?.("visibilitychange", visibility);
  host?.addEventListener?.("pageshow", visibility);
  host?.addEventListener?.("focus", visibility);
  host?.addEventListener?.("pointerdown", resume, true);
  for (const track of tracks) {
    track.addEventListener?.("mute", mute);
    track.addEventListener?.("unmute", unmute);
  }
  function dispose() {
    stopped = true;
    setLag(null);
    clearInterval(timer);
    context.removeEventListener?.("statechange", resume);
    page?.removeEventListener?.("visibilitychange", visibility);
    host?.removeEventListener?.("pageshow", visibility);
    host?.removeEventListener?.("focus", visibility);
    host?.removeEventListener?.("pointerdown", resume, true);
    for (const track of tracks) {
      track.removeEventListener?.("mute", mute);
      track.removeEventListener?.("unmute", unmute);
    }
  }
  return { frame, dispose };
}
