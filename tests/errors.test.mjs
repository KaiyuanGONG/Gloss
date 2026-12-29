import test from "node:test";
import { listenSafe } from "./fixtures/loopback.mjs";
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
const server = await listenSafe(app);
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
  assert.deepEqual([reply.status, reply.body.kind], [401, "config"]);
  assert.match(reply.body.error, /API Key 无效/);
  assert.equal(reply.body.detail, undefined);

  upstream = async () => Response.json({ error: { message: "Insufficient credits" } }, { status: 402 });
  reply = await transcribe();
  assert.deepEqual([reply.status, reply.body.kind], [402, "config"]);

  upstream = async () => {
    throw new TypeError("fetch failed");
  };
  reply = await transcribe();
  assert.equal(reply.body.kind, "network");
  assert.match(reply.body.error, /无法连接/);

  upstream = async () => Response.json({ error: { message: "upstream overloaded" } }, { status: 503 });
  reply = await transcribe();
  assert.deepEqual([reply.status, reply.body.kind], [503, "provider"]);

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

test("OpenRouter reports distinct budget failures without echoing upstream details or retrying", async () => {
  for (const [status, metadata, detail, expected] of [
    [402, { limit_source: "openrouter_key_limit" }, "", /API Key 已达到用量上限/],
    [403, { limit_source: "openrouter_workspace_budget" }, "", /工作区预算已达到上限/],
    [402, { reason: "weight_exceeds_budget", limit_source: "openrouter_credits" }, "", /预估费用超过/],
    [402, undefined, "This request requires more credits, or fewer max_tokens.", /预估费用超过/],
    [402, { limit_source: "openrouter_credits" }, "", /账户余额无法覆盖/],
    [402, undefined, "", /拒绝了这次请求（402）/],
  ]) {
    let attempts = 0;
    upstream = async () => {
      attempts++;
      return Response.json({ error: {
        message: detail + " private upstream detail",
        metadata: metadata && { ...metadata, remedy_hint: "private upstream detail" },
      } }, { status, headers: { "Retry-After": "0" } });
    };
    const reply = await transcribe();
    assert.equal(reply.body.kind, "config");
    assert.match(reply.body.error, expected);
    assert.doesNotMatch(JSON.stringify(reply.body), /private upstream detail/);
    assert.equal(attempts, 1);
  }
});

test("invited chat reports provider access and billing separately from an invalid or expired invitation in both languages", async () => {
  const { chatStream } = await import("../server/openrouter.mjs");
  const { englishBody } = await import("../server/messages.mjs");
  const provider = { id: "gloss-invite", baseUrl: "https://gateway.example/v1", key: "test", inviteExpiresAt: "2099-01-01" };
  for (const [status, error, kind, zh, en] of [
    [403, { code: "INVITE_UPSTREAM_ACCESS", message: "private detail" }, "provider", /模型服务拒绝/, /model service denied/i],
    [401, { message: "The meeting model is unavailable." }, "provider", /模型服务拒绝/, /model service denied/i],
    [402, { code: "INVITE_UPSTREAM_BILLING", message: "private detail" }, "provider", /计费/, /billing/i],
    [402, { message: "The meeting model is unavailable." }, "provider", /计费/, /billing/i],
    [401, { message: "Unknown invitation token." }, "config", /重新兑换/, /redeem/i],
    [403, { message: "This invitation has expired or was revoked." }, "config", /到期.*撤销/, /expired or was revoked/i],
    [429, { code: "INVITE_ANSWER_QUOTA_EXHAUSTED" }, "config", /问答额度已用完/, /answer/i],
  ]) {
    upstream = async () => Response.json({ error }, { status });
    await assert.rejects(() => chatStream({ provider, model: "test", user: "Hello" }), failure => {
      assert.equal(failure.kind, kind);
      assert.match(failure.message, zh);
      assert.match(englishBody({ error: failure.message }).error, en);
      assert.doesNotMatch(failure.message, /private detail/);
      return true;
    });
  }
});

test("a quota event inside a 200 invitation stream stays terminal and private", async () => {
  const { chatStream } = await import("../server/openrouter.mjs");
  const provider = { id: "gloss-invite", baseUrl: "https://gateway.example/v1", key: "test", inviteExpiresAt: "2099-01-01" };
  let calls = 0;
  upstream = async () => {
    calls++;
    return new Response('data: {"error":{"code":"INVITE_QUOTA_EXHAUSTED","message":"private detail"}}\n\n',
      { headers: { "Content-Type": "text/event-stream" } });
  };
  await assert.rejects(() => chatStream({ provider, model: "test", user: "Hello" }), failure => {
    assert.equal(failure.kind, "config");
    const { body } = describeError(failure);
    assert.equal(body.code, "INVITE_QUOTA_EXHAUSTED");
    assert.match(body.error, /试用额度已用完/);
    assert.doesNotMatch(JSON.stringify(body), /private detail/);
    return true;
  });
  assert.equal(calls, 1);
});

test("Only a brief, confirmed OpenRouter budget wait is retried in speech and chat", async () => {
  const busy = (seconds) => Response.json({
    error: { metadata: { limit_source: "openrouter_in_flight_budget" } },
  }, { status: 402, headers: seconds === undefined ? {} : { "Retry-After": String(seconds) } });
  let attempts = 0;
  upstream = async () => ++attempts === 1 ? busy(0) : Response.json({ text: "Recovered speech" });
  const speech = await transcribe();
  assert.equal(speech.body.text, "Recovered speech");
  assert.equal(attempts, 2);

  attempts = 0;
  upstream = async () => ++attempts === 1 ? busy(0) : new Response(
    'data: {"choices":[{"delta":{"content":"翻译成功。"}}]}\n\ndata: [DONE]\n\n',
    { headers: { "Content-Type": "text/event-stream" } },
  );
  const chat = await post("/api/translate", { text: "Please translate this sentence." });
  assert.match(await chat.text(), /"type":"done"/);
  assert.equal(attempts, 2);

  for (const seconds of [undefined, 60]) {
    attempts = 0;
    upstream = async () => { attempts++; return busy(seconds); };
    const reply = await transcribe({ "X-Gloss-Lang": "en" });
    assert.equal(reply.body.kind, "provider");
    assert.match(reply.body.error, seconds === undefined
      ? /temporary budget for active requests is full/ : /Try again in 60 seconds/);
    assert.equal(attempts, 1);
  }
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
