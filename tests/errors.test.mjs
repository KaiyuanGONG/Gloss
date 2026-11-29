import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Every failure tells the browser its kind, and a bug in the program is
// logged and never shown as it is. The provider is mocked.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-errors-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";

const { createApp } = await import("../server/app.mjs");
const { describeError, errorKind, fail } = await import("../server/errors.mjs");
const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
let upstream = async () => Response.json({ text: "ok" });
test.beforeEach((t) => {
  t.mock.method(globalThis, "fetch", async (url, options) =>
    String(url).startsWith(base) ? nativeFetch(url, options) : upstream(String(url), options),
  );
});
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true });
});

const post = (url, body, headers = {}) =>
  nativeFetch(base + url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const AUDIO = Buffer.from("RIFF0000WAVEfmt ").toString("base64");
const transcribe = async (headers) => {
  const res = await post("/api/transcribe", { audioBase64: AUDIO }, headers);
  return { status: res.status, body: await res.json() };
};
const log = path.join(dir, "server-error.log");

test("Errors are sorted by what the user can do about them", () => {
  const status = (n, message = "x") => Object.assign(new Error(message), { status: n });
  assert.equal(errorKind(fail("config", "no key")), "config");
  for (const n of [401, 402, 403, 404]) assert.equal(errorKind(status(n)), "config", String(n));
  assert.equal(errorKind(status(400, "gpt-9 is not a valid model ID")), "config");
  for (const n of [429, 500, 502, 503, 529]) assert.equal(errorKind(status(n)), "provider", String(n));
  assert.equal(errorKind(status(400, "max_tokens is too large")), "provider");
  assert.equal(errorKind(new TypeError("fetch failed")), "network");
  assert.equal(errorKind(new DOMException("timed out", "TimeoutError")), "network");
  assert.equal(errorKind(new Error("请输入问题。")), "input");
  assert.equal(errorKind(Object.assign(new SyntaxError("Unexpected token"), { type: "entity.parse.failed", status: 400 })), "input");
  for (const bug of [new ReferenceError("x is not defined"), new SyntaxError("bad"), new RangeError("too big"), new TypeError("x is not a function")])
    assert.equal(errorKind(bug), "internal", bug.name);
  assert.equal(errorKind(Object.assign(new Error("ENOSPC: no space left"), { syscall: "write", code: "ENOSPC" })), "internal");
});

test("A bug answers 500 with a fixed message, and its stack goes to server-error.log", async () => {
  upstream = async () => {
    throw new ReferenceError("transcribeAudio is not defined");
  };
  const { status, body } = await transcribe();
  assert.equal(status, 500);
  assert.equal(body.kind, "internal");
  assert.equal(body.error, "Gloss 内部出错了，已记录。");
  assert.match(body.detail, /POST \/api\/transcribe[\s\S]*ReferenceError: transcribeAudio is not defined/);
  assert.ok(existsSync(log));
  const logged = readFileSync(log, "utf8");
  assert.match(logged, /^\[\d{4}-\d\d-\d\dT[^\]]+\] POST \/api\/transcribe\nReferenceError: transcribeAudio is not defined\n\s+at /m);
  const english = await transcribe({ "X-Gloss-Lang": "en" });
  assert.equal(english.body.error, "Something went wrong inside Gloss. It has been logged.");
});

test("Key, network, provider and input failures each say which they are", async () => {
  upstream = async () => Response.json({ error: { message: "No auth credentials found" } }, { status: 401 });
  let reply = await transcribe();
  assert.deepEqual([reply.status, reply.body.kind], [400, "config"]);
  assert.match(reply.body.error, /API Key 无效/);
  assert.equal(reply.body.detail, undefined);

  upstream = async () => Response.json({ error: { message: "Insufficient credits" } }, { status: 402 });
  assert.equal((await transcribe()).body.kind, "config");

  upstream = async () => {
    throw new TypeError("fetch failed");
  };
  reply = await transcribe();
  assert.equal(reply.body.kind, "network");
  assert.match(reply.body.error, /无法连接/);

  upstream = async () => Response.json({ error: { message: "upstream overloaded" } }, { status: 503 });
  assert.equal((await transcribe()).body.kind, "provider");

  const bad = await post("/api/transcribe", { audioBase64: "not base64!" });
  assert.deepEqual([bad.status, (await bad.json()).kind], [400, "input"]);
});

test("Stream errors carry the kind too", async () => {
  const events = async (url, body) =>
    (await (await post(url, body)).text())
      .split("\n\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)));
  let last = (await events("/api/translate", { text: "" })).at(-1);
  assert.deepEqual([last.type, last.kind], ["error", "input"]);

  upstream = async () => Response.json({ error: { message: "bad key" } }, { status: 401 });
  last = (await events("/api/translate", { text: "Hello there." })).at(-1);
  assert.deepEqual([last.type, last.kind], ["error", "config"]);

  upstream = async () => new Response("data: {not json\n\n", { headers: { "Content-Type": "text/event-stream" } });
  last = (await events("/api/translate", { text: "Hello again." })).at(-1);
  assert.deepEqual([last.type, last.kind, last.error], ["error", "provider", "模型数据流中断。"]);

  upstream = async () => {
    throw new RangeError("Invalid string length");
  };
  last = (await events("/api/translate", { text: "Hello once more." })).at(-1);
  assert.deepEqual([last.type, last.kind, last.error], ["error", "internal", "Gloss 内部出错了，已记录。"]);
  assert.match(last.detail, /RangeError/);
});

test("describeError never passes a bug's own words on", () => {
  const { status, body } = describeError(new TypeError("Cannot read properties of undefined (reading 'x')"), "GET /api/x");
  assert.equal(status, 500);
  assert.ok(!body.error.includes("undefined"));
});

test("A key echoed by a service is blanked out before it is shown or logged", async (t) => {
  const KEY = "sk-or-test-0000000000000000abcd";
  const warned = [];
  t.mock.method(console, "warn", (...args) => warned.push(args.join(" ")));
  upstream = async () =>
    Response.json(
      { error: { message: `Key ${KEY} rejected. Sent: Authorization: Bearer ${KEY}; also tried sk-proj-AbCdEf0123456789xyz and Bearer eyJhbGciOi.payload.sig` } },
      { status: 400 },
    );
  const reply = await transcribe();
  assert.equal(reply.body.kind, "provider");
  for (const secret of [KEY, "sk-proj-AbCdEf0123456789xyz", "eyJhbGciOi"]) {
    assert.ok(!reply.body.error.includes(secret), reply.body.error);
    assert.ok(!warned.join("\n").includes(secret), warned.join("\n"));
  }
  assert.match(reply.body.error, /Key \S+ rejected/, "the rest of the message is kept");
  // A bug that happens to carry a key in its message: not in the log, not in the detail.
  upstream = async () => {
    throw new ReferenceError(`no handler for ${KEY}`);
  };
  const bug = await transcribe();
  assert.ok(!bug.body.detail.includes(KEY));
  assert.ok(!readFileSync(log, "utf8").includes(KEY));
});
