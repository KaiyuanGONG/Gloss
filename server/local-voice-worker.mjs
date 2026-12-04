// Native inference is isolated in a child process. Its stdout/stderr are not
// persisted because the phonemizer can report unpronounceable input words.
import { availableParallelism } from "node:os";
import sherpa from "sherpa-onnx-node";

const engine = new sherpa.OfflineTts({
  model: {
    vits: { model: "model.onnx", tokens: "tokens.txt", lexicon: "lexicon.txt" },
    numThreads: Math.min(2, availableParallelism()), provider: "cpu", debug: false,
  },
  ruleFsts: "phone.fst,date.fst,number.fst",
  maxNumSentences: 1,
});

function synthesize(text, gender, rate) {
  const chunks = [];
  let samples = 0;
  for (const match of text.matchAll(/[^。！？!?\n]{1,60}[。！？!?\n]?/gu)) {
    const audio = engine.generate({
      text: match[0], generationConfig: { sid: gender === "male" ? 10 : 1, speed: rate },
      // Electron's sandboxed V8 requires the samples to live in a JS-owned buffer.
      enableExternalBuffer: false,
    });
    if (audio.sampleRate !== 8000 || !(audio.samples instanceof Float32Array))
      throw Error("Unexpected output format");
    samples += audio.samples.length;
    if (samples > 8000 * 150) throw Error("Audio is too long");
    chunks.push(audio.samples);
  }
  if (!samples) throw Error("No speech");
  const wav = Buffer.allocUnsafe(44 + samples * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  let offset = 44;
  for (const chunk of chunks) for (const value of chunk) {
    wav.writeInt16LE(Math.round(Math.min(1, Math.max(-1, value)) * 32767), offset);
    offset += 2;
  }
  return wav;
}

process.on("disconnect", () => process.exit(0));
process.on("message", ({ text, gender, rate }) => {
  try { process.send({ wav: synthesize(text, gender, rate) }); }
  catch { process.send({ failed: true }); }
});
process.send({ ready: true });
