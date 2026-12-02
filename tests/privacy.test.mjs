import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Privacy mode against a fake local model server (OpenAI-compatible, like
// Ollama): every model call goes there, nothing reaches a cloud service.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-privacy-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";

const localCalls = [];
const fakeLocal = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.url === "/v1/models") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ data: [{ id: "qwen3:8b" }, { id: "gemma3:12b" }] }));
    }
    const json = JSON.parse(body || "{}");
    localCalls.push({ url: req.url, model: json.model, messages: json.messages, responseFormat: json.response_format });
    res.setHeader("Content-Type", "text/event-stream");
    const prompt = json.messages?.[0]?.content ?? "";
    const reply = prompt.includes("running notes of a live meeting") ? "09:01:00\n09:02:00\n".repeat(5)
      : prompt.includes("minutes of a meeting") ? JSON.stringify({ title: "Local draft", summary: ["Alex will write."] })
      : prompt.includes("translator") ? "我们可以下周开始。" : "- 要点\n---REPLY---\nWe can start next week.";
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ finish_reason: "stop" }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((resolve) => fakeLocal.listen(0, "127.0.0.1", resolve));
const localUrl = `http://127.0.0.1:${fakeLocal.address().port}/v1`;

const { createApp } = await import("../server/app.mjs");
const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
const cloud = [];
/** Other servers on this computer a test lets requests through to. */
const passThrough = [];
test.beforeEach((t) => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = String(url);
    if (u.startsWith(base) || u.startsWith(localUrl) || passThrough.some((p) => u.startsWith(p))) return nativeFetch(url, options);
    cloud.push(u);
    throw new Error(`cloud call in privacy mode: ${u}`);
  });
});
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fakeLocal.closeAllConnections();
  await new Promise((resolve) => fakeLocal.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true });
});

const put = (body) =>
  nativeFetch(`${base}/api/config`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const stream = async (url, body) => {
  const res = await nativeFetch(base + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
};

test("the local server's models are listed", async () => {
  const config = await put({ localBaseUrl: localUrl });
  assert.deepEqual(
    config.providers.filter((p) => p.kind === "local").map((p) => [p.id, p.baseUrl]),
    [["local", localUrl]],
    "setting the address creates the local service",
  );
  const status = await (await nativeFetch(`${base}/api/local`)).json();
  assert.equal(status.reachable, true);
  assert.deepEqual(status.models.map((m) => m.id), ["qwen3:8b", "gemma3:12b"]);
  assert.equal(status.models[1].vision, true, "gemma3 reads images");
});

test("privacy mode sends translations and answers to the local model only", async () => {
  await put({ roles: { translate: "openrouter::google/gemini-2.5-flash-lite" } });
  const config = await put({ privacy: true, localModel: "qwen3:8b" });
  assert.equal(config.privacy, true);
  assert.equal(config.roles.translate, "openrouter::google/gemini-2.5-flash-lite", "the user's cloud choices are kept for later");
  assert.deepEqual([config.resolved.translate.provider, config.resolved.translate.model], ["local", "qwen3:8b"]);
  assert.equal(config.resolved.stt, null, "speech is recognized in the browser");
  const translated = await stream("/api/translate", { text: "We can start next week.", source: "en", target: "zh" });
  assert.equal(translated.filter((p) => p.type === "delta").map((p) => p.delta).join(""), "我们可以下周开始。");
  const answer = await stream("/api/ask", { question: "When can we start?", mode: "reply", memory: [] });
  assert.ok(answer.some((p) => p.type === "done"), JSON.stringify(answer.at(-1)));
  assert.deepEqual([...new Set(localCalls.map((c) => c.model))], ["qwen3:8b"]);
  assert.deepEqual(cloud, [], "no cloud calls");
});

test("Local notes recover from a repeating model with labeled quotes and minutes use JSON mode", async () => {
  await put({ privacy: true, localBaseUrl: localUrl, localModel: "qwen3:8b" });
  const start = Date.now();
  const entries = [{ at: start, text: "We discussed the budget." }, { at: start + 1000, text: "Alex will write." }];
  const notes = await stream("/api/checkpoint", { entries });
  const output = notes.filter(p => p.type === "delta").map(p => p.delta).join("");
  assert.match(output, /原文摘录/);
  assert.match(output, /Alex will write/);
  assert.doesNotMatch(output, /09:01:00/);
  const minutes = await nativeFetch(base + "/api/minutes", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memory: entries }),
  });
  assert.equal((await minutes.json()).data.title, "Local draft");
  assert.equal(localCalls.at(-1).responseFormat.type, "json_object");
  assert.deepEqual(cloud, []);
});

test("privacy mode refuses cloud speech recognition and cloud model tests", async () => {
  const res = await nativeFetch(`${base}/api/transcribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audioBase64: "UklGRg==" }),
  });
  assert.match((await res.json()).error, /本地隐私模式/);
  const test = await stream("/api/model-test", { model: "openrouter::google/gemini-2.5-flash-lite", kind: "qa" });
  assert.match(test.at(-1).error, /不会调用云端模型/);
  assert.deepEqual(cloud, []);
});

test("a local address is required", async () => {
  const res = await nativeFetch(`${base}/api/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ localBaseUrl: "not a url" }),
  });
  assert.match((await res.json()).error, /地址格式不正确/);
  const { isLocalUrl } = await import("../server/local.mjs");
  assert.equal(isLocalUrl("http://127.0.0.1:11434/v1"), true);
  assert.equal(isLocalUrl("http://192.168.1.20:1234/v1"), true);
  assert.equal(isLocalUrl("https://api.example.com/v1"), false);
  await put({ privacy: false });
});

test("toggling privacy mode aborts in-flight cloud streams", async () => {
  const { abortCloudRequests, chat } = await import("../server/llm.mjs");
  assert.equal(typeof abortCloudRequests, "function");
  let sawAbort = false;
  const started = Promise.withResolvers();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).startsWith(base)) return originalFetch(url, options);
    started.resolve();
    return new Promise((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => {
        sawAbort = true;
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    });
  };
  try {
    await put({ privacy: false });
    const req = chat({ model: "openrouter::google/gemini-2.5-flash-lite", system: "s", user: "u" });
    const rejected = assert.rejects(req, /Abort|隐私/);
    await started.promise;
    await put({ privacy: true });
    await rejected;
    assert.equal(sawAbort, true);
  } finally {
    globalThis.fetch = originalFetch;
    await put({ privacy: false });
  }
});

test("The local service only takes a local address; one saved earlier is not used and says why", async () => {
  for (const url of ["https://api.openai.com/v1", "https://127.0.0.1.nip.io/v1"]) {
    const res = await nativeFetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ localBaseUrl: url }),
    });
    assert.equal(res.status, 400, url);
    assert.match((await res.json()).error, /本机或局域网地址/);
  }
  assert.equal((await (await nativeFetch(`${base}/api/config`)).json()).localBaseUrl, localUrl, "the address did not change");
  // An address saved by an older version, before it was checked.
  const file = path.join(dir, "settings.json");
  const stored = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(
    file,
    JSON.stringify({ ...stored, providers: stored.providers.map((p) => (p.kind === "local" ? { ...p, baseUrl: "https://api.openai.com/v1" } : p)) }),
  );
  const status = await (await nativeFetch(`${base}/api/local`)).json();
  assert.equal(status.reachable, false);
  assert.equal(status.code, "address");
  assert.match(status.error, /本机或局域网地址/);
  const config = await (await nativeFetch(`${base}/api/config`)).json();
  assert.equal(config.providers.find((p) => p.kind === "local").usable, false);
  writeFileSync(file, JSON.stringify(stored));
  assert.deepEqual(cloud, []);
});

test("A local service that redirects is not followed, wherever the request came from", async () => {
  const elsewhere = [];
  const target = createServer((req, res) => {
    elsewhere.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "qwen3:8b" }] }));
  });
  await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
  const away = `http://127.0.0.1:${target.address().port}`;
  const redirecting = createServer((req, res) => {
    req.resume();
    res.writeHead(302, { Location: `${away}${req.url}` });
    res.end();
  });
  await new Promise((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
  const hop = `http://127.0.0.1:${redirecting.address().port}/v1`;
  passThrough.push(hop, away);
  try {
    await put({ localBaseUrl: hop, localModel: "qwen3:8b", localEmbedModel: "nomic-embed-text" });
    const status = await (await nativeFetch(`${base}/api/local`)).json();
    assert.equal(status.reachable, false);
    await nativeFetch(`${base}/api/providers/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "local" }) });
    await put({ privacy: true });
    await stream("/api/translate", { text: "Hello there.", source: "en", target: "zh" });
    await nativeFetch(`${base}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Long", text: "A line about the pilot budget.\n".repeat(600) }),
    });
    await put({ privacy: false, roles: { stt: "local::whisper-large-v3" } });
    await nativeFetch(`${base}/api/transcribe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ audioBase64: "UklGRg==" }) });
    assert.deepEqual(elsewhere, [], "the redirect target was never asked");
  } finally {
    passThrough.length = 0;
    await put({ privacy: false, roles: { stt: "auto" }, localBaseUrl: localUrl, localEmbedModel: "" });
    for (const s of [target, redirecting]) {
      s.closeAllConnections();
      await new Promise((resolve) => s.close(resolve));
    }
  }
});

test("Testing screen reading with a local model that cannot see images sends text, and says so", async () => {
  await put({ localBaseUrl: localUrl, localModel: "qwen3:8b" });
  localCalls.length = 0;
  const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";
  const events = await stream("/api/model-test", { model: "local::qwen3:8b", kind: "screen", image: jpeg });
  assert.ok(events.some((e) => e.type === "done"), JSON.stringify(events.at(-1)));
  assert.match(events.find((e) => e.type === "notice")?.notice ?? "", /这个模型不能看图，开会时收到的是识别出的文字/);
  const sent = JSON.stringify(localCalls.at(-1)?.messages ?? []);
  assert.ok(!sent.includes("image_url"), "no picture was sent");
  assert.match(sent, /SCREEN TEXT/);
  // A model that reads images still gets the picture.
  localCalls.length = 0;
  await stream("/api/model-test", { model: "local::gemma3:12b", kind: "screen", image: jpeg });
  assert.ok(JSON.stringify(localCalls.at(-1)?.messages ?? []).includes("image_url"));
});
