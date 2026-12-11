import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";
import { AutoConfig, env } from "@huggingface/transformers";
import ts from "typescript";
import { createWhisperClient, isGpuInitError } from "../src/lib/whisper-client.ts";
import { setTranslatorPrivacy, warmOnDeviceTranslator } from "../src/lib/on-device-translate.ts";

const source = await readFile(new URL("../src/lib/whisper-worker.ts", import.meta.url), "utf8");
const workerScript = new Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText);

test("Whisper privacy permits cache hits only, including custom mirrors and GPU retry", async (t) => {
  // Exercise the real Transformers cache and config loader, without fetching model weights.
  const original = { ...env };
  t.after(() => Object.assign(env, original));
  for (const mirror of ["https://huggingface.co/", "https://mirror.test/"]) {
    for (const cached of [true, false]) {
      for (const offline of [true, false]) {
        for (const wasmOnly of [true, false]) {
          const requests = [];
          const config = () => Response.json({ model_type: "whisper" });
          Object.assign(env, {
            backends: {}, useFS: false, useFSCache: false, allowLocalModels: false, useCustomCache: true,
            customCache: { match: async () => cached ? config() : undefined, put: async () => {} },
            fetch: async (url) => { requests.push(String(url)); return config(); },
          });
          let reply;
          const self = { postMessage: (message) => { reply = message; } };
          workerScript.runInNewContext({
            self, navigator: { gpu: { requestAdapter: async () => ({}) } }, exports: {}, Error,
            require(name) {
              if (name === "@huggingface/transformers")
                return { env, pipeline: async (_, model) => AutoConfig.from_pretrained(model) };
              if (name === "./whisper-client") return { isGpuInitError };
              if (name.startsWith("onnxruntime-web/")) return { default: name };
              throw new Error(name);
            },
          });
          await self.onmessage({ data: { id: 1, type: "load", model: "onnx-community/whisper-base", mirror, offline, wasmOnly } });
          assert.equal(reply.type, offline && !cached ? "error" : "ready", reply.error);
          assert.equal(requests.length, cached || offline ? 0 : 1);
          if (requests.length) assert.ok(requests[0].startsWith(mirror));
        }
      }
    }
  }
});

test("Enabling privacy cancels active and queued Whisper loads before further network access", async () => {
  const started = Promise.withResolvers();
  const loads = [];
  let terminated = 0;
  const client = createWhisperClient(() => ({
    terminate() { terminated++; },
    postMessage(request) {
      loads.push([request.model, request.offline]);
      if (request.model === "first") started.resolve();
      else this.onmessage({ data: { type: "ready", id: request.id } });
    },
  }), { loading() {}, error() {}, ready() {}, progress() {} });
  const first = client.load("first");
  const second = client.load("queued");
  await started.promise;
  client.setPrivacy(true);
  await Promise.all([assert.rejects(first, /Privacy mode/), assert.rejects(second, /Privacy mode/)]);
  assert.equal(terminated, 1);
  await client.load("after");
  client.setPrivacy(false);
  await client.load("after");
  assert.deepEqual(loads, [["first", false], ["after", true], ["after", false]]);
});

test("Private Translator never initiates a language pack download or accepts a late result", async (t) => {
  const original = globalThis.window;
  t.after(() => {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
    setTranslatorPrivacy(false);
  });
  const started = Promise.withResolvers(), finished = Promise.withResolvers();
  let availability, calls = 0, destroyed = false;
  globalThis.window = { Translator: {
    availability: async () => availability,
    create: async ({ signal }) => {
      calls++;
      started.resolve(signal);
      await finished.promise;
      return { destroy: () => { destroyed = true; } };
    },
  } };
  for (availability of ["downloadable", "downloading", "unavailable", "unknown"])
    assert.equal(await warmOnDeviceTranslator("en", "fr", true), false);
  assert.equal(calls, 0);
  availability = "downloadable";
  const opening = warmOnDeviceTranslator("en", "fr");
  const signal = await started.promise;
  setTranslatorPrivacy(true);
  assert.ok(signal.aborted);
  finished.resolve();
  assert.equal(await opening, false);
  assert.ok(destroyed);
  assert.equal(await warmOnDeviceTranslator("en", "fr"), false);
  availability = "available";
  assert.equal(await warmOnDeviceTranslator("en", "fr"), true);
  assert.equal(calls, 2);
});
