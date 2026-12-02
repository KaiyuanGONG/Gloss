import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// One local server for every test in this file, with model calls mocked.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-api2-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";
process.env.ANTHROPIC_API_KEY = "sk-ant-test-000000000000000wxyz";
const { createApp } = await import("../server/app.mjs");
const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const local = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep))
    rmSync(dir, { recursive: true });
});

/** Upstream requests seen by the mock, and a canned reply per provider. */
const seen = [];
function sse(packets) {
  return new Response(packets.map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") + "data: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
}
function anthropicSse(text) {
  const events = [
    ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, usage: { input_tokens: 900, output_tokens: 0, cache_read_input_tokens: 600, cache_creation_input_tokens: 0 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 40 } }],
    ["message_stop", { type: "message_stop" }],
  ];
  return new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
}
let reply = "- 三个工作日 [1]\n---REPLY---\nWe can start in three business days.";
test.beforeEach((t) => {
  seen.length = 0;
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    if (u.startsWith(local)) return nativeFetch(url, options);
    seen.push({ url: u, body: options.body ? JSON.parse(options.body) : undefined });
    if (u.includes("api.anthropic.com/v1/models/"))
      return Response.json({
        id: "claude-sonnet-5-5", type: "model", display_name: "Claude Sonnet 5.5", created_at: "2026-09-28T00:00:00Z",
        max_input_tokens: 1000000, max_tokens: 128000, lifecycle: "active",
        capabilities: {
          image_input: { supported: true },
          thinking: { supported: true, types: { adaptive: { supported: true }, enabled: { supported: false } } },
          effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: { supported: true } },
        },
      });
    if (u.includes("api.anthropic.com/v1/messages")) return anthropicSse(reply);
    if (u.startsWith("https://openrouter.ai/"))
      return sse([
        { model: options.body ? JSON.parse(options.body).model : "", choices: [{ delta: { content: reply } }] },
        { choices: [{ finish_reason: "stop" }], usage: { prompt_tokens: 1200, completion_tokens: 60, cost: 0.00042, prompt_tokens_details: { cached_tokens: 1024 } } },
      ]);
    throw new Error(`unexpected fetch ${u}`);
  });
});

async function post(url, body) {
  const res = await nativeFetch(local + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)));
}
const put = (url, body) =>
  nativeFetch(local + url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]).toString("base64");
const memory = [
  { at: 1, kind: "speech", who: "them", text: "We have three regions." },
  { at: 2, kind: "screen", n: 1, text: "「Budget」 up to $190k" },
  { at: 3, kind: "speech", who: "them", text: "What does it cost for 200 seats?" },
];

test("A screenshot is stored, described by the screen model, served and deleted", async () => {
  reply = "TITLE: Budget\nSUMMARY: Up to $190k a year.\n- Cap $190k";
  // The screenshot itself (local OCR first is the default; it needs Windows).
  await put("/api/config", { screenMode: "image" });
  const packets = await post("/api/screens", { id: "scr_test_1", image: jpeg, thumb: jpeg, previous: ["Intro"] });
  await put("/api/config", { screenMode: "smart" });
  assert.deepEqual(packets.map((p) => p.type).filter((t, i, a) => a.indexOf(t) === i), ["stored", "ocr", "delta", "done"]);
  assert.equal(packets.find((p) => p.type === "ocr").route, "image");
  assert.equal(packets.at(-1).usage.cost, 0.00042);
  const body = seen[0].body;
  assert.equal(body.model, "google/gemini-3.1-flash-lite");
  assert.equal(body.messages[1].content[0].type, "image_url");
  assert.match(body.messages[1].content[0].image_url.url, /^data:image\/jpeg;base64,/);
  assert.match(body.messages[1].content[1].text, /Previous screens[\s\S]*Intro/);
  assert.match(body.messages[0].content, /SKIP/);
  const image = await nativeFetch(`${local}/api/screens/scr_test_1.jpg`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  assert.equal((await nativeFetch(`${local}/api/screens/scr_test_1-thumb.jpg`)).status, 200);
  assert.equal((await nativeFetch(`${local}/api/screens/..%2Fsession.json`)).status, 404);
  assert.match(JSON.stringify(await post("/api/screens", { id: "bad id!", image: jpeg })), /无效的画面编号/);
  assert.match(JSON.stringify(await post("/api/screens", { id: "scr_test_2", image: Buffer.from("png").toString("base64") })), /JPEG/);
});

test("Quick answers read the memory and the screen text; no cache markers outside Anthropic", async () => {
  reply = "- 要点\n---REPLY---\nIt is $189,600 a year.";
  const packets = await post("/api/ask", {
    question: "What does it cost for 200 seats?",
    mode: "reply",
    asker: "them",
    memory,
    screen: { id: "scr_test_1", n: 1, text: "「Budget」 up to $190k" },
    attachImage: false,
  });
  assert.equal(packets.at(-1).type, "done");
  const body = seen.at(-1).body;
  assert.equal(body.model, "google/gemini-3.5-flash-lite");
  const parts = body.messages[1].content;
  const texts = parts.map((p) => p.text ?? p.type);
  assert.match(texts[0], /^MEETING MEMORY:\n.*THEM: We have three regions/s);
  assert.match(texts.join("\n"), /SCREEN #1: 「Budget」/);
  assert.match(texts.at(-2), /^CURRENT SCREEN #1:/);
  assert.match(texts.at(-1), /^QUESTION \(asked by another participant\):/);
  assert.ok(parts.every((p) => !p.cache_control));
  assert.ok(parts.every((p) => p.type !== "image_url"));
  assert.match(body.messages[0].content, /---REPLY---/);
  assert.match(body.messages[0].content, /never write \[n\]/);
});

test("Deep answers via OpenRouter Claude attach the screenshot, think, and mark cache breakpoints", async () => {
  await put("/api/config", { roles: { deep: "openrouter::anthropic/claude-sonnet-5.5" }, deepEffort: "medium" });
  await post("/api/ask", {
    question: "这页的预算够吗？",
    mode: "explain",
    deep: true,
    asker: "typed",
    memory,
    screen: { id: "scr_test_1", n: 1, text: "「Budget」" },
    attachImage: true,
  });
  const body = seen.at(-1).body;
  assert.equal(body.model, "anthropic/claude-sonnet-5.5");
  assert.deepEqual(body.reasoning, { effort: "medium", exclude: true });
  const parts = body.messages[1].content;
  assert.ok(parts.some((p) => p.type === "image_url"), "screenshot attached");
  assert.ok(parts.find((p) => p.text?.startsWith("MEETING MEMORY")).cache_control, "memory is a cache breakpoint");
  assert.match(body.messages[0].content, /help the user understand/);
  assert.doesNotMatch(body.messages[0].content, /---REPLY---/);
});

test("Claude through the Anthropic API uses the official SDK with adaptive thinking and effort", async () => {
  await put("/api/config", { roles: { deep: "anthropic::claude-sonnet-5-5" }, deepEffort: "high" });
  reply = "- 要点\n---REPLY---\nWe can start next week.";
  const packets = await post("/api/ask", {
    question: "When can we start?",
    mode: "reply",
    deep: true,
    asker: "them",
    memory,
    screen: { id: "scr_test_1", n: 1, text: "「Budget」" },
    attachImage: true,
  });
  const done = packets.at(-1);
  assert.equal(done.type, "done", JSON.stringify(packets.at(-1)));
  assert.equal(done.usage.cached, 600);
  assert.equal(done.usage.estimated, true);
  const request = seen.find((s) => s.url.includes("/v1/messages")).body;
  assert.equal(request.model, "claude-sonnet-5-5");
  assert.deepEqual(request.thinking, { type: "adaptive" });
  assert.deepEqual(request.output_config, { effort: "high" });
  const blocks = request.messages[0].content;
  assert.ok(blocks.some((b) => b.type === "image" && b.source.type === "base64"));
  assert.ok(blocks.find((b) => b.text?.startsWith("MEETING MEMORY")).cache_control);
  assert.equal(typeof request.system, "string");
});

test("Keys are stored by the app and only their last four characters are shown", async () => {
  const service = (config, id) => config.providers.find((p) => p.id === id);
  const before = await (await nativeFetch(`${local}/api/config`)).json();
  assert.equal(service(before, "openrouter").keySource, "env");
  assert.equal(service(before, "openrouter").key, "…abcd");
  const saved = await (await put("/api/providers/anthropic", { key: "sk-ant-api03-ZZZZZZZZZZZZZZZZZZZZ1234" })).json();
  assert.equal(service(saved, "anthropic").key, "…1234");
  assert.equal(service(saved, "anthropic").keySource, "app");
  assert.equal(JSON.stringify(saved).includes("sk-ant"), false);
  const removed = await (await put("/api/providers/anthropic", { key: "" })).json();
  assert.equal(service(removed, "anthropic").keySource, "env");
  assert.equal((await put("/api/providers/openrouter", { key: "short" })).status, 400);
});

test("Settings accept known languages and efforts and reject bad model IDs", async () => {
  const ok = await (await put("/api/config", { meetingLang: "fr", targetLang: "zh", qaEffort: "low", screenSensitivity: "high" })).json();
  assert.equal(ok.meetingLang, "fr");
  assert.equal(ok.qaEffort, "low");
  assert.equal(ok.screenSensitivity, "high");
  const ignored = await (await put("/api/config", { meetingLang: "xx", qaEffort: "turbo" })).json();
  assert.equal(ignored.meetingLang, "fr");
  assert.equal(ignored.qaEffort, "low");
  assert.equal((await put("/api/config", { roles: { answer: "not a model" } })).status, 400);
  assert.equal((await put("/api/config", { roles: { answer: "openrouter::bad model id" } })).status, 400);
});

test("Translation follows the meeting and target languages", async () => {
  await put("/api/config", { meetingLang: "fr", targetLang: "zh" });
  reply = "我们三月交付。";
  await post("/api/translate", { text: "Nous livrons en mars." });
  assert.match(seen.at(-1).body.messages[0].content, /French speech-to-Simplified Chinese/);
  await post("/api/translate", { text: "On commence lundi.", source: "fr", target: "en" });
  assert.match(seen.at(-1).body.messages[0].content, /into English/);
});

test("Built-in sample documents are excluded from real-meeting Q&A unless allowBuiltin is true", async () => {
  await put("/api/config", { roles: { answer: "openrouter::google/gemini-3.5-flash-lite" } });
  const added = await nativeFetch(`${local}/api/documents`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Sample Price Sheet", text: "Built-in demo price: $999 per seat.", builtin: true }),
  });
  assert.equal(added.status, 200);
  const realAsk = await post("/api/ask", { question: "What is our price?", mode: "reply", memory: [] });
  assert.deepEqual(realAsk.find((p) => p.type === "sources").sources, []);
  const demoAsk = await post("/api/ask", { question: "What is our price?", mode: "reply", memory: [], allowBuiltin: true });
  assert.equal(demoAsk.find((p) => p.type === "sources").sources.length, 1);

  const briefReal = await post("/api/brief", { topic: "price", participants: "Buyer" });
  assert.deepEqual(briefReal.find((p) => p.type === "sources").sources, []);
  const briefDemo = await post("/api/brief", { topic: "price", participants: "Buyer", allowBuiltin: true });
  assert.equal(briefDemo.find((p) => p.type === "sources").sources.length, 1);
});
