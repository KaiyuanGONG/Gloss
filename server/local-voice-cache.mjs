import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createVoskCache } from "./vosk-model.mjs";

const run = promisify(execFile);
export const voiceModel = "vits-icefall-zh-aishell3";
const archiveModel = {
  name: voiceModel + ".tar.bz2", size: 31559701,
  sha256: "ab468db3a3308cdd861495e0db2f25d79418a0c00639f74944c7cdf5dd8c6ec1",
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/" + voiceModel + ".tar.bz2",
};
const voiceFiles = [
  ["model.onnx", 30482262, "5511d651b7840c0a93a6bbfd4afd070a2c7f39ca1ec3ff2ecd73191519bbb852"],
  ["lexicon.txt", 2042943, "ab2e61d357551e7b24ddd965d924aca784c20165ff58c150794e539c6b5e9e35"],
  ["tokens.txt", 1671, "50b45a7b7de1752fd3c7b4755661c285f1547f59186eca2281089a81307ad953"],
  ["phone.fst", 88630, "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7"],
  ["date.fst", 59154, "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718"],
  ["number.fst", 64482, "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd"],
  ["speakers.txt", 1392, "50a825fc9a89172eee04a4d68869d933d0eca0d847f3b6fcffff9514cc72442d"],
];

export function createVoiceCache({ directory, files = voiceFiles, model = archiveModel, fetcher = fetch }) {
  const archive = createVoskCache({
    dir: path.join(path.dirname(directory), "downloads"), model, url: model.url, fetcher, bundled: null,
  });
  const checked = new Map();
  let ready = false, downloading = false, pending, probe;

  async function verified(folder, [name, size, expected]) {
    const file = path.join(folder, name);
    const info = await lstat(file).catch(() => null);
    if (!info?.isFile() || info.size !== size) return false;
    const signature = [info.size, info.mtimeMs, info.ctimeMs].join("/");
    if (folder === directory && checked.get(name) === signature) return true;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    if (hash.digest("hex") !== expected) return false;
    if (folder === directory) checked.set(name, signature);
    return true;
  }

  function check() {
    if (downloading) return Promise.resolve(false);
    probe ??= (async () => {
      ready = (await Promise.all(files.map(file => verified(directory, file)))).every(Boolean);
      return ready;
    })().catch(() => { ready = false; return false; }).finally(() => { probe = null; });
    return probe;
  }

  async function install() {
    if (await check()) return;
    downloading = true;
    try {
      const archiveFile = await archive.ensure();
      await mkdir(directory, { recursive: true });
      const staging = await mkdtemp(path.join(path.dirname(directory), ".extract-"));
      try {
        const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
        // The entire archive is authenticated before opening it. Extract only
        // these named members into a new directory, then check every output.
        await run(tar, ["-xf", archiveFile, "-C", staging, "--strip-components=1", "--",
          ...files.map(([name]) => voiceModel + "/" + name)], { timeout: 90000, windowsHide: true });
        if (!(await Promise.all(files.map(file => verified(staging, file)))).every(Boolean))
          throw Error("Unexpected voice model files");
        for (const file of files) {
          if (await verified(directory, file)) continue;
          try { await rename(path.join(staging, file[0]), path.join(directory, file[0])); }
          catch (error) { if (!await verified(directory, file)) throw error; }
        }
        ready = true;
      } finally { await rm(staging, { recursive: true, force: true }); }
    } finally { downloading = false; }
  }
  return {
    directory, check,
    status: () => ({ ready, downloading, bytes: ready ? model.size : archive.status().received, total: model.size }),
    ensure() { pending ??= install().finally(() => { pending = null; }); return pending; },
  };
}
