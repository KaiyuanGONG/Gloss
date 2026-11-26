import { AudioSegmenter } from "./audio-segmenter.mjs";

/** `overlap`: seconds at the start of a segment that repeat the previous one's end. */
export type SegmentInfo = { overlap: number };

export async function captureAudio(
  stream: MediaStream,
  onChunk: (wav: ArrayBuffer, info: SegmentInfo) => void,
) {
  const context = new AudioContext({ sampleRate: 16000 });
  try {
    await context.audioWorklet.addModule("/pcm-worklet.js");
    await context.resume();
    const source = context.createMediaStreamSource(
      new MediaStream(stream.getAudioTracks()),
    );
    const worklet = new AudioWorkletNode(context, "pcm-capture");
    const silent = context.createGain();
    silent.gain.value = 0;
    const segmenter = new AudioSegmenter(context.sampleRate, onChunk);
    source.connect(worklet);
    worklet.connect(silent);
    silent.connect(context.destination);
    let stopped = false,
      closed = false;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(closeTimer);
      segmenter.flush();
      worklet.disconnect();
      silent.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void context.close();
    };
    worklet.port.onmessage = (event) => {
      if (closed) return;
      if (event.data === "flushed") finish();
      else segmenter.push(event.data as Float32Array);
    };
    return () => {
      if (stopped) return;
      stopped = true;
      source.disconnect();
      worklet.port.postMessage("flush");
      closeTimer = setTimeout(finish, 150);
    };
  } catch (error) {
    stream.getTracks().forEach((t) => t.stop());
    await context.close();
    throw error;
  }
}

export function audioBase64(wav: ArrayBuffer) {
  const bytes = new Uint8Array(wav);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
