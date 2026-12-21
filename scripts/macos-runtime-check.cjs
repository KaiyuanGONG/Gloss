// Optional Windows packaging regression check. Load the real packaged ASAR
// through the same Electron version, with a stub for Mac-only IPC. No real
// media, secrets or user profile. This is not a native macOS launch test.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createRequire } = require("node:module");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { setTimeout: delay } = require("node:timers/promises");

const base = path.resolve(__dirname, "../output/mac-dual");
const version = require("../node_modules/electron/package.json").version;

function run() {
  const name = process.argv[2];
  assert.match(name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/);
  assert.equal(process.platform, "win32");
  const runtime = path.join(base, "Windows-electron", "electron.exe");
  for (const arch of ["x64", "arm64", "universal"]) {
    const staged = path.join(base, name, arch, "app.asar");
    assert.ok(fs.statSync(staged).isFile());
    // Missing dependencies must not resolve via this checkout's node_modules.
    const temp = fs.mkdtempSync(path.join(tmpdir(), "gloss-runtime-"));
    const archive = path.join(temp, "app.asar");
    fs.copyFileSync(staged, archive);
    fs.cpSync(staged + ".unpacked", archive + ".unpacked", { recursive: true });
    const env = {
      HOME: temp, TMP: temp, TEMP: temp, USERPROFILE: temp, APPDATA: temp, LOCALAPPDATA: temp,
      GLOSS_DATA_DIR: path.join(temp, "data"), GLOSS_LIBRARY_DIR: path.join(temp, "library"),
      GLOSS_DOCUMENTS_DIR: path.join(temp, "documents"),
      GLOSS_TEST_ARCHIVE: archive, GLOSS_TEST_CPU: arch,
    };
    for (const key of ["SystemRoot", "WINDIR", "ComSpec", "SystemDrive", "Path"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    for (const dir of ["data", "documents", "library", "profile"]) fs.mkdirSync(path.join(temp, dir));
    const modelName = "vosk-model-small-en-us-0.15.zip";
    const vosk = path.join(env.GLOSS_DATA_DIR, "models", "vosk");
    fs.mkdirSync(vosk, { recursive: true });
    fs.copyFileSync(path.join(base, "inputs", modelName), path.join(vosk, modelName));
    fs.writeFileSync(path.join(env.GLOSS_DATA_DIR, "settings.json"), JSON.stringify({
      version: 2, privacy: true, providers: [], onboarded: true, translateMode: "off", sttEngine: "local",
    }));
    const result = spawnSync(runtime, ["--user-data-dir=" + path.join(temp, "profile"), __filename], {
      env, cwd: temp, encoding: "utf8", windowsHide: true, timeout: 65000,
    });
    try {
      if (result.error) throw result.error;
      const report = fs.readFileSync(path.join(temp, "result.txt"), "utf8");
      assert.equal(result.status, 0, report);
      assert.equal(report, "ok", report);
      console.log(arch, "Electron " + version + " ASAR, local service, preload, simulated check, renderer, Silero and Vosk worker OK");
    } catch (error) {
      console.error(arch, result.stderr?.slice(-1200), result.stdout?.slice(-1200));
      throw error;
    } finally {
      // Only a new throwaway folder under the isolated test root.
      if (path.dirname(temp) === tmpdir() && path.basename(temp).startsWith("gloss-runtime-"))
        fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

async function check({ app, BrowserWindow, session, ipcMain }) {
  const archive = process.env.GLOSS_TEST_ARCHIVE;
  assert.equal(process.versions.electron, version);
  const fromArchive = createRequire(path.join(archive, "package.json"));
  const file = item => pathToFileURL(path.join(archive, item)).href;
  const { createApp } = await import(file("server/app.mjs"));
  const { deviceInfo } = await import(file("electron/mac-device.mjs"));
  const express = fromArchive("express");
  for (const dep of ["express", "@napi-rs/canvas", "sherpa-onnx-node", "paddleocr", "pdfjs-dist"]) {
    assert.ok(fromArchive.resolve(dep).startsWith(archive + path.sep), "Dependency outside ASAR " + dep);
  }
  // The OCR worker uses ESM and only those ONNX files are intentionally shipped.
  const unpacked = item => pathToFileURL(path.join(archive + ".unpacked", "node_modules", item)).href;
  const ort = await import(unpacked("onnxruntime-web/dist/ort.node.min.mjs"));
  const paddle = await import(unpacked("paddleocr/dist/index.mjs"));
  assert.equal(typeof paddle.PaddleOcrService, "function");
  ort.env.wasm.numThreads = 1;
  const model = fs.readFileSync(path.join(archive, "dist/vad/silero-v5.1.2.onnx"));
  const vad = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  assert.ok(vad.inputNames.includes("input"));
  const output = await vad.run({
    input: new ort.Tensor("float32", new Float32Array(576), [1, 576]),
    state: new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]),
    sr: new ort.Tensor("int64", BigInt64Array.of(16000n), []),
  });
  assert.ok(Number.isFinite(output.output.data[0]));
  await vad.release();
  const server = createApp();
  server.use(express.static(path.join(archive, "dist")));
  const listening = await new Promise((resolve, reject) => {
    const s = server.listen(0, "127.0.0.1", () => resolve(s));
    s.on("error", reject);
  });
  const url = "http://127.0.0.1:" + listening.address().port;
  const failures = [];
  ipcMain.handle("floating-get-state", () => ({ compactHeightLocked: false }));
  ipcMain.handle("sync-global-shortcuts", () => ({ unavailable: [], clickThroughAvailable: true }));
  ipcMain.handle("get-shortcut-status", () => ({ unavailable: [], clickThroughAvailable: true }));
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    failures.push("unexpected permission " + permission);
    callback(false);
  });
  session.defaultSession.webRequest.onBeforeRequest((request, done) => {
    const { origin, protocol } = new URL(request.url);
    const cancel = origin !== url && !["blob:", "data:"].includes(protocol);
    if (cancel) failures.push("nonlocal request " + origin);
    done({ cancel });
  });
  assert.equal((await (await fetch(url + "/api/health")).json()).ready, true);
  const arch = process.env.GLOSS_TEST_CPU === "x64" ? "x64" : "arm64";
  const device = deviceInfo(arch === "x64" ? "13.7" : "15.0", arch, false);
  // Only the simulated preload in this temporary profile uses this mock.
  const testPreload = path.join(process.env.TEMP, "preflight.cjs");
  fs.writeFileSync(testPreload, [
    'const {contextBridge} = require("electron");',
    'contextBridge.exposeInMainWorld("glossNative",{platform:"darwin", captureProtected:false,',
    'previewDevice:async()=>(' + JSON.stringify(device) + '),previewLibraries:async()=>null,',
    'getUnavailableShortcuts:async()=>[]});',
  ].join("\n"));
  for (const kind of ["production", "simulated"]) {
    const preload = kind === "production" ? path.join(archive, "electron/preload.cjs") : testPreload;
    const window = new BrowserWindow({
      show: false, width: 1200, height: 800, webPreferences: {
        preload, contextIsolation: true, sandbox: true, backgroundThrottling: false, spellcheck: false,
      },
    });
    const page = window.webContents;
    page.on("preload-error", (_event, _file, error) => failures.push(error.message));
    page.on("render-process-gone", (_event, details) => failures.push(details.reason));
    page.on("console-message", data => {
      if (data.level === "error") failures.push(data.message.slice(0, 130));
    });
    await window.loadURL(url);
    const wait = async (condition, label) => {
      for (let i = 0; i < 180; i++) {
        if (failures.length) throw Error(failures.join(", "));
        if (await page.executeJavaScript(condition)) return;
        await delay(80);
      }
      throw Error("Renderer timeout " + label);
    };
    if (kind === "production") {
      await wait('window.glossNative?.platform === "win32" && !!document.querySelector("#app button") && !document.querySelector("[data-mac-check]")', kind);
      // Run the actual renderer adapter through two recognizer lifetimes.
      // Loading the model alone misses errors on create/remove acknowledgements.
      const chunks = fs.readdirSync(path.join(archive, "dist", "assets"))
        .filter(name => /^live-preview-[\w-]+\.js$/.test(name));
      assert.equal(chunks.length, 1, "Expected the shipped speech preview chunk");
      const checkDraft = await page.executeJavaScript(`(async () => {
        const { openLivePreview } = await import(${JSON.stringify(url + "/assets/" + chunks[0])});
        const Parent = window.Worker;
        const replies = new Set();
        let failures = 0, draft;
        const failed = () => { failures++; };
        window.addEventListener("error", failed);
        window.addEventListener("unhandledrejection", failed);
        window.Worker = class extends Parent {
          constructor(...args) {
            super(...args);
            this.addEventListener("error", failed);
            this.addEventListener("message", ({ data }) => {
              if (data?.event === "error") failed();
              if (data?.recognizerId && ["result", "partialresult"].includes(data.event))
                replies.add(data.recognizerId);
            });
          }
        };
        try {
          draft = await openLivePreview({ onText() {}, signal: AbortSignal.timeout(30000) });
          for (let turn = 1; turn <= 2; turn++) {
            if (turn > 1) draft.reset();
            draft.push(new Float32Array(3200));
            for (let j = 0; j < 100 && replies.size < turn && !failures; j++)
              await new Promise(resolve => setTimeout(resolve, 50));
            if (failures || replies.size !== turn) break;
          }
          return [replies.size, failures];
        } finally {
          draft?.close();
          window.Worker = Parent;
          window.removeEventListener("error", failed);
          window.removeEventListener("unhandledrejection", failed);
        }
      })()`);
      assert.deepEqual(checkDraft, [2, 0], "Vosk worker failed to process two successive utterances");
    } else {
      await wait('document.querySelector("[data-mac-device]")?.textContent.includes("' + device.os + '")', kind);
      await page.executeJavaScript('Array.from(document.querySelectorAll("[data-mac-check] button")).find(b => /Open Gloss|进入 Gloss/.test(b.textContent)).click()');
      await wait('!document.querySelector("[data-mac-check]") && !!document.querySelector("#app button")', "enter Gloss");
    }
    window.destroy();
  }
  listening.close();
  assert.deepEqual(failures, []);
}

if (process.versions.electron) {
  assert.ok(path.basename(process.env.TEMP).startsWith("gloss-runtime-") &&
    path.dirname(process.env.GLOSS_TEST_ARCHIVE) === process.env.TEMP);
  const electron = require("electron");
  const { app } = electron;
  app.on("window-all-closed", () => {});
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-background-networking");
  const finish = error => {
    fs.writeFileSync(path.join(process.env.TEMP, "result.txt"), error ? String(error.stack || error) : "ok");
    app.exit(error ? 1 : 0);
  };
  app.whenReady().then(() => check(electron)).then(() => finish(), finish);
} else {
  run();
}
