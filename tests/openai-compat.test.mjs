// The custom OpenAI-compatible provider: requests carry only standard OpenAI
// fields, endpoints that reject stream_options still work, speech goes as
// multipart/form-data, and only text-embedding-3 models get `dimensions`.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-compat-test-"));
process.env.GLOSS_DATA_DIR = dir;
// A trailing slash, as people paste it; the key as entered in the app, which
// wins over any key in this computer's .env.
writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ customBaseUrl: "https://compat.example/v1/" }));
writeFileSync(path.join(dir, "secrets.json"), JSON.stringify({ custom: "sk-compat-test-0000000000000000" }));
const { compatEmbed, customChatStream, customModels, customTranscribe, isCustomModel, stripCustomPrefix } =
  await import("../server/openai-compat.mjs");
test.after(() => rmSync(dir, { recursive: true, force: true }));

const BASE = "https://compat.example/v1";

/** A streamed chat completion as an OpenAI-compatible endpoint sends it. */
function sse(chunks, { usage = { prompt_tokens: 12, completion_tokens: 3 } } = {}) {
  const lines = [
    ...chunks.map((content) => ({ choices: [{ delta: { content } }] })),
    { choices: [{ delta: {}, finish_reason: "stop" }] },
    ...(usage ? [{ choices: [], usage }] : []),
  ].map((packet) => `data: ${JSON.stringify(packet)}\n\n`);
  return new Response(lines.join("") + "data: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
}

/** Replaces fetch with `reply` and records every call. */
function mockFetch(t, reply) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const call = { url: String(url), init, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body };
    calls.push(call);
    return reply(call, calls.length);
  });
  return calls;
}

test("Model IDs with the custom/ prefix are recognized and sent without it", () => {
  assert.equal(isCustomModel("custom/deepseek-chat"), true);
  assert.equal(isCustomModel("deepseek/deepseek-chat"), false);
  assert.equal(isCustomModel(undefined), false);
  assert.equal(stripCustomPrefix("custom/qwen/qwen3-32b"), "qwen/qwen3-32b");
});

test("Chat requests carry only standard OpenAI fields, never OpenRouter's", async (t) => {
  const calls = mockFetch(t, () => sse(["Hel", "lo"]));
  const deltas = [];
  const result = await customChatStream({
    model: "custom/deepseek-chat",
    system: "Be brief.",
    user: "Say hello.",
    maxTokens: 64,
    onDelta: (delta) => deltas.push(delta),
    // What the shared call path passes for OpenRouter models.
    extra: {
      provider: { sort: "latency", require_parameters: true },
      reasoning: { effort: "low", exclude: true },
      usage: { include: true },
      transforms: ["middle-out"],
      response_format: { type: "json_object" },
    },
  });
  assert.equal(calls.length, 1);
  const [{ url, init, body }] = calls;
  assert.equal(url, `${BASE}/chat/completions`, "the trailing slash of the address is dropped");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer sk-compat-test-0000000000000000");
  assert.deepEqual(Object.keys(body).sort(), [
    "max_tokens",
    "messages",
    "model",
    "response_format",
    "stream",
    "stream_options",
    "temperature",
  ]);
  for (const key of ["provider", "reasoning", "usage", "transforms"]) assert.equal(key in body, false, key);
  assert.equal(body.model, "deepseek-chat");
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.equal(body.max_tokens, 64);
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.deepEqual(body.messages, [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Say hello." },
  ]);
  assert.deepEqual(deltas, ["Hel", "lo"]);
  assert.equal(result.text, "Hello");
  assert.equal(result.model, "custom/deepseek-chat");
  assert.deepEqual(result.usage, { prompt_tokens: 12, completion_tokens: 3 });
});

test("Images go as image_url data URLs", async (t) => {
  const calls = mockFetch(t, () => sse(["A slide."]));
  await customChatStream({
    model: "custom/qwen-vl-max",
    system: "Describe.",
    parts: [
      { type: "text", text: "What is on this screen?" },
      { type: "image", mime: "image/jpeg", data: "AAAA" },
    ],
  });
  assert.deepEqual(calls[0].body.messages[1].content, [
    { type: "text", text: "What is on this screen?" },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
  ]);
});

test("A 400 about stream_options is retried once without it", async (t) => {
  const calls = mockFetch(t, (_, n) =>
    n === 1
      ? Response.json({ error: { message: "Unrecognized request argument supplied: stream_options" } }, { status: 400 })
      : sse(["Bonjour"], { usage: null }),
  );
  const result = await customChatStream({ model: "custom/old-server", system: "s", user: "u" });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body.stream_options, { include_usage: true });
  assert.equal("stream_options" in calls[1].body, false);
  assert.equal(calls[1].body.stream, true, "still streamed");
  assert.equal(result.text, "Bonjour");
  assert.equal(result.usage, null, "no usage without stream_options");
});

test("Other 400s are reported, not retried", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({ error: { message: "max_tokens is too large" } }, { status: 400 }),
  );
  await assert.rejects(
    customChatStream({ model: "custom/m", system: "s", user: "u" }),
    (error) => error.status === 400 && /自定义接口返回 400：.*max_tokens is too large/.test(error.message),
  );
  assert.equal(calls.length, 1);
});

test("Errors in the stream and cut-off streams are reported", async (t) => {
  mockFetch(t, () => new Response('data: {"error":{"message":"overloaded"}}\n\n'));
  await assert.rejects(customChatStream({ model: "custom/m", system: "s", user: "u" }), /overloaded/);
  t.mock.restoreAll();
  mockFetch(t, () => new Response('data: {"choices":[{"delta":{"content":"Half"}}]}\n\n'));
  await assert.rejects(customChatStream({ model: "custom/m", system: "s", user: "u" }), /连接提前断开/);
});

test("Transcription is sent as multipart/form-data to /audio/transcriptions", async (t) => {
  const calls = mockFetch(t, () => Response.json({ text: "  Bonjour à tous.  " }));
  const wav = Buffer.from("RIFF....WAVEfmt ").toString("base64");
  const result = await customTranscribe(wav, "custom/whisper-large-v3", undefined, "fr", "Kubernetes, Gloss");
  assert.equal(calls.length, 1);
  const [{ url, init, body }] = calls;
  assert.equal(url, `${BASE}/audio/transcriptions`);
  assert.equal(init.method, "POST");
  assert.ok(body instanceof FormData);
  assert.deepEqual(init.headers, { Authorization: "Bearer sk-compat-test-0000000000000000" });
  // No Content-Type is set by hand, so fetch writes the multipart boundary.
  const encoded = new Request(url, { method: "POST", body });
  assert.match(encoded.headers.get("content-type"), /^multipart\/form-data; boundary=/);
  const file = body.get("file");
  assert.ok(file instanceof Blob);
  assert.equal(file.name, "audio.wav");
  assert.equal(file.type, "audio/wav");
  assert.equal(Buffer.from(await file.arrayBuffer()).toString("base64"), wav);
  assert.equal(body.get("model"), "whisper-large-v3");
  assert.equal(body.get("language"), "fr");
  assert.equal(body.get("prompt"), "Kubernetes, Gloss");
  assert.equal(body.get("temperature"), "0");
  assert.equal(result.text, "Bonjour à tous.");
  assert.equal(result.model, "custom/whisper-large-v3");
});

test("Transcription leaves out what it was not given and retries once when the service is busy", async (t) => {
  const calls = mockFetch(t, (_, n) =>
    n === 1 ? Response.json({ error: { message: "busy" } }, { status: 503 }) : Response.json({ text: "Hello." }),
  );
  const result = await customTranscribe(Buffer.from("wav").toString("base64"), "custom/sensevoice");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.has("language"), false);
  assert.equal(calls[1].body.has("prompt"), false);
  assert.equal(result.text, "Hello.");

  t.mock.restoreAll();
  const once = mockFetch(t, () => Response.json({ error: { message: "bad audio" } }, { status: 400 }));
  await assert.rejects(customTranscribe("AAAA", "custom/whisper-1"), /自定义语音识别返回 400：bad audio/);
  assert.equal(once.length, 1, "a client error is not retried");
});

test("Only text-embedding-3 models are asked for 512 dimensions", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({
      data: [
        { index: 1, embedding: [0, 1] },
        { index: 0, embedding: [1, 0] },
      ],
    }),
  );
  const ask = (model, key = "sk-k") => compatEmbed({ baseUrl: "http://127.0.0.1:11434/v1/", key, model, inputs: ["a", "b"] });
  const vectors = await ask("openai/text-embedding-3-small");
  assert.deepEqual(vectors, [[1, 0], [0, 1]], "in input order");
  await ask("text-embedding-3-large");
  await ask("nomic-embed-text", "");
  await ask("text-embedding-ada-002");
  await ask("bge-m3");
  assert.deepEqual(
    calls.map((c) => c.body.dimensions),
    [512, 512, undefined, undefined, undefined],
  );
  assert.equal(calls[0].url, "http://127.0.0.1:11434/v1/embeddings");
  assert.deepEqual(calls[0].body.input, ["a", "b"]);
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-k");
  assert.equal("Authorization" in calls[2].init.headers, false, "a local server without a key gets no header");
});

test("Embedding errors are reported", async (t) => {
  mockFetch(t, () => Response.json({ error: { message: "model not found" } }, { status: 404 }));
  await assert.rejects(
    compatEmbed({ baseUrl: BASE, key: "k", model: "nope", inputs: ["a"] }),
    /model not found/,
  );
});

test("The endpoint's model list becomes custom/ models; speech models are picked out", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({ data: [{ id: "deepseek-chat" }, { id: "qwen-vl-max" }, { id: "whisper-large-v3" }] }),
  );
  const { chat, stt } = await customModels();
  assert.equal(calls[0].url, `${BASE}/models`);
  assert.deepEqual(chat.map((m) => m.id), ["custom/deepseek-chat", "custom/qwen-vl-max", "custom/whisper-large-v3"]);
  assert.deepEqual(chat.map((m) => m.vision), [false, true, false]);
  assert.deepEqual(stt.map((m) => m.id), ["custom/whisper-large-v3"]);
});
