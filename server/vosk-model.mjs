import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const VOSK_EN = Object.freeze({
  name: "vosk-model-small-en-us-0.15.zip",
  url: "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip",
  size: 41_205_931,
  sha256: "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498",
});

export function voskDirectory({ gateway = false } = {}) {
  const stateDir = gateway && process.env.GLOSS_INVITE_DB
    ? path.dirname(path.resolve(process.env.GLOSS_INVITE_DB)) : process.env.GLOSS_DATA_DIR || path.join(root, "data");
  return path.resolve(process.env.GLOSS_VOSK_MODEL_DIR || path.join(stateDir, "models", "vosk"));
}

/** Source is an operator setting. Neither a route parameter nor a meeting can choose a URL. */
function downloadUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) throw Error("The Vosk model mirror must use HTTPS.");
  return url.href;
}

export function createVoskCache({
  dir = voskDirectory(), model = VOSK_EN, url = process.env.GLOSS_VOSK_MODEL_URL || model.url,
  bundled = process.versions.electron && process.resourcesPath ? path.join(process.resourcesPath, "asr-preview", model.name) : null,
  sourceFile = null, fetcher = fetch,
} = {}) {
  const destination = path.join(dir, model.name);
  let state = { phase: "idle", received: 0, total: model.size };
  let pending = null, verified = null, checked = "";
  const signature = file => stat(file).then(s =>
    s.isFile() && s.size === model.size ? [file, s.size, s.mtimeMs, s.ctimeMs].join("|") : "").catch(() => "");

  async function good(file) {
    if (!file) return false;
    const stamp = await signature(file);
    if (!stamp) return false;
    if (verified === file && checked === stamp) return true;
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(file)) hash.update(bytes);
    if (hash.digest("hex") !== model.sha256) return false;
    verified = file;
    checked = stamp;
    return true;
  }

  async function materialize() {
    state = { phase: "checking", received: 0, total: model.size };
    if (await good(bundled)) return bundled;
    if (await good(destination)) return destination;
    await mkdir(dir, { recursive: true });
    const part = path.join(dir, model.name + "." + randomUUID() + ".part");
    try {
      state.phase = "downloading";
      let input;
      if (sourceFile) input = createReadStream(sourceFile);
      else {
        const response = await fetcher(downloadUrl(url), { signal: AbortSignal.timeout(240_000) });
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => {});
          throw Error("Vosk model source unavailable.");
        }
        input = response.body;
      }
      const digest = createHash("sha256");
      const verify = new Transform({
        transform(bytes, _encoding, done) {
          state.received += bytes.length;
          if (state.received > model.size) return done(Error("Vosk model exceeds the expected size."));
          digest.update(bytes);
          done(null, bytes);
        },
      });
      await pipeline(input, verify, createWriteStream(part, { flags: "wx", mode: 0o600 }));
      if (state.received !== model.size || digest.digest("hex") !== model.sha256)
        throw Error("Vosk model checksum mismatch.");
      // Another process may have warmed this same cache while we downloaded.
      if (!await good(destination)) {
        try { await rename(part, destination); }
        catch (error) { if (!await good(destination)) throw error; }
      }
      verified = destination;
      checked = await signature(destination);
      return destination;
    } finally { await rm(part, { force: true }); }
  }

  return {
    status: () => ({ ...state }),
    ensure() {
      pending ??= materialize().then(file => {
        state = { phase: "ready", received: model.size, total: model.size };
        return file;
      }, error => { state.phase = "error"; throw error; }).finally(() => { pending = null; });
      return pending;
    },
  };
}

/** Same-origin model endpoints for both the standalone app and the quick trial. */
export function attachVoskRoutes(app, prefix, cache = createVoskCache()) {
  app.get(prefix + "/status", (_req, res) => res.set("Cache-Control", "no-store").json(cache.status()));
  app.get(prefix + "/en-us-0.15.tar.gz", (_req, res) => res.redirect(307, prefix + "/" + VOSK_EN.name));
  app.get(prefix + "/" + VOSK_EN.name, async (_req, res) => {
    let file;
    try { file = await cache.ensure(); }
    catch { return res.set("Cache-Control", "no-store").status(503).type("text").send("English drafts are temporarily unavailable."); }
    if (res.destroyed) return;
    res.set({ "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" })
      .type("application/zip").sendFile(path.basename(file), { root: path.dirname(file) });
  });
}
