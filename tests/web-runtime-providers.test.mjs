import assert from "node:assert/strict";
import test from "node:test";
import { createProviders } from "../src/web-runtime/providers.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";

const gateway = "https://gateway.invalid/v1";

function route(runtime, path, method, data, lang = "en") {
  const url = new URL(path, "https://app.meetgloss.com");
  return runtime.route(new Request(url, {
    method,
    headers: { "Content-Type": "application/json", "X-Gloss-Lang": lang },
    body: data === undefined ? undefined : JSON.stringify(data),
  }), url.pathname);
}

function sse(...packets) {
  const body = packets.map((packet) => `data: ${JSON.stringify(packet)}\n\n`).join("");
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

test("browser redemption accepts a clean gateway root link while retaining the v1 endpoint", async () => {
  const code = "glinv_" + "c".repeat(32);
  const hash = "#invite=" + code;
  const origin = new URL(gateway).origin;
  let calls = 0;
  const runtime = createProviders(createMemoryStorage(), { gateway, fetch: async (url, init) => {
    calls++;
    assert.equal(url, gateway + "/invites/redeem");
    assert.equal(JSON.parse(init.body).code, code);
    return Response.json({
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      defaults: { chat: "text", vision: "vision", stt: "speech" },
    });
  } });
  const redeem = (invitation) => route(runtime, "/api/invites/redeem", "POST", { invitation });
  for (const invalid of ["https://other.invalid/", `${origin}/elsewhere`, `${origin}/?source=other`]) {
    await assert.rejects(() => redeem(invalid + hash), { kind: "config" });
  }
  assert.equal(calls, 0);
  for (const link of [origin + "/", gateway]) {
    const config = await (await redeem(link + hash)).json();
    assert.ok(config.onboarded);
  }
  assert.equal(calls, 2);
});

test("browser invitation retries a lost redemption with the same lease and uses the gateway for status, search, dictation and minutes", async () => {
  const db = createMemoryStorage();
  const code = "glinv_" + "b".repeat(32);
  const grant = {
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    defaults: { chat: "text", vision: "vision", stt: "speech", deep: "minutes" },
    deepChoices: [{ model: "alternate", source: "Mock" }],
    remaining: { requests: 9, webSearches: 2 },
    webSearch: true,
    webSearchProvider: "tavily",
  };
  let token;
  const fetch = async (url, init) => {
    const endpoint = url.slice(gateway.length);
    assert.ok(url.startsWith(gateway + "/"));
    assert.equal(init.redirect, "error");
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (endpoint === "/invites/redeem") {
      assert.equal(body.code, code);
      assert.match(body.token, /^gls_[a-f0-9]{64}$/);
      if (!token) {
        token = body.token;
        throw new TypeError("Failed to fetch");
      }
      assert.equal(body.token, token);
      return Response.json(grant);
    }
    assert.equal(headers.get("Authorization"), "Bearer " + token);
    if (endpoint === "/invites/status") return Response.json(grant);
    if (endpoint === "/search")
      return Response.json({ results: [{ title: "Test", url: "https://example.com/", snippet: "One" }] });
    if (endpoint === "/audio/transcriptions") {
      assert.equal(body.model, "speech");
      assert.deepEqual(body.languages, ["en", "fr"]);
      assert.deepEqual(body.input_audio, { format: "wav", data: btoa("RIFF") });
      return Response.json({ text: "A voice" });
    }
    assert.equal(endpoint, "/chat/completions");
    assert.equal(body.gloss_purpose, "minutes");
    assert.equal(body.model, "minutes");
    assert.equal(body.gloss_output_tokens, 4000);
    assert.equal(body.gloss_effort, "low");
    return sse({ choices: [{ delta: { content: "Trial minutes" }, finish_reason: "stop" }] });
  };
  const first = createProviders(db, { gateway, fetch });
  await assert.rejects(() => route(first, "/api/invites/redeem", "POST", { invitation: code }), { kind: "network" });
  assert.equal((await first.config()).onboarded, false);

  const runtime = createProviders(db, { gateway, fetch });
  const redeemed = await (await route(runtime, "/api/invites/redeem", "POST", { invitation: code })).json();
  assert.ok(redeemed.onboarded);
  assert.equal(redeemed.providers[0].key, "…" + token.slice(-4));
  assert.ok(!JSON.stringify(redeemed).includes(token));
  await route(runtime, "/api/config", "PUT", { inviteDeepModel: "alternate" });
  const usage = await (await route(runtime, `/api/invites/usage?service=${redeemed.created}`)).json();
  assert.deepEqual(usage, grant.remaining);
  assert.equal((await runtime.search("test")).results[0].title, "Test");
  assert.equal((await runtime.transcribe(new Blob(["RIFF"]), { languages: ["en", "fr"] })).text, "A voice");
  assert.deepEqual(await Array.fromAsync(runtime.chat("deep", [{ role: "user", content: "Test" }], { purpose: "minutes", maxTokens: 4000, effort: "low" })), ["Trial minutes"]);
  await assert.rejects(() => route(runtime, "/api/invites/redeem", "POST", { invitation: "https://other.invalid/v1#invite=" + code }), { kind: "config" });
});

test("browser maps terminal invite quota events in successful HTTP streams without relaying private upstream messages", async () => {
  let calls = 0;
  const runtime = createProviders(createMemoryStorage(), { gateway, fetch: async url => {
    if (url.endsWith("/invites/redeem")) return Response.json({
      expiresAt: "2099-01-01T00:00:00Z", defaults: { chat: "text", vision: "vision", stt: "speech" },
    });
    calls++;
    return sse({ error: { code: "INVITE_QUOTA_EXHAUSTED", message: "private detail" } });
  } });
  const response = await route(runtime, "/api/invites/redeem", "POST", { invitation: "glinv_" + "b".repeat(32) });
  assert.ok(response.ok);
  for (const lang of ["zh", "en"]) {
    await assert.rejects(() => Array.fromAsync(runtime.chat("translate", [{ role: "user", content: "Test" }], { lang })), {
      kind: "config", code: "INVITE_QUOTA_EXHAUSTED",
      message: lang === "zh" ? "这份邀请的试用额度已用完。" : "This invitation's trial quota has been used up.",
    });
  }
  assert.equal(calls, 2);
});

test("browser direct GPT-6 Sol requests carry reasoning effort, completion budget and no sampling values", async () => {
  const calls = [];
  const runtime = createProviders(createMemoryStorage(), { gateway, fetch: async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return sse({ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] });
  } });
  await route(runtime, "/api/providers", "POST", {
    kind: "openai", preset: "openai", baseUrl: "https://api.openai.com/v1",
    name: "OpenAI", key: "browser-fixture", defaults: { chat: "gpt-6.2-sol" },
  });
  for (const effort of ["none", "medium"]) {
    await Array.fromAsync(runtime.chat("deep", [{ role: "user", content: "Test" }], { maxTokens: 400, effort }));
  }
  assert.deepEqual(calls.map(body => [body.reasoning_effort, body.max_completion_tokens]), [["low", 2448], ["medium", 4496]]);
  assert.ok(calls.every(body => !("temperature" in body || "max_tokens" in body)));
});

test("a new OpenRouter account uses Sol for deep answers and preserves mandatory reasoning in the browser", async () => {
  const calls = [];
  const runtime = createProviders(createMemoryStorage(), { gateway, fetch: async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return sse({ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] });
  } });
  await route(runtime, "/api/providers", "POST", {
    kind: "openrouter", preset: "openrouter", baseUrl: "https://openrouter.ai/api/v1",
    name: "OpenRouter", key: "browser-fixture", defaults: { chat: "google/gemini-3.5-flash-lite" },
  });
  for (const effort of ["none", "medium"])
    await Array.fromAsync(runtime.chat("deep", [{ role: "user", content: "Test" }], { maxTokens: 400, effort }));
  assert.deepEqual(calls.map(body => [body.model, body.reasoning.effort, body.max_tokens]), [
    ["openai/gpt-6.2-sol", "low", 2448], ["openai/gpt-6.2-sol", "medium", 4496],
  ]);
  assert.ok(calls.every(body => !("temperature" in body || "max_completion_tokens" in body)));
});

test("an existing browser lease learns a rotated direct deep model with no expiry change", async () => {
  const old = {
    profile: "direct", expiresAt: new Date(Date.now() + 60_000).toISOString(),
    defaults: { chat: "chat", vision: "vision", stt: "speech", deep: "old" },
    sources: { deep: "Anthropic" }, deepChoices: [{ model: "old", source: "Anthropic" }],
  };
  const rotated = {
    ...old, defaults: { ...old.defaults, deep: "gpt-6.2-sol" }, sources: { deep: "OpenAI" },
    deepChoices: [{ model: "gpt-6.2-sol", source: "OpenAI" }, { model: "gpt-6.3-astra", source: "OpenAI" }],
  };
  const db = createMemoryStorage();
  const fetch = async url => Response.json(url.endsWith("/redeem") ? old : rotated);
  const runtime = createProviders(db, { gateway, fetch });
  const lease = await (await route(runtime, "/api/invites/redeem", "POST", { invitation: "glinv_" + "c".repeat(32) })).json();
  await route(runtime, "/api/config", "PUT", { inviteDeepModel: "old" });
  const refresh = () => route(runtime, "/api/invites/usage?service=" + lease.created);
  await refresh();
  const after = await createProviders(db, { gateway, fetch }).config();
  assert.equal(after.resolved.deep.model, "gpt-6.2-sol");
  assert.equal(after.providers[0].invite.sources.deep, "OpenAI");
  assert.equal(after.inviteDeepModel, "");
  assert.equal(after.resolved.answer.model, "chat");
  await route(runtime, "/api/config", "PUT", { inviteDeepModel: "gpt-6.3-astra" });
  await refresh();
  assert.equal((await runtime.config()).resolved.deep.model, "gpt-6.3-astra");
});

test("browser BYOK uses Anthropic headers and image streaming, reports CORS failures and respects privacy changes", async () => {
  const key = "test-provider-key";
  const calls = [];
  let blocked = false;
  const fetch = async (url, init) => {
    calls.push(url);
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    const headers = new Headers(init.headers);
    assert.equal(headers.get("x-api-key"), key);
    assert.equal(headers.get("anthropic-dangerous-direct-browser-access"), "true");
    assert.equal(init.mode, "cors");
    assert.equal(init.credentials, "omit");
    if (blocked) throw new TypeError("Failed to fetch");
    const body = JSON.parse(init.body);
    assert.deepEqual(body.messages[0].content[0], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QQ==" } });
    return sse({ type: "message_start", message: { usage: { input_tokens: 4 } } },
      { type: "content_block_delta", delta: { type: "text_delta", text: "Image" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" });
  };
  const runtime = createProviders(createMemoryStorage(), { gateway, fetch });
  await route(runtime, "/api/config", "PUT", { screenMode: "image" });
  const config = await (await route(runtime, "/api/providers", "POST", {
    kind: "anthropic", baseUrl: "", name: "Claude", key, defaults: { chat: "claude-3", vision: "claude-3" },
  })).json();
  assert.equal(config.providers[0].key, "…-key");
  assert.ok(!JSON.stringify(config).includes(key));
  const messages = [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,QQ==" } }] }];
  const ref = config.resolved.screen.ref;
  let usage;
  const opts = { expectedRef: ref, expectedScreenMode: "image", onUsage(value) { usage = value; } };
  assert.deepEqual(await Array.fromAsync(runtime.chat("screen", messages, opts)), ["Image"]);
  assert.deepEqual(usage, { input: 4, output: 1, cached: 0 });

  blocked = true;
  await assert.rejects(() => Array.fromAsync(runtime.chat("screen", messages, { lang: "en" })),
    { kind: "network", message: /CORS.*OpenRouter.*desktop/ });
  await assert.rejects(() => Array.fromAsync(runtime.chat("screen", messages, { lang: "zh" })),
    { kind: "network", message: /跨域访问（CORS）.*OpenRouter.*桌面/ });

  const before = calls.length;
  await route(runtime, "/api/config", "PUT", { screenMode: "local" });
  await assert.rejects(() => Array.fromAsync(runtime.chat("screen", messages, opts)), { kind: "config" });
  await route(runtime, "/api/config", "PUT", { privacy: true });
  await assert.rejects(() => Array.fromAsync(runtime.chat("screen", messages, { model: ref })), { kind: "config" });
  assert.equal(calls.length, before);
});

test("browser OpenRouter check rejects empty keys and invalid /key responses even when /models is public", async () => {
  const seen = [];
  const runtime = createProviders(createMemoryStorage(), {
    gateway,
    fetch: async (url, init) => {
      seen.push({ url: String(url), auth: new Headers(init.headers).get("Authorization") });
      if (String(url).endsWith("/key")) {
        return new Headers(init.headers).get("Authorization") === "Bearer sk-or-valid-0000"
          ? Response.json({ data: { limit_remaining: 5 } })
          : Response.json({ error: { message: "Invalid key" } }, { status: 401 });
      }
      if (String(url).includes("output_modalities=transcription")) {
        return Response.json({ data: [{ id: "nvidia/parakeet-tdt-0.6b-v3", architecture: { output_modalities: ["text"] } }] });
      }
      return Response.json({ data: [{ id: "google/gemini-3.5-flash-lite", architecture: { output_modalities: ["text"] } }] });
    },
  });
  const check = (body) => route(runtime, "/api/providers/check", "POST", {
    preset: "openrouter", kind: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", ...body,
  }).then((r) => r.json());
  const empty = await check({});
  assert.deepEqual([empty.ok, empty.code], [false, "auth"]);
  assert.equal(seen.length, 0);
  const invalid = await check({ key: "sk-or-invalid-0000" });
  assert.deepEqual([invalid.ok, invalid.code], [false, "auth"]);
  const valid = await check({ key: "sk-or-valid-0000" });
  assert.equal(valid.ok, true);
  assert.equal(valid.models, 2);
  assert.deepEqual(valid.lists.chat, ["google/gemini-3.5-flash-lite"]);
  assert.deepEqual(valid.lists.stt, ["nvidia/parakeet-tdt-0.6b-v3"]);
});

test("browser chat uses stall-based timeouts: retries silent first-token stall, fails mid-stream stalls, and aborts on privacy mode", async () => {
  const encoder = new TextEncoder();
  const frame = (packet) => encoder.encode(`data: ${JSON.stringify(packet)}\n\n`);
  const hang = (_url, init) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });
  const makeStream = (pieces, { stall = false } = {}) => (_url, init) => new Response(new ReadableStream({
    start(controller) {
      for (const piece of pieces) controller.enqueue(frame({ choices: [{ delta: { content: piece } }] }));
      if (!stall) {
        controller.enqueue(frame({ choices: [{ finish_reason: "stop" }] }));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } else {
        init.signal?.addEventListener("abort", () => controller.error(init.signal.reason), { once: true });
      }
    },
  }), { headers: { "Content-Type": "text/event-stream" } });

  async function setupRuntime(handler) {
    const runtime = createProviders(createMemoryStorage(), { gateway, fetch: handler });
    await route(runtime, "/api/providers", "POST", {
      kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1", name: "OpenRouter",
      key: "sk-or-valid-0000", defaults: { chat: "google/gemini-3.5-flash-lite" },
    });
    return runtime;
  }

  // 1) Omitted effort treats request as fastest-effort: retries once when first token stalls.
  let calls = 0;
  const r1 = await setupRuntime((url, init) => ++calls === 1 ? hang(url, init) : makeStream(["Bonjour", " !"])(url, init));
  const out1 = await Array.fromAsync(r1.chat("translate", [{ role: "user", content: "hi" }], { firstTokenMs: 40 }));
  assert.equal(calls, 2);
  assert.equal(out1.join(""), "Bonjour !");

  // 2) First-token stall twice fails with STALL_FIRST and bilingual message.
  calls = 0;
  const r2 = await setupRuntime((url, init) => { calls++; return hang(url, init); });
  await assert.rejects(() => Array.fromAsync(r2.chat("answer", [{ role: "user", content: "hi" }], { firstTokenMs: 40, lang: "zh" })),
    { code: "STALL_FIRST", message: /25 秒内没有开始回答/ });
  assert.equal(calls, 2);
  await assert.rejects(() => Array.fromAsync(r2.chat("answer", [{ role: "user", content: "hi" }], { firstTokenMs: 40, lang: "en" })),
    { code: "STALL_FIRST", message: /did not start answering within 25 seconds/ });

  // 3) Mid-stream stall fails without retry with STALL_GAP and bilingual message.
  calls = 0;
  const r3 = await setupRuntime((url, init) => { calls++; return makeStream(["Part one"], { stall: true })(url, init); });
  await assert.rejects(() => Array.fromAsync(r3.chat("answer", [{ role: "user", content: "hi" }], { firstTokenMs: 40, stallMs: 50, lang: "zh" })),
    { code: "STALL_GAP", message: /回答到一半停住了/ });
  assert.equal(calls, 1);
  await assert.rejects(() => Array.fromAsync(r3.chat("answer", [{ role: "user", content: "hi" }], { firstTokenMs: 40, stallMs: 50, lang: "en" })),
    { code: "STALL_GAP", message: /stopped partway through/ });

  // 4) Slow steady stream completes within per-chunk stall window.
  const r4 = await setupRuntime(() => new Response(new ReadableStream({
    async start(controller) {
      for (const piece of ["Un", " deux", " trois."]) {
        await new Promise((r) => setTimeout(r, 25));
        controller.enqueue(frame({ choices: [{ delta: { content: piece } }] }));
      }
      controller.enqueue(frame({ choices: [{ finish_reason: "stop" }] }));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } }));
  const out4 = await Array.fromAsync(r4.chat("answer", [{ role: "user", content: "hi" }], { firstTokenMs: 60, stallMs: 60 }));
  assert.equal(out4.join(""), "Un deux trois.");

  // 5) Turning on privacy mode while waiting aborts immediately with no cloud retry.
  calls = 0;
  const r5 = await setupRuntime((url, init) => { calls++; return hang(url, init); });
  const pending = Array.fromAsync(r5.chat("answer", [{ role: "user", content: "hi" }], { firstTokenMs: 5000 }));
  await new Promise((r) => setTimeout(r, 20));
  await route(r5, "/api/config", "PUT", { privacy: true });
  await assert.rejects(() => pending, { name: "AbortError" });
  assert.equal(calls, 1);

  // 6) Trial gateway INVITE_*_QUOTA_EXHAUSTED maps to kind="config" with specific bilingual message (no false retry).
  calls = 0;
  const r6 = await setupRuntime(() => {
    calls++;
    return Response.json({ error: { message: "Invitation request limit reached.", code: "INVITE_SPEECH_QUOTA_EXHAUSTED" } }, { status: 429 });
  });
  await assert.rejects(() => Array.fromAsync(r6.chat("answer", [{ role: "user", content: "hi" }], { lang: "zh" })),
    { kind: "config", code: "INVITE_SPEECH_QUOTA_EXHAUSTED", message: "这份邀请的听写额度已用完。" });
  assert.equal(calls, 1, "config-kind quota exhaustion must not trigger stall/provider retry");
  await assert.rejects(() => Array.fromAsync(r6.chat("answer", [{ role: "user", content: "hi" }], { lang: "en" })),
    { kind: "config", code: "INVITE_SPEECH_QUOTA_EXHAUSTED", message: "This invitation's transcription quota has been used up." });
});
