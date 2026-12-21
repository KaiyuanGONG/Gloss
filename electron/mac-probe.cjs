// Run from app.asar.unpacked in a disposable Electron Node process. Never
// return native exceptions, paths, arguments, or environment to the renderer.
let sherpa = false, canvas = false;
try {
  const api = require("sherpa-onnx-node");
  sherpa = typeof api.OfflineTts === "function" && typeof api.SpeakerEmbeddingExtractor === "function";
} catch { /* Missing or incompatible binary. */ }
try {
  const ctx = require("@napi-rs/canvas").createCanvas(2, 2).getContext("2d");
  ctx.fillStyle = "#123456";
  ctx.fillRect(0, 0, 1, 1);
  canvas = ctx.getImageData(0, 0, 1, 1).data[0] === 0x12;
} catch { /* Missing or incompatible binary. */ }
process.stdout.write(JSON.stringify({ sherpa, canvas }));
