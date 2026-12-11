import assert from "node:assert/strict";
import { listenSafe } from "./fixtures/loopback.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";
import { readSSE } from "../src/lib/stream-events.mjs";

const webSpeech = "https://speech.example/v1";
const geminiBase = "https://generativelanguage.googleapis.com/v1beta/openai";
const chat = "gemini-3.5-flash-lite";
const audioBase64 = Buffer.from(encodeWav(new Float32Array(16000).fill(0.1), 16000)).toString("base64");
const batch = { audioBase64, pipeline: "v2", engineId: "openai:gpt-transcribe" };
const keywords = ["<Mark>", "mARK", "陈宇", "Latency", "latency", "<Batch>\n\u0001size", "!!!"];
const live = { engine: "openai:gpt-live-transcribe", model: "gpt-live-transcribe", keywords };

async function fixtures(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-runtime-properties-"));
  process.env.GLOSS_DATA_DIR = dir;
  process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
  process.env.GLOSS_OCR_MODEL_DIR = path.join(dir, "ocr");
  process.env.GLOSS_VOSK_MODEL_DIR = path.join(dir, "vosk");
  for (const key of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"])
    process.env[key] = "";
  const calls = [];
  const upstream = await listenSafe(createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const reply = (data) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
      if (req.url === "/v1/audio/transcriptions") {
        const form = await new Response(raw, { headers: { "content-type": req.headers["content-type"] } }).formData();
        calls.push(form);
        return reply({ text: "Bonjour.", usage: { seconds: 1 } });
      }
      calls.push(JSON.parse(raw.toString()));
      if (req.url === "/v1/realtime/client_secrets")
        return reply({ value: "ek_fixture", expires_at: Math.floor(Date.now() / 1000) + 600 });
      if (req.url === "/v1/chat/completions") {
        const packet = { choices: [{ delta: { content: "项目已批准。" }, finish_reason: "stop" }] };
        return res.writeHead(200, { "Content-Type": "text/event-stream" })
          .end("data: " + JSON.stringify(packet) + "\n\ndata: [DONE]\n\n");
      }
      res.writeHead(404).end();
    } catch (error) {
      res.writeHead(400).end(error.message);
    }
  }));
  const speechBase = "http://127.0.0.1:" + upstream.address().port + "/v1";
  const nativeFetch = globalThis.fetch;
  const attempts = [];
  // Keep the real provider-specific request builders. Only the final destination changes.
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    attempts.push(url);
    const base = [speechBase, webSpeech, geminiBase].find(prefix => url.startsWith(prefix + "/"));
    assert.ok(base, "Unexpected upstream " + url);
    return nativeFetch(speechBase + url.slice(base.length), { ...init, redirect: "error" });
  };
  const { createApp } = await import("../server/app.mjs");
  const { createWebRuntime } = await import("../src/web-runtime/router.ts");
  const { createMemoryStorage } = await import("../src/web-runtime/storage.ts");
  const app = createApp();
  const server = await listenSafe(app);
  const db = createMemoryStorage();
  const web = createWebRuntime({ db, fetch: globalThis.fetch });
  t.after(async () => {
    globalThis.fetch = nativeFetch;
    app.locals.sessionStore.dispose();
    for (const service of [server, upstream]) {
      service.closeAllConnections();
      await new Promise(resolve => service.close(resolve));
    }
    if (path.dirname(dir) === path.resolve(tmpdir())) rmSync(dir, { recursive: true, force: true });
  });
  const serverRequest = (url, init) => nativeFetch("http://127.0.0.1:" + server.address().port + url, init);
  return { calls, attempts, db, speechBase, runtimes: { server: serverRequest, pwa: web.request } };
}

function routes(request) {
  const post = (route, body, method = "POST") => request("/api/" + route, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  async function json(route, body, method) {
    const response = await post(route, body, method);
    const data = await response.json();
    assert.equal(response.status, 200, route + " " + data.error);
    return data;
  }
  async function stream(route, body) {
    const response = await post(route, body);
    assert.equal(response.status, 200);
    const packets = [];
    for await (const event of readSSE(response.body)) packets.push(JSON.parse(event));
    return packets;
  }
  return { post, json, stream, configure: settings => json("config", settings, "PUT") };
}

test("actual server and PWA requests preserve speech, translation and privacy invariants", async t => {
  const { calls, attempts, db, speechBase, runtimes } = await fixtures(t);
  for (const [name, request] of Object.entries(runtimes)) {
    await t.test(name, async t => {
      const { post, json, stream, configure } = routes(request);
      const speech = await json("providers", {
        name: "Speech", kind: "openai", key: "fixture-speech", baseUrl: name === "pwa" ? webSpeech : speechBase,
        defaults: { stt: "whisper-1" },
      });
      const ai = await json("providers", {
        name: "Gemini", kind: "openai", key: "fixture-chat", baseUrl: geminiBase, defaults: { chat, vision: chat },
      });
      const ref = ai.created + "::" + chat;
      const sceneNote = "Budget committee";
      await configure({
        roles: { stt: speech.created + "::whisper-1", translate: ref, answer: ref, screen: ref },
        speechPipeline: "v2", myNames: ["Mark", "陈宇"], sceneNote, targetLang: "zh", screenMode: "smart",
      });
      for (const term of ["MARK", "陈宇", "Latency", "<Batch>\n\u0001size"]) await json("glossary", { term });

      await t.test("v2 preflight reports the actual engine instead of the legacy speech role", async () => {
        const before = attempts.length;
        for (const [sttPlan, model] of [
          ["openai-only", "gpt-live-transcribe"], ["mai-hybrid", "gpt-live-transcribe"], ["chunked", "gpt-transcribe"],
        ]) {
          await configure({ sttPlan });
          assert.deepEqual(await json("preflight", undefined, "GET"), { ok: true, engine: "cloud", model, service: "Speech" });
        }
        assert.equal(attempts.length, before);
      });

      await t.test("batch multipart keeps dominant language, WAV bytes and only sanitized vocabulary", async () => {
        for (const [meetingLang, body, expected] of [
          ["en-fr", {}, ["fr", "en"]],
          ["en-fr", { languages: ["en", "fr", "en"] }, ["en", "fr"]],
          ["en-fr", { languages: ["de", "fr", "en"] }, ["de", "fr", "en"]],
          ["auto", { recentLanguages: ["ja", "fr", "ja"] }, ["ja", "fr", "en", "zh"]],
          ["fr", {}, ["fr"]],
        ]) {
          await configure({ meetingLang, understood: ["en"] });
          const before = calls.length;
          assert.equal((await json("transcribe", { ...batch, ...body })).text, "Bonjour.");
          assert.equal(calls.length, before + 1);
          const form = calls.at(-1);
          assert.equal(form.get("model"), "gpt-transcribe");
          assert.deepEqual(form.getAll("languages[]"), expected);
          assert.equal(form.has("language"), false);
          assert.equal(Buffer.from(await form.get("file").arrayBuffer()).toString("base64"), audioBase64);
          const hints = [form.get("prompt"), ...form.getAll("keywords[]")].join(" ");
          assert.match(hints, /Latency/);
          assert.match(hints, /Batch size/);
          assert.doesNotMatch(hints, /mark|陈宇|[<>\u0000-\u001f]/i);
        }
      });

      await t.test("realtime session carries only approved terms and client-controlled turns", async () => {
        if (name === "pwa") {
          const webResult = await json("speech/realtime-session", live);
          assert.equal(webResult.url, "wss://speech.example/v1/realtime?intent=transcription");
          // New PWA providers require HTTPS. Exercise a stored loopback relay as well.
          const saved = await db.get("settings", "config");
          saved.providers.find(p => p.id === speech.created).baseUrl = speechBase;
          await db.put("settings", "config", saved);
        }
        for (const languages of [["fr", "en"], ["ja", "fr", "en"]]) {
          const before = attempts.length;
          const result = await json("speech/realtime-session", { ...live, languages });
          assert.deepEqual(attempts.slice(before), [speechBase + "/realtime/client_secrets"]);
          assert.equal(result.url, speechBase.replace("http:", "ws:") + "/realtime?intent=transcription");
          assert.equal(result.token, "ek_fixture");
          const input = calls.at(-1).session.audio.input;
          assert.deepEqual(input.format, { type: "audio/pcm", rate: 24000 });
          assert.equal(input.turn_detection, null);
          assert.deepEqual(input.transcription.languages, languages);
          assert.deepEqual(input.transcription.keywords, ["Latency", "Batch size"]);
        }
      });

      await t.test("translation keeps source and context, excludes draft and uses Gemini minimal", async () => {
        for (const preview of [true, false]) {
          const text = "The project is approved. Update the roadmap.";
          const preceding = "We voted yesterday.";
          const draft = "do-not-forward-draft";
          const before = attempts.length;
          const packets = await stream("translate", {
            text, source: "en", target: "zh", preview, preceding,
            previous: draft, previousTranslation: draft, previous_translation: draft,
          });
          assert.equal(packets.at(-1)?.type, "done", JSON.stringify(packets));
          assert.deepEqual(attempts.slice(before), [geminiBase + "/chat/completions"]);
          const body = calls.at(-1);
          assert.equal(body.model, chat);
          assert.equal(body.reasoning_effort, "minimal");
          assert.doesNotMatch(JSON.stringify(body), /previous_translation|previousTranslation|do-not-forward-draft/);
          assert.deepEqual(JSON.parse(body.messages.at(-1).content), {
            source_text: text, meeting_context: sceneNote, ...(!preview && { preceding_speech: preceding }),
          });
        }
      });

      if (name === "pwa") await t.test("smart screens send just OCR text when available and stay on-device in privacy", async t => {
        const original = { TextDetector: globalThis.TextDetector, createImageBitmap: globalThis.createImageBitmap };
        t.after(() => {
          for (const [key, value] of Object.entries(original)) {
            if (value === undefined) delete globalThis[key];
            else globalThis[key] = value;
          }
        });
        let closed = 0;
        globalThis.createImageBitmap = async () => ({ width: 800, height: 600, close() { closed++; } });
        const rawValue = "Proposed milestones for the next quarter";
        const image = Buffer.from([255, 216, 1, 2, 3, 255, 217]).toString("base64");
        for (const privacy of [false, true]) {
          await configure({ privacy });
          for (const detector of ["missing", "works", "throws"]) {
            if (detector === "missing") delete globalThis.TextDetector;
            else globalThis.TextDetector = class {
              async detect() {
                if (detector === "throws") throw new Error("Detector not supported");
                return [{ rawValue, boundingBox: { x: 30, y: 80, width: 420, height: 32 } }];
              }
            };
            const before = attempts.length;
            const bitmaps = closed;
            const packets = await stream("screens", { id: "capture_" + privacy + "_" + detector, image });
            assert.equal(closed - bitmaps, detector === "missing" ? 0 : 1);
            assert.equal(attempts.length - before, privacy ? 0 : 1, JSON.stringify(packets));
            const read = detector === "works";
            assert.equal(packets.at(-1)?.type, privacy && !read ? "error" : "done", JSON.stringify(packets));
            if (privacy && !read) continue;
            const ocr = packets.find(packet => packet.type === "ocr");
            assert.equal(ocr.route, privacy ? "local" : read ? "text" : "image");
            if (read) assert.equal(ocr.ocr, rawValue);
            if (privacy) continue;
            const sent = JSON.stringify(calls.at(-1).messages.at(-1).content);
            assert.equal(sent.includes(rawValue), read);
            assert.equal(sent.includes("data:image/jpeg;base64," + image), !read);
          }
        }
      });

      await t.test("privacy blocks both speech endpoints before any upstream attempt", async () => {
        await configure({ privacy: true });
        const before = attempts.length;
        assert.deepEqual(await json("preflight", undefined, "GET"), { ok: true, engine: "local" });
        assert.ok((await post("transcribe", batch)).status >= 400);
        assert.ok((await post("speech/realtime-session", live)).status >= 400);
        assert.equal(attempts.length, before);
      });

      if (name === "server") await t.test("cold OCR, draft speech and voice caches stay offline in privacy", async () => {
        await configure({ privacy: true });
        const before = attempts.length;
        const { readScreenLocally } = await import("../server/ocr-local.mjs");
        const { VOSK_EN } = await import("../server/vosk-model.mjs");
        // Windows normally bypasses PaddleOCR, so explicitly exercise the cross-platform reader.
        await assert.rejects(readScreenLocally(Buffer.alloc(0)), { kind: "config" });
        const vosk = await request("/asr-preview/" + VOSK_EN.name, { method: "GET" });
        assert.equal(vosk.status, 503);
        await vosk.text();
        const voice = await post("local-voice/prepare", {});
        const state = await voice.json();
        assert.equal(voice.status, state.available ? 403 : 503);
        assert.equal(state.downloading, false);
        assert.equal(attempts.length, before);
      });
    });
  }
});
