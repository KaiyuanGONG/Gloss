// A trial only needs to spend its speech allowance once for a matching
// realtime and refinement window. Both upstream services still cost money.
// The caller supplies the authorized invite ID and the successful lease meter,
// never a client-provided timestamp, recording ID, duration or fingerprint.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { endianness } from "node:os";
import { upsample16kTo24k } from "../src/lib/speech/engines/openai-live.mjs";

const MAX_SAMPLES = 22 * 16_000;
const MIN_SAMPLES = 3200;
const MAX_FRAMES = 1536;
const MAX_RECEIPTS = 256;
const MAX_PER_INVITE = 8;
const TTL_MS = 15_000;

// Hash each frame before updating the rolling digest. No raw audio, even the
// last incomplete hash block, needs to be held between WebSocket messages.
const addFrame = (mac, bytes) => mac.update(createHash("sha256").update(bytes).digest());

function eligibleWav(wav) {
  // Standard mono PCM16LE only. Other sample formats keep the normal charge.
  if (!Buffer.isBuffer(wav) || endianness() !== "LE" || wav.byteOffset % 2 ||
      wav.length < 44 + 2 * MIN_SAMPLES || wav.length > 44 + 2 * MAX_SAMPLES || wav.length % 2 ||
      wav.toString("latin1", 0, 4) !== "RIFF" || wav.readUInt32LE(4) !== wav.length - 8 ||
      wav.toString("latin1", 8, 16) !== "WAVEfmt " || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16_000 ||
      wav.readUInt32LE(28) !== 32_000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 ||
      wav.toString("latin1", 36, 40) !== "data" || wav.readUInt32LE(40) !== wav.length - 44) return false;

  // Reject digital silence, constant offsets, very quiet dither and isolated
  // clicks. This is intentionally a conservative exclusion, not a speech VAD.
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
  let varied = 0;
  for (let i = 0; i + 320 <= pcm.length; i += 320) {
    let low = 32767, high = -32768, changes = 0;
    for (let j = i; j < i + 320; j++) {
      low = Math.min(low, pcm[j]);
      high = Math.max(high, pcm[j]);
      if (j > i && pcm[j] !== pcm[j - 1]) changes++;
    }
    if (high - low >= 64 && changes >= 16) varied++;
  }
  return varied >= Math.max(4, Math.ceil(pcm.length / 3200)) ? pcm : false;
}

export function createInviteSpeechCredit({ now = Date.now } = {}) {
  const key = randomBytes(32);
  const receipts = new Set();

  function remove(receipt) {
    clearTimeout(receipt.timer);
    receipts.delete(receipt);
  }

  function recent(id) {
    const current = [];
    const at = now();
    for (const receipt of receipts) {
      if (at >= receipt.expires) remove(receipt);
      else if (receipt.id === id) current.push(receipt);
    }
    return current;
  }

  function save(receipt) {
    const existing = recent(receipt.id);
    if (existing.length >= MAX_PER_INVITE) remove(existing[0]);
    if (receipts.size >= MAX_RECEIPTS) remove(receipts.values().next().value);
    receipt.timer = setTimeout(() => receipts.delete(receipt), TTL_MS);
    receipt.timer.unref?.();
    receipts.add(receipt);
  }

  function stream(id) {
    // All state is scoped to one live proxy. A reconnect cannot splice the
    // old uncommitted window into a new one.
    let enabled = false, window = null, issued = 0;
    return function forwarded(packet, meteredMs) {
      if (packet?.type === "session.update") {
        const input = packet.session?.audio?.input;
        enabled = packet.session?.type === "transcription" && input?.format?.type === "audio/pcm" &&
          input.format.rate === 24_000 && input.turn_detection === null;
        if (window !== null) window = false;
        return;
      }
      if (packet?.type === "input_audio_buffer.clear") {
        window = null;
        return;
      }
      if (packet?.type === "input_audio_buffer.commit") {
        const completed = window;
        window = null;
        if (!enabled || !completed || completed.samples < MIN_SAMPLES || !Number.isSafeInteger(meteredMs)) return;
        // The live clock rounds cumulative milliseconds. Never credit more
        // than was actually debited, including at a fractional frame edge.
        const ms = Math.min(Math.ceil(completed.samples / 16), meteredMs - issued);
        if (ms < Math.floor(completed.samples / 16)) return;
        issued += ms;
        save({ id, ms, samples: completed.samples, frames: Uint16Array.from(completed.frames),
          digest: completed.mac.digest("hex"), expires: now() + TTL_MS });
        return;
      }
      if (window === false) return;
      const encoded = packet?.audio;
      if (!enabled || packet?.type !== "input_audio_buffer.append" ||
          typeof encoded !== "string" || !encoded.length || encoded.length > 65_536) {
        window = false;
        return;
      }
      const bytes = Buffer.from(encoded, "base64");
      const samples24 = bytes.length / 2;
      if (bytes.length % 2 || samples24 % 3 === 1 || bytes.toString("base64") !== encoded) {
        window = false;
        return;
      }
      // The causal 2:3 resampler emits two samples for a single odd tail.
      const count = Math.floor(samples24 * 2 / 3);
      window ??= { frames: [], samples: 0, mac: createHmac("sha256", key) };
      if (window.frames.length >= MAX_FRAMES || window.samples + count > MAX_SAMPLES) {
        window = false;
        return;
      }
      window.frames.push(count);
      window.samples += count;
      addFrame(window.mac, bytes);
    };
  }

  function match(id, wav) {
    const candidates = recent(id).filter(r => 44 + 2 * r.samples === wav?.length);
    if (!candidates.length) return;
    const pcm = eligibleWav(wav);
    if (!pcm) return;
    for (const candidate of candidates) {
      const mac = createHmac("sha256", key);
      let offset = 0;
      for (const count of candidate.frames) {
        const frame = upsample16kTo24k(pcm.subarray(offset, offset + count), pcm[offset - 1] ?? null);
        addFrame(mac, Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
        offset += count;
      }
      if (mac.digest("hex") === candidate.digest) return candidate;
    }
  }

  // This callback is the existing synchronous SQLite reservation. No wait,
  // speculative credit or retrospective adjustment if batch arrives first.
  function reserve(id, wav, speechMs, reserveQuota) {
    const receipt = match(id, wav);
    if (!receipt || speechMs !== Math.ceil(receipt.samples / 16)) return reserveQuota(speechMs);
    receipts.delete(receipt);
    try {
      const grant = reserveQuota(speechMs - receipt.ms);
      clearTimeout(receipt.timer);
      return grant;
    } catch (error) {
      // A refused reservation consumed no quota and made no upstream request.
      // Its original expiry timer continues to run.
      receipts.add(receipt);
      throw error;
    }
  }

  return { stream, reserve };
}
