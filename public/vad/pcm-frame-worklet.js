// Gloss v1.2.0 — AudioWorklet transporting 16 kHz mono 20 ms (320-sample) Int16 PcmFrames.
const TARGET_RATE = 16000;
const FRAME_SAMPLES = 320;

function floatToInt16(sample) {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

class PcmFrameWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(FRAME_SAMPLES);
    this.offset = 0;
    this.packetAudioTime = 0;
    this.stopped = false;
    this.phase = 0;
    this.prevSample = 0;
    this.hasPrev = false;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (msg !== "flush" && msg?.type !== "flush") return;
      this.stopped = true;
      if (this.offset > 0) {
        const tail = this.buffer.slice(0, this.offset);
        this.port.postMessage(
          { type: "frame", samples: tail, audioTimeSec: this.packetAudioTime, sampleCount: tail.length },
          [tail.buffer],
        );
        this.offset = 0;
      }
      this.port.postMessage({ type: "flushed" });
    };
  }

  pushSample(sample, audioTimeSec) {
    if (this.offset === 0) this.packetAudioTime = audioTimeSec;
    this.buffer[this.offset++] = floatToInt16(sample);
    if (this.offset === FRAME_SAMPLES) {
      const out = this.buffer;
      this.buffer = new Int16Array(FRAME_SAMPLES);
      this.offset = 0;
      this.port.postMessage(
        { type: "frame", samples: out, audioTimeSec: this.packetAudioTime, sampleCount: FRAME_SAMPLES },
        [out.buffer],
      );
    }
  }

  process(inputs) {
    if (this.stopped) return false;
    const channels = inputs[0];
    if (!channels?.length || !channels[0]?.length) return true;
    const len = channels[0].length;
    const channelCount = channels.length;
    const baseTime = currentTime;

    if (sampleRate === TARGET_RATE) {
      for (let i = 0; i < len; i++) {
        let sum = 0;
        for (let c = 0; c < channelCount; c++) sum += channels[c][i] || 0;
        this.pushSample(sum / channelCount, baseTime + i / TARGET_RATE);
      }
      return true;
    }

    const ratio = sampleRate / TARGET_RATE;
    for (let i = 0; i < len; i++) {
      let sum = 0;
      for (let c = 0; c < channelCount; c++) sum += channels[c][i] || 0;
      const sample = sum / channelCount;
      if (!this.hasPrev) {
        this.prevSample = sample;
        this.hasPrev = true;
        this.pushSample(sample, baseTime + i / sampleRate);
        this.phase = ratio;
        continue;
      }
      this.phase -= 1;
      while (this.phase <= 0) {
        const t = 1 + this.phase;
        const interpolated = this.prevSample + (sample - this.prevSample) * t;
        this.pushSample(interpolated, baseTime + (i + this.phase) / sampleRate);
        this.phase += ratio;
      }
      this.prevSample = sample;
    }
    return true;
  }
}

registerProcessor("gloss-pcm-frame-v2", PcmFrameWorklet);
