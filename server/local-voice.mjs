import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir, settings } from "./config.mjs";
import { fetchCloudResource } from "./llm.mjs";
import { createVoiceCache, voiceModel } from "./local-voice-cache.mjs";

const require = createRequire(import.meta.url);
// The Mandarin-only lexicon skips Latin words entirely. Preserve identifiers
// such as API and B31 when no system voice can read the original mixed text.
const letters = "诶 比 西 迪 伊 艾弗 吉 艾尺 艾 杰 开 艾勒 艾姆 恩 欧 皮 丘 阿尔 艾斯 提 优 维 达布留 艾克斯 歪 滋".split(" ");
export function spellLatinForMandarin(text) {
  return text.replace(/[a-z]/gi, letter => letters[letter.toUpperCase().charCodeAt(0) - 65] + " ");
}

function installed() {
  const platform = process.platform === "win32" ? "win" : process.platform;
  try { require.resolve("sherpa-onnx-" + platform + "-" + process.arch); return true; }
  catch { return false; }
}

// Keep one native engine warm. Avoid retaining stale meeting text in a queue.
// A disconnected or timed-out request can terminate even a stuck native call.
function voiceEngine(directory) {
  let child, preparing, pending, idle;
  const file = fileURLToPath(new URL("./local-voice-worker.mjs", import.meta.url));
  const unpacked = file.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  function stop() {
    clearTimeout(idle);
    const previous = child;
    child = null;
    previous?.kill();
    preparing?.reject(new Error("Local voice stopped"));
    pending?.reject(new Error("Local voice stopped"));
    preparing = pending = null;
  }
  function rest() {
    clearTimeout(idle);
    idle = setTimeout(stop, 180000);
    idle.unref();
    child?.unref();
    child?.channel?.unref();
  }
  async function warm() {
    if (preparing) return preparing.promise;
    if (child) { if (!pending) rest(); return; }
    // Load only local libraries and OS files. The voice process has no use for
    // the parent's provider keys, HTTP proxies, or meeting settings.
    const env = { ELECTRON_RUN_AS_NODE: "1" };
    for (const key of ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP", "TMPDIR", "LANG"])
      if (process.env[key]) env[key] = process.env[key];
    if (["linux", "darwin"].includes(process.platform)) {
      const directory = path.dirname(require.resolve(`sherpa-onnx-${process.platform}-${process.arch}`));
      env[process.platform === "linux" ? "LD_LIBRARY_PATH" : "DYLD_LIBRARY_PATH"] = directory;
    }
    const proc = fork(existsSync(unpacked) ? unpacked : file, [], {
      cwd: directory, windowsHide: true, execArgv: [], serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env,
    });
    child = proc;
    const { promise, resolve, reject } = Promise.withResolvers();
    preparing = { promise, reject };
    const timer = setTimeout(stop, 60000);
    proc.on("message", reply => {
      if (proc !== child) return;
      if (reply.ready && preparing) {
        clearTimeout(timer);
        preparing = null;
        rest();
        resolve();
      } else if (pending) {
        const job = pending;
        pending = null;
        if (Buffer.isBuffer(reply.wav)) job.resolve(reply.wav);
        else job.reject(new Error("Synthesis failed"));
        rest();
      }
    });
    const exited = () => { clearTimeout(timer); if (proc === child) stop(); };
    proc.once("error", exited);
    proc.once("exit", exited);
    return promise;
  }
  let speaking = false;
  async function speak(input, signal) {
    if (speaking) throw Object.assign(new Error("Busy"), { status: 429 });
    speaking = true;
    try {
      await warm();
      signal.throwIfAborted();
      clearTimeout(idle);
      child.ref();
      child.channel?.ref();
      const timer = setTimeout(stop, 90000);
      signal.addEventListener("abort", stop, { once: true });
      try {
        return await new Promise((resolve, reject) => {
          pending = { resolve, reject };
          child.send(input, error => { if (error && pending?.reject === reject) stop(); });
        });
      } finally { clearTimeout(timer); signal.removeEventListener("abort", stop); }
    } finally { speaking = false; }
  }
  return { warm, speak, stop };
}

export function attachLocalVoice(app, {
  cache = createVoiceCache({ directory: path.join(dataDir, "models", "voice", voiceModel), fetcher: fetchCloudResource }),
  engine = voiceEngine(cache.directory), available = installed(),
} = {}) {
  let preparing, error;
  function status() {
    const cached = cache.status();
    return { available, ...cached, downloading: cached.downloading || (!cached.ready && Boolean(preparing)), ...(error && { ready: false, error }) };
  }
  app.get("/api/local-voice/status", async (_req, res) => {
    if (available) await cache.check().catch(() => {});
    res.set("Cache-Control", "no-store").json(status());
  });
  app.post("/api/local-voice/prepare", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    if (!available) return res.status(503).json({ ...status(), error: "本机语音引擎不可用。" });
    const cached = await cache.check().catch(() => false);
    if (!cached && settings({ raw: true }).privacy)
      return res.status(403).json({ ...status(), error: "隐私模式下只能使用已缓存的语音包。" });
    if (!preparing) {
      error = null;
      preparing = cache.ensure().then(() => engine.warm()).catch(() => {
        error = "本机语音未能准备就绪，请重试。";
      }).finally(() => { preparing = null; });
    }
    res.status(cached ? 200 : 202).json({ ...status(), downloading: !cached });
  });
  app.post("/api/local-voice/speak", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { text, gender, lang, rate = 1 } = req.body ?? {};
    if (typeof text !== "string" || !text.trim() || text.length > 480 || !["male", "female"].includes(gender)
        || !/^zh(?:-[A-Za-z0-9]+)*$/i.test(typeof lang === "string" ? lang : "") || !Number.isFinite(rate) || rate < 0.6 || rate > 2)
      return res.status(400).json({ error: "请传入有效的中文朗读文本、声音和语速。" });
    if (!available || !await cache.check().catch(() => false))
      return res.status(503).json({ error: "请先准备本机语音包。" });
    if (res.destroyed) return;
    const abort = new AbortController();
    res.once("close", () => { if (!res.writableEnded) abort.abort(); });
    try {
      const wav = await engine.speak({ text: spellLatinForMandarin(text.trim()), gender, rate }, abort.signal);
      if (!res.destroyed) res.type("audio/wav").send(wav);
    } catch (failure) {
      if (!res.destroyed) res.status(failure.status === 429 ? 429 : 503)
        .json({ error: failure.status === 429 ? "本机语音正在朗读，请稍后重试。" : "本机语音合成失败，请重试。" });
    }
  });
  return engine.stop;
}
