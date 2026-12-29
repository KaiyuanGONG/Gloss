// OpenAI-compatible services: requests carry only standard OpenAI fields,
// endpoints that reject stream_options still work, speech goes as
// multipart/form-data, and only text-embedding-3 models get `dimensions`.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-compat-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
const { compatChatStream, compatEmbed, compatModels, compatTranscribe } = await import("../server/openai-compat.mjs");
const { transcriptionResult } = await import("../server/openrouter.mjs");
test.after(() => rmSync(dir, { recursive: true, force: true }));

// A trailing slash, as people paste it.
const service = { id: "relay", name: "Relay", kind: "openai", baseUrl: "https://compat.example/v1/", key: "sk-compat-test-0000000000000000" };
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

test("A service needs an address, and a key unless it is a local one", async (t) => {
  const calls = mockFetch(t, () => sse(["ok"]));
  await assert.rejects(compatChatStream({ provider: { ...service, key: "" }, model: "m", system: "s", user: "u" }), (error) => error.kind === "config" && /「Relay」还没有填密钥/.test(error.message));
  await assert.rejects(compatChatStream({ provider: { ...service, baseUrl: "" }, model: "m", system: "s", user: "u" }), (error) => error.kind === "config" && /还没有填接口地址/.test(error.message));
  assert.equal(calls.length, 0);
  await compatChatStream({ provider: { ...service, kind: "local", key: "" }, model: "m", system: "s", user: "u" });
  assert.equal("Authorization" in calls[0].init.headers, false);
});

test("The address is used as it was written, with or without /v1", async (t) => {
  const calls = mockFetch(t, () => sse(["ok"]));
  await compatChatStream({ provider: { ...service, baseUrl: "https://api.deepseek.com" }, model: "deepseek-chat", system: "s", user: "u" });
  await compatChatStream({ provider: { ...service, baseUrl: "https://ark.cn-beijing.volces.com/api/v3" }, model: "m", system: "s", user: "u" });
  assert.deepEqual(calls.map((c) => c.url), ["https://api.deepseek.com/chat/completions", "https://ark.cn-beijing.volces.com/api/v3/chat/completions"]);
});

test("Chat requests carry only standard OpenAI fields, never OpenRouter's", async (t) => {
  const calls = mockFetch(t, () => sse(["Hel", "lo"]));
  const deltas = [];
  const result = await compatChatStream({ provider: service,
    model: "deepseek-chat",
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
  assert.equal(result.model, "deepseek-chat");
  assert.deepEqual(result.usage, { prompt_tokens: 12, completion_tokens: 3 });
});

test("Images go as image_url data URLs", async (t) => {
  const calls = mockFetch(t, () => sse(["A slide."]));
  await compatChatStream({ provider: service,
    model: "qwen-vl-max",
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
  const result = await compatChatStream({ provider: service, model: "old-server", system: "s", user: "u" });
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
    compatChatStream({ provider: service, model: "m", system: "s", user: "u" }),
    (error) => error.status === 400 && /^Relay 返回 400：.*max_tokens is too large/.test(error.message),
  );
  assert.equal(calls.length, 1);
});

test("Errors in the stream and cut-off streams are reported", async (t) => {
  mockFetch(t, () => new Response('data: {"error":{"message":"overloaded"}}\n\n'));
  await assert.rejects(compatChatStream({ provider: service, model: "m", system: "s", user: "u" }), /overloaded/);
  t.mock.restoreAll();
  mockFetch(t, () => new Response('data: {"choices":[{"delta":{"content":"Half"}}]}\n\n'));
  await assert.rejects(compatChatStream({ provider: service, model: "m", system: "s", user: "u" }), /连接提前断开/);
});

test("Transcription is sent as multipart/form-data to /audio/transcriptions", async (t) => {
  const calls = mockFetch(t, () => Response.json({ text: "  Bonjour à tous.  " }));
  const wav = Buffer.from("RIFF....WAVEfmt ").toString("base64");
  const result = await compatTranscribe(service, wav, "whisper-large-v3", undefined, "fr", "Kubernetes, Gloss");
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
  assert.equal(result.model, "whisper-large-v3");
});

test("Transcription leaves out what it was not given and retries once when the service is busy", async (t) => {
  const calls = mockFetch(t, (_, n) =>
    n === 1 ? Response.json({ error: { message: "busy" } }, { status: 503 }) : Response.json({ text: "Hello." }),
  );
  const result = await compatTranscribe(service, Buffer.from("wav").toString("base64"), "FunAudioLLM/SenseVoiceSmall");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.has("language"), false);
  assert.equal(calls[1].body.has("prompt"), false);
  assert.equal(result.text, "Hello.");

  t.mock.restoreAll();
  const once = mockFetch(t, () => Response.json({ error: { message: "bad audio" } }, { status: 400 }));
  await assert.rejects(compatTranscribe(service, "AAAA", "whisper-1"), /Relay 返回 400：bad audio/);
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

test("The model list says what each model looks able to do; a rejected key and a missing list are told apart", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({ data: [{ id: "deepseek-chat" }, { id: "qwen-vl-max" }, { id: "FunAudioLLM/SenseVoiceSmall" }, { id: "BAAI/bge-m3" }, { id: "BAAI/bge-reranker-v2-m3" }] }),
  );
  const models = await compatModels(service);
  assert.equal(calls[0].url, `${BASE}/models`);
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-compat-test-0000000000000000");
  const ids = (flag) => models.filter((m) => m[flag]).map((m) => m.id);
  assert.deepEqual(ids("chat"), ["deepseek-chat", "qwen-vl-max"]);
  assert.deepEqual(ids("vision"), ["qwen-vl-max"]);
  assert.deepEqual(ids("stt"), ["FunAudioLLM/SenseVoiceSmall"]);
  assert.deepEqual(ids("embed"), ["BAAI/bge-m3"]);

  t.mock.restoreAll();
  mockFetch(t, () => Response.json({ error: { message: "Incorrect API key" } }, { status: 401 }));
  await assert.rejects(compatModels(service), (error) => error.status === 401 && /「Relay」的密钥无效/.test(error.message));
  t.mock.restoreAll();
  mockFetch(t, () => new Response("Not Found", { status: 404 }));
  await assert.rejects(compatModels(service), (error) => error.status === 404);
});

test("GPT-6 Sol and Astra reserve thinking space even at the fastest setting", async t => {
  const calls = mockFetch(t, () => sse(["Answer"]));
  for (const [model, effort, level, extra] of [
    ["gpt-6.2-sol", "none", "low", 2048], ["gpt-6.2-sol", "medium", "medium", 4096],
    ["gpt-6.3-astra", "high", "high", 8192],
  ]) {
    await compatChatStream({ provider: service, model, system: "s", user: "u", maxTokens: 200, effort });
    const request = calls.at(-1).body;
    assert.equal(request.reasoning_effort, level);
    assert.equal(request.max_completion_tokens, 200 + extra);
    assert.ok(!("temperature" in request || "max_tokens" in request));
  }
});

test("OpenAI GPT-5 and o3/o4 reasoning models use max_completion_tokens, omit temperature, and set reasoning_effort", async (t) => {
  const calls = mockFetch(t, () => sse(["Answer"]));
  const openai = { id: "openai", name: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", key: "sk-openai-test" };
  await compatChatStream({ provider: openai, model: "gpt-5", system: "s", user: "u", maxTokens: 200, effort: "none" });
  await compatChatStream({ provider: openai, model: "o3-mini", system: "s", user: "u", maxTokens: 300, effort: "medium" });
  await compatChatStream({ provider: openai, model: "o4-mini", system: "s", user: "u", maxTokens: 300, effort: "none" });

  assert.equal("temperature" in calls[0].body, false);
  assert.equal("max_tokens" in calls[0].body, false);
  assert.equal(calls[0].body.max_completion_tokens, 200);
  assert.equal(calls[0].body.reasoning_effort, "minimal");

  assert.equal("temperature" in calls[1].body, false);
  assert.equal("max_tokens" in calls[1].body, false);
  assert.equal(calls[1].body.max_completion_tokens, 300 + 4096);
  assert.equal(calls[1].body.reasoning_effort, "medium");

  assert.equal("temperature" in calls[2].body, false);
  assert.equal("reasoning_effort" in calls[2].body, false);
  assert.equal(calls[2].body.max_completion_tokens, 300 + 1024);
});

test("Direct Gemini OpenAI-compatible thinking models disable thinking when effort is none and fall back to low on 400", async (t) => {
  const gemini = {
    id: "gemini",
    name: "Google Gemini",
    kind: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    key: "AIza-test",
  };
  let calls = mockFetch(t, () => sse(["译文"]));
  await compatChatStream({ provider: gemini, model: "gemini-2.5-flash-lite", system: "s", user: "u", maxTokens: 120, effort: "none" });
  await compatChatStream({ provider: gemini, model: "gemini-2.5-flash", system: "s", user: "u", maxTokens: 400, effort: "medium" });
  assert.equal(calls[0].body.reasoning_effort, "none");
  assert.equal(calls[0].body.temperature, 0);
  assert.equal(calls[0].body.max_tokens, 120);
  assert.equal(calls[1].body.reasoning_effort, "medium");
  assert.equal("temperature" in calls[1].body, false);
  assert.equal(calls[1].body.max_tokens, 400 + 4096);

  t.mock.restoreAll();
  calls = mockFetch(t, (_, n) =>
    n === 1
      ? Response.json({ error: { message: "thinking budget cannot be 0 for gemini-2.5-pro" } }, { status: 400 })
      : sse(["Fallback OK"]),
  );
  const res = await compatChatStream({ provider: gemini, model: "gemini-2.5-pro", system: "s", user: "u", maxTokens: 256, effort: "none" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.reasoning_effort, "none");
  assert.equal(calls[1].body.reasoning_effort, "low");
  assert.equal(calls[1].body.max_tokens, 256 + 2048);
  assert.equal("temperature" in calls[1].body, false);
  assert.equal(res.text, "Fallback OK");
});

test("gpt-5.1 defaults to reasoning_effort none, empty length/refusal fail before empty check, and bad STT response shape is rejected", async (t) => {
  const openai = { id: "openai", name: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", key: "sk-openai-test" };
  let calls = mockFetch(t, () => sse(["OK"]));
  await compatChatStream({ provider: openai, model: "gpt-5.1", system: "s", user: "u", maxTokens: 100, effort: "none" });
  assert.equal(calls[0].body.reasoning_effort, "none");

  t.mock.restoreAll();
  mockFetch(t, () => new Response('data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n', {
    headers: { "Content-Type": "text/event-stream" },
  }));
  await assert.rejects(compatChatStream({ provider: service, model: "m", system: "s", user: "u" }), (e) => e.code === "OUTPUT_LIMIT");

  t.mock.restoreAll();
  mockFetch(t, () => new Response('data: {"choices":[{"delta":{"refusal":"Cannot help"}}]}\n\ndata: [DONE]\n\n', {
    headers: { "Content-Type": "text/event-stream" },
  }));
  await assert.rejects(compatChatStream({ provider: service, model: "m", system: "s", user: "u" }), /拒绝生成/);

  t.mock.restoreAll();
  mockFetch(t, () => Response.json({ notText: 123 }));
  await assert.rejects(compatTranscribe(service, "AAAA", "whisper-1"), /格式异常/);
});

test("Aborted finish_reason, non-string transcriptionResult text, and malformed compatEmbed outputs fail safely", async (t) => {
  mockFetch(t, () => new Response('data: {"choices":[{"delta":{"content":"Partial"},"finish_reason":"aborted"}]}\n\n', {
    headers: { "Content-Type": "text/event-stream" },
  }));
  await assert.rejects(compatChatStream({ provider: service, model: "m", system: "s", user: "u" }), /连接提前断开/);

  assert.throws(() => transcriptionResult({ text: { nested: "bad" } }, "whisper-1", 0, "AAAA"), /格式异常/);
  assert.equal(transcriptionResult({ text: "" }, "whisper-1", 0, "AAAA").text, "");

  for (const payload of [
    { data: [{ index: 0, embedding: [1, 0] }] },
    { data: [{ index: 0, embedding: [1, 0] }, { index: 0, embedding: [0, 1] }] },
    { data: [{ index: 0, embedding: [1, 0] }, { index: 1, embedding: [0, 1, 2] }] },
  ]) {
    t.mock.restoreAll();
    mockFetch(t, () => Response.json(payload));
    await assert.rejects(compatEmbed({ baseUrl: BASE, key: "k", model: "bge-m3", inputs: ["a", "b"] }), /语义索引不可用/);
  }
});

test("Direct Gemini 3.x uses minimal reasoning_effort and retries generic INVALID_ARGUMENT", async (t) => {
  const gemini = {
    id: "gemini",
    name: "Google Gemini",
    kind: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    key: "AIza-test",
  };
  let calls = mockFetch(t, () => sse(["译文"]));
  await compatChatStream({ provider: gemini, model: "gemini-3.5-flash-lite", system: "s", user: "u", maxTokens: 120, effort: "none" });
  assert.equal(calls[0].body.reasoning_effort, "minimal");
  assert.equal(calls[0].body.temperature, 0);
  assert.equal(calls[0].body.max_tokens, 120);

  t.mock.restoreAll();
  calls = mockFetch(t, (_, n) =>
    n === 1
      ? Response.json({ error: { status: "INVALID_ARGUMENT", code: 400, message: "Request contains an invalid argument." } }, { status: 400 })
      : sse(["Fallback Low"]),
  );
  const res = await compatChatStream({ provider: gemini, model: "gemini-3.5-flash-lite", system: "s", user: "u", maxTokens: 120, effort: "none" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.reasoning_effort, "minimal");
  assert.equal(calls[1].body.reasoning_effort, "low");
  assert.equal("temperature" in calls[1].body, false);
  assert.equal(res.text, "Fallback Low");
});
