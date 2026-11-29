// Privacy mode, every route that can reach an AI service: with cloud services
// set up (and chosen for some jobs), and their keys saved, nothing reaches
// them once privacy mode is on. The cloud services and the local model server
// are both real HTTP servers on this computer, so every request is counted.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-privacy-sweep-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
for (const name of ["OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"]) delete process.env[name];

/** A model server that answers everything and records what it was asked. */
async function fakeServer() {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://localhost");
      requests.push(`${req.method} ${url.pathname}`);
      const route = url.pathname.replace(/^\/v1/, "");
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        /* multipart */
      }
      const json = (value) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (route === "/models")
        return json({ data: [{ id: "qwen3:8b", architecture: { output_modalities: ["text"], input_modalities: ["text", "image"] } }, { id: "nomic-embed-text" }] });
      if (route === "/embeddings") return json({ data: (body.input ?? []).map((_, index) => ({ index, embedding: [1, 0, 0] })) });
      if (route === "/audio/transcriptions") return json({ text: "Hello." });
      if (route === "/chat/completions") {
        const system = String(body.messages?.[0]?.content ?? "");
        const reply = /minutes of a meeting/.test(system)
          ? JSON.stringify({ title: "T", summary: ["s"], decisions: [], actions: [], open: [], email: { subject: "", body: "" } })
          : /build the glossary/.test(system)
            ? JSON.stringify({ terms: [] })
            : /\{"words"/.test(system)
              ? JSON.stringify({ words: [] })
              : "好的。";
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ finish_reason: "stop" }] })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "no such route" } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, requests, url: `http://127.0.0.1:${server.address().port}/v1` };
}

const cloud = await fakeServer();
const local = await fakeServer();
// The environment's OpenRouter address points at the fake cloud too.
process.env.OPENROUTER_BASE_URL = cloud.url;
process.env.OPENROUTER_API_KEY = "sk-or-env-000000000000000000aaaa";

writeFileSync(
  path.join(dir, "settings.json"),
  JSON.stringify({
    version: 2,
    privacy: true,
    onboarded: true,
    providers: [
      { id: "openrouter", name: "OpenRouter", kind: "openrouter", preset: "openrouter", baseUrl: cloud.url, defaults: { chat: "google/gemini-3.5-flash-lite", vision: "google/gemini-3.1-flash-lite", stt: "nvidia/parakeet-tdt-0.6b-v3", embed: "openai/text-embedding-3-small" } },
      { id: "deepseek", name: "DeepSeek", kind: "openai", preset: "deepseek", baseUrl: cloud.url, defaults: { chat: "deepseek-chat", embed: "deepseek-embed" } },
      { id: "anthropic", name: "Anthropic", kind: "anthropic", preset: "anthropic", baseUrl: cloud.url.replace(/\/v1$/, ""), defaults: { chat: "claude-sonnet-5-5" } },
      { id: "local", name: "Ollama", kind: "local", baseUrl: local.url, defaults: { chat: "qwen3:8b", embed: "nomic-embed-text" } },
    ],
    // Cloud models chosen by hand for every job: privacy mode must not use them.
    roles: {
      stt: "openrouter::nvidia/parakeet-tdt-0.6b-v3",
      translate: "deepseek::deepseek-chat",
      answer: "openrouter::google/gemini-3.5-flash-lite",
      deep: "anthropic::claude-sonnet-5-5",
      screen: "openrouter::google/gemini-3.1-flash-lite",
      notes: "deepseek::deepseek-chat",
      embed: "deepseek::deepseek-embed",
    },
  }),
);
writeFileSync(
  path.join(dir, "secrets.json"),
  JSON.stringify({ providers: { openrouter: "sk-or-v1-saved00000000000000bbbb", deepseek: "sk-deepseek-saved0000000cccc", anthropic: "sk-ant-saved00000000000dddd" } }),
);

const { createApp } = await import("../server/app.mjs");
const app = createApp().listen(0, "127.0.0.1");
await new Promise((resolve) => app.once("listening", resolve));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(async () => {
  for (const s of [app, cloud.server, local.server]) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true, force: true });
});

const call = async (method, route, body) => {
  const res = await fetch(base + route, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return res.text();
};
const post = (route, body) => call("POST", route, body);
// A tiny JPEG (1×1, grey).
const JPEG =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxgZEyoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/2gAIAQEAAD8A+/8A/9k=";
const memory = [
  { at: 1_000, kind: "speech", who: "them", text: "We can start the pilot next week." },
  { at: 2_000, kind: "speech", who: "me", text: "What about the pilot budget?" },
];

test("Privacy mode: no route sends anything to a cloud service", async () => {
  // A meeting in progress, so the meeting library has something to search.
  await call("PUT", "/api/session", {
    utterances: memory.map((m) => ({ at: m.at, en: m.text, speaker: m.who })),
    answers: [],
    meetingId: "sweep",
  });
  const long = Array.from({ length: 400 }, (_, i) => `Pilot line ${i}: the budget and the timeline of the pilot.`).join("\n");
  const routes = [
    ["POST", "/api/translate", { text: "We can start next week.", source: "en", target: "zh" }],
    ["POST", "/api/annotate", { text: "We can start next week.", lang: "en" }],
    ["POST", "/api/ask", { question: "When can we start?", memory }],
    ["POST", "/api/ask", { question: "When can we start?", memory, deep: true }],
    ["POST", "/api/ask", { question: "What is on screen?", memory, attachImage: true, screen: { id: "s1", n: 1, text: "Plan" } }],
    ["POST", "/api/minutes", { memory }],
    ["POST", "/api/checkpoint", { entries: memory }],
    ["POST", "/api/screens", { id: "sweep-1", image: JPEG }],
    ["POST", "/api/transcribe", { audioBase64: "UklGRg==" }],
    ["GET", "/api/preflight"],
    ["GET", "/api/models"],
    ["GET", "/api/local"],
    ["POST", "/api/model-test", { model: "openrouter::google/gemini-3.5-flash-lite", kind: "qa" }],
    ["POST", "/api/model-test", { model: "anthropic::claude-sonnet-5-5", kind: "deep" }],
    ["POST", "/api/model-test", { model: "deepseek::deepseek-chat", kind: "translate" }],
    ["POST", "/api/model-test", { model: "openrouter::google/gemini-3.1-flash-lite", kind: "screen", image: JPEG }],
    ["POST", "/api/documents", { name: "Pilot plan", text: long }],
    ["POST", "/api/glossary/extract", {}],
    ["POST", "/api/meetings/ask", { question: "pilot budget" }],
    ["POST", "/api/meetings/ask", { question: "pilot budget", deep: true }],
    ["POST", "/api/brief", { topic: "pilot budget", participants: "Marc" }],
    // Checking a cloud service, saved or being added, with or without a key.
    ["POST", "/api/providers/check", { id: "openrouter" }],
    ["POST", "/api/providers/check", { id: "deepseek" }],
    ["POST", "/api/providers/check", { id: "anthropic" }],
    ["POST", "/api/providers/check", { preset: "deepseek", kind: "openai", baseUrl: cloud.url, key: "sk-new-0000000000000000eeee" }],
    ["POST", "/api/providers/check", { preset: "openrouter", kind: "openrouter", baseUrl: cloud.url }],
  ];
  for (const [method, route, body] of routes) {
    const before = cloud.requests.length;
    await call(method, route, body);
    assert.deepEqual(cloud.requests.slice(before), [], `${method} ${route} ${JSON.stringify(body ?? {}).slice(0, 80)} reached the cloud`);
  }
  assert.ok(local.requests.some((r) => r === "POST /v1/chat/completions"), "the local model did the work");
  assert.ok(local.requests.some((r) => r === "POST /v1/embeddings"), "the local embedding model indexed the document");
});

test("Privacy mode: checking a cloud service is refused as a settings matter", async () => {
  const res = await fetch(`${base}/api/providers/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "deepseek" }),
  });
  const body = await res.json();
  assert.equal(body.kind, "config");
  assert.match(body.error, /隐私模式/);
  // A local service can still be checked.
  const localCheck = JSON.parse(await post("/api/providers/check", { id: "local" }));
  assert.equal(localCheck.ok, true, JSON.stringify(localCheck));
  assert.deepEqual(cloud.requests, []);
});

test("Privacy mode: a check in English says why", async () => {
  const res = await fetch(`${base}/api/providers/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en" },
    body: JSON.stringify({ id: "openrouter" }),
  });
  assert.match((await res.json()).error, /^Privacy mode/);
});
