import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate as tick } from "node:timers/promises";
import { Script } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { createWhisperClient, isGpuInitError } from "../src/lib/whisper-client.ts";

// Run Gloss's worker dispatcher in a fresh context per worker. Only the GPU adapter,
// bundled asset URLs and Transformers pipeline are replaced. Audio uses real transfer semantics.
const source = await readFile(new URL("../src/lib/whisper-worker.ts", import.meta.url), "utf8");
const workerScript = new Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText);

function harness(pipeline, options) {
  const workers = [];
  const events = [];
  const state = Object.fromEntries(["loading", "progress", "ready", "error"].map((key) => [key, (value) => events.push([key, value])]));
  function spawn() {
    const index = workers.length;
    const env = { backends: { onnx: { wasm: {} } } };
    const endpoint = { postMessage: (data) => queueMicrotask(() => worker.onmessage?.({ data })) };
    const worker = {
      sent: [], terminated: false,
      terminate() { this.terminated = true; },
      postMessage(message, transfer) {
        this.sent.push(message.type);
        const data = structuredClone(message, { transfer });
        queueMicrotask(() => endpoint.onmessage({ data }));
      },
    };
    workers.push(worker);
    workerScript.runInNewContext({
      self: endpoint, navigator: { gpu: { requestAdapter: async () => ({}) } }, performance, Error, exports: {},
      require(name) {
        if (name === "@huggingface/transformers") return { env, pipeline: (_, model, options) => pipeline({ index, model, mirror: env.remoteHost, ...options }) };
        if (name === "./whisper-client") return { isGpuInitError };
        if (name.startsWith("onnxruntime-web/")) return { default: name };
        throw new Error(`Unexpected worker import ${name}`);
      },
    });
    return worker;
  }
  return { client: createWhisperClient(spawn, state, options), workers, events };
}

test("Preflight and simultaneous microphone/system audio share a single model and run one utterance at a time", async () => {
  const loaded = [], heard = [];
  const gate = Promise.withResolvers();
  const { client, workers, events } = harness(async ({ model, device, progress_callback }) => {
    loaded.push([model, device]);
    progress_callback({ file: "encoder", progress: 33 });
    return async (samples, options) => {
      heard.push([samples[0], options.language]);
      if (samples[0] === 1) await gate.promise;
      return { text: String(samples[0]) };
    };
  });
  const first = client.transcribe("tiny", undefined, new Float32Array([1]), "chinese");
  const warmup = client.load("tiny", "https://huggingface.co///");
  const second = client.transcribe("tiny", "", new Float32Array([2]), "english");
  await warmup;
  await tick();
  assert.deepEqual(heard, [[1, "chinese"]]);
  gate.resolve();
  assert.deepEqual((await Promise.all([first, second])).map((r) => r.text), ["1", "2"]);
  assert.deepEqual(heard, [[1, "chinese"], [2, "english"]]);
  assert.deepEqual(loaded, [["tiny", "webgpu"]]);
  assert.deepEqual(workers[0].sent, ["load", "transcribe", "transcribe"]);
  assert.deepEqual(events.map(([name]) => name), ["loading", "progress", "ready"]);
});

test("WebGPU session failure retries once in a fresh WASM worker and retains the untransferred audio", async () => {
  const loaded = [];
  const { client, workers, events } = harness(async ({ model, mirror, device }) => {
    loaded.push([model, mirror, device]);
    if (model === "base" && device === "webgpu") throw new Error("Can't create a session. GPUAdapter failed");
    return async (samples) => ({ text: String(samples[0]) });
  });
  const audio = new Float32Array([17]);
  assert.equal((await client.transcribe("base", "https://mirror.test", audio)).text, "17");
  assert.equal(audio.byteLength, 0);
  await client.load("tiny");
  await client.load("base", "https://mirror.test/");
  assert.deepEqual(loaded.map(([name, , device]) => [name, device]), [
    ["base", "webgpu"], ["base", "wasm"], ["tiny", "webgpu"], ["base", "wasm"],
  ]);
  assert.equal(loaded[1][1], "https://mirror.test/");
  assert.deepEqual(workers.map((w) => w.sent), [["load"], ["load", "transcribe"], ["load"], ["load"]]);
  assert.ok(workers.slice(0, 3).every((w) => w.terminated));
  assert.deepEqual(events.at(-1), ["ready", "wasm"]);
});

test("An old mirror failure does not overwrite a newly selected mirror or trigger a WASM download on HTTP errors", async () => {
  const gate = Promise.withResolvers(), loaded = [];
  const { client, workers, events } = harness(async ({ mirror, device, progress_callback }) => {
    loaded.push([mirror, device]);
    if (mirror.includes("old")) {
      await gate.promise;
      progress_callback({ file: "old", progress: 90 });
      throw new Error("Could not locate file: https://old.test/webgpu/model.onnx");
    }
    return async () => ({ text: "retained" });
  });
  const old = client.transcribe("tiny", "https://old.test", new Float32Array([1]));
  const otherOld = client.load("tiny", "https://old.test");
  const rejected = Promise.all([assert.rejects(old, /locate file/), assert.rejects(otherOld, /locate file/)]);
  const current = client.transcribe("tiny", "https://new.test", new Float32Array([2]));
  gate.resolve();
  await rejected;
  assert.equal((await current).text, "retained");
  assert.deepEqual(loaded, [["https://old.test/", "webgpu"], ["https://new.test/", "webgpu"]]);
  assert.deepEqual(events.map(([name]) => name), ["loading", "loading", "ready"]);
  assert.ok(workers[0].terminated);
});

test("A failed WASM attempt reports one error and a later retry stays on WASM", async () => {
  const devices = [];
  const { client, events } = harness(async ({ device }) => {
    devices.push(device);
    if (device === "webgpu") throw new Error("no available backend found");
    if (devices.length === 2) throw new Error("Failed to fetch CPU weights");
    return async () => ({ text: "ok" });
  });
  const first = client.transcribe("tiny", undefined, new Float32Array([1]));
  const second = client.transcribe("tiny", undefined, new Float32Array([2]));
  await Promise.all([assert.rejects(first, /CPU weights/), assert.rejects(second, /CPU weights/)]);
  assert.equal(events.filter(([name]) => name === "error").length, 1);
  assert.equal((await client.transcribe("tiny", undefined, new Float32Array([3]))).text, "ok");
  assert.deepEqual(devices, ["webgpu", "wasm", "wasm"]);
});

test("A worker crash releases the queued audio and a new attempt uses a fresh session", async () => {
  const gate = Promise.withResolvers();
  const { client, workers, events } = harness(async ({ index }) => async () => {
    if (index === 0) await gate.promise;
    return { text: "new result" };
  });
  const first = client.transcribe("base", undefined, new Float32Array([1]));
  const second = client.transcribe("base", undefined, new Float32Array([2]));
  const rejected = Promise.all([assert.rejects(first, /crash/), assert.rejects(second, /worker stopped/)]);
  await tick();
  workers[0].onerror({ message: "crash" });
  await rejected;
  const retry = client.transcribe("base", undefined, new Float32Array([3]));
  gate.resolve(); // A late message from the dead worker must never complete the retry.
  assert.equal((await retry).text, "new result");
  assert.deepEqual(workers.map((w) => w.sent), [["load", "transcribe"], ["load", "transcribe"]]);
  assert.deepEqual(events.map(([name]) => name), ["loading", "ready", "error", "loading", "ready"]);
});

test("A hung transcribe worker times out cleanly and recovers on a fresh worker", async () => {
  const gate = Promise.withResolvers();
  const { client, workers } = harness(async ({ index }) => async () => {
    if (index === 0) await gate.promise;
    return { text: "recovered" };
  }, { transcribeTimeoutMs: 25 });
  await assert.rejects(client.transcribe("base", undefined, new Float32Array([1])), /timed out/);
  assert.equal(workers[0].terminated, true);
  gate.resolve();
  assert.equal((await client.transcribe("base", undefined, new Float32Array([2]))).text, "recovered");
});
