import { requestMicrophone } from "./mac-audio";
import { createSignalMeter, liveAudioTracks } from "./mac-signal.mjs";
import { inputAudioContext, native } from "./platform";
import { captureComputerAudio, MacAccessError } from "./shared-audio";

export type InputKind = "mic" | "system";
export type InputResult = "idle" | "request" | "listen" | "signal" | "quiet" | "denied" | "missing" | "ended" | "cancelled" | "error";
export type InputReading = { result: InputResult; level: number };

// Independent of meeting capture, transcription and recording. Measure only
// after a click. A request can resolve even after cancellation or navigation.
export function testInput(kind: InputKind, update: (reading: InputReading) => void) {
  let closed = false;
  let audio: AudioContext | undefined;
  let stream: MediaStream | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let timeout: ReturnType<typeof setTimeout>;
  const report = (result: InputResult, level = 0) => update({ result, level });
  function close(result?: InputResult) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    clearInterval(timer);
    if (kind === "system" && !stream) native?.cancelPreviewPick?.();
    stream?.getTracks().forEach(track => track.stop());
    void audio?.close().catch(() => {});
    if (result) report(result);
  }

  async function start() {
    report("request");
    try {
      stream = await (kind === "mic" ? requestMicrophone(() => !closed) : captureComputerAudio());
      if (closed) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      stream.getVideoTracks().forEach(track => track.stop());
      const [track, ...other] = liveAudioTracks(stream);
      other.forEach(t => t.stop());
      if (!track) return close("missing");
      track.addEventListener("ended", () => close("ended"), { once: true });
      // Analyser nodes can run without connecting to speakers. Never loop
      // microphone output back into system audio or create acoustic feedback.
      audio = inputAudioContext();
      const input = audio.createMediaStreamSource(new MediaStream([track]));
      const analyser = audio.createAnalyser();
      input.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const meter = createSignalMeter();
      let hits = 0;
      clearTimeout(timeout);
      timeout = setTimeout(() => close(audio?.state === "running" ? "quiet" : "error"), 10_000);
      await audio.resume();
      if (closed) return;
      report("listen");
      timer = setInterval(() => {
        if (closed) return;
        if (track.readyState !== "live") return close("ended");
        analyser.getFloatTimeDomainData(samples);
        const now = performance.now();
        meter.push(samples, now);
        const { phase, level } = meter.read(now, track.muted);
        // Ignore an isolated click or input transient.
        if (phase === "signal" && ++hits >= 4) return close("signal");
        report("listen", level);
      }, 100);
    } catch (error) {
      if (closed) return;
      if (stream) return close("error");
      const status = await native?.getMediaAccessStatus?.(kind === "mic" ? "microphone" : "screen").catch(() => "unknown");
      if (error instanceof MacAccessError || status === "denied" || status === "restricted")
        return close("denied");
      if (kind === "system") return close("cancelled");
      close(error instanceof DOMException && error.name === "NotFoundError" ? "missing" : "error");
    }
  }
  timeout = setTimeout(() => close("cancelled"), 90_000);
  void start();
  return close;
}
