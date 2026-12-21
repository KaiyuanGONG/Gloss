import test from "node:test";
import assert from "node:assert/strict";
import { listenSafe } from "./fixtures/loopback.mjs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";
import { openAdminAuth } from "../server/invite-admin-auth.mjs";
import { openInviteStore, INVITE_MS, MAINLAND_INVITE_BUDGET_MICROS } from "../server/invite-store.mjs";
import { createInviteGateway, defaultInviteModels } from "../server/invite-gateway.mjs";

const clientToken = () => "gls_" + randomBytes(32).toString("hex");

test("direct legacy and translation requests use an available chat target and retain only safe failure fields", async t => {
  const store = openInviteStore(":memory:");
  const models = { chat: "gemini::primary,openrouter::example/backup", translate: "openai::translator",
    vision: "gemini::primary,openrouter::example/backup", stt: "openai::gpt-transcribe" };
  const token = clientToken();
  store.redeem(store.issue("test", "direct", { models, limits: { requests: 100, answers: 10, deepAnswers: 2, speechMinutes: 10, webSearches: 1 } }).code, token, { directEnabled: true });
  const calls = [], logs = [], privateText = "confidential canary from this meeting";
  let blocked = false;
  const gateway = await listenSafe(createInviteGateway({
    store, upstreamKey: "fixture", upstreams: { openai: { key: "fixture" }, gemini: { key: "fixture" } },
    directModels: models, logUpstreamError: line => logs.push(JSON.parse(line)),
    upstreamFetch: async (url, init) => {
      const { model } = JSON.parse(init.body);
      calls.push(model);
      if (blocked) return Response.json({ error: { type: privateText, code: "content_policy_violation",
        message: privateText, param: privateText } }, { status: 400 });
      if (model === "translator") return Response.json({ error: { type: "invalid_request_error", code: "unsupported_parameter",
        param: "temperature", message: privateText } }, { status: 422 });
      if (model === "primary") return Response.json([{ error: { status: "FAILED_PRECONDITION", code: 400,
        message: "User location is not supported for the API use." } }], { status: 400 });
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
    },
  }));
  t.after(async () => { gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve)); store.close(); });
  const send = async (model, purpose) => fetch("http://127.0.0.1:" + gateway.address().port + "/v1/chat/completions", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ model, gloss_purpose: purpose, max_tokens: 120, messages: [{ role: "user", content: privateText }] }),
  });
  for (const [model, purpose, expected] of [["primary", undefined, ["primary", "example/backup"]],
    ["translator", "translate", ["translator", "primary", "example/backup"]]]) {
    calls.length = 0;
    const r = await send(model, purpose);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /"content":"ok"/);
    assert.deepEqual(calls, expected);
  }
  assert.equal(logs.find(e => e.status === 422).code, "unsupported_parameter");
  assert.equal(logs.find(e => e.status === 400).reason, "provider_region_unavailable");
  blocked = true;
  calls.length = 0;
  const denied = await send("translator", "translate");
  assert.equal(denied.status, 400);
  assert.deepEqual(calls, ["translator"]);
  assert.ok(!(await denied.text()).includes(privateText));
  assert.ok(!JSON.stringify(logs).includes(privateText));
});

test("Only Google's official chat endpoint refusal uses the invitation's next model", async t => {
  const canary = "private meeting detail";
  const googlePage = `<!DOCTYPE html><html lang=en><meta charset=utf-8>
    <title>Error 403 (Forbidden)!!1</title>
    <style>body{background:url(//www.google.com/images/errors/robot.png) no-repeat}</style>
    <p><b>403.</b> <ins>That’s an error.</ins>
    <p>Your client does not have permission to get URL <code>/v1beta/openai/chat/completions</code> from this server.
    <ins>That’s all we know.</ins></html>`;
  const html = body => new Response(body, { status: 403, headers: { "Content-Type": "text/html; charset=UTF-8" } });
  const denied = code => Response.json({
    error: { status: "PERMISSION_DENIED", code, message: canary },
  }, { status: 403 });
  const cases = [
    { name: "official Google endpoint", error: () => html(googlePage), expectBackup: true },
    { name: "API permission denied", error: () => denied(403) },
    { name: "content rejected", error: () => denied("content_policy_violation") },
    { name: "unrecognized HTML", error: () => html("<title>Forbidden</title>" + canary) },
    { name: "unrelated Google endpoint", error: () => html(googlePage.replace("/v1beta/openai/chat/completions", "/admin")) },
    { name: "custom Gemini host", baseUrl: "https://proxy.example.test/v1beta/openai", error: () => html(googlePage) },
    { name: "different provider", provider: "openai", error: () => html(googlePage) },
  ];
  for (const { name, error, expectBackup = false, provider = "gemini", baseUrl } of cases) {
    await t.test(name, async t => {
      const store = openInviteStore(":memory:");
      const chat = provider + "::primary,openrouter::example/backup";
      const models = { chat, vision: chat, stt: "openai::gpt-transcribe" };
      const token = clientToken();
      store.redeem(store.issue("test", "direct").code, token, { directEnabled: true });
      const calls = [], logs = [];
      const gateway = await listenSafe(createInviteGateway({
        store, upstreamKey: "fixture", directModels: models,
        upstreams: { openai: { key: "fixture" }, gemini: { key: "fixture", baseUrl } },
        logUpstreamError: line => logs.push(JSON.parse(line)),
        upstreamFetch: async (url, init) => {
          const { model } = JSON.parse(init.body);
          calls.push(model);
          return model === "primary" ? error() : new Response("data: [DONE]\n\n");
        },
      }));
      t.after(async () => { gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve)); store.close(); });
      const response = await fetch("http://127.0.0.1:" + gateway.address().port + "/v1/chat/completions", {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "primary", max_tokens: 120, messages: [{ role: "user", content: canary }] }),
      });
      if (expectBackup) {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("X-Gloss-Upstream"), "openrouter");
        assert.equal(await response.text(), "data: [DONE]\n\n");
        assert.deepEqual(calls, ["primary", "example/backup"]);
      } else {
        assert.equal(response.status, 403);
        assert.deepEqual((await response.json()).error, {
          message: "The meeting model is unavailable.", code: "INVITE_UPSTREAM_ACCESS",
        });
        assert.deepEqual(calls, ["primary"]);
      }
      assert.equal(logs.length, 1);
      assert.equal(logs[0].status, 403);
      assert.ok(!JSON.stringify(logs).includes(canary));
      assert.ok(!JSON.stringify(logs).includes("<title>"));
    });
  }
});

test("Gemini IPv4 pilot keeps invitation routing and backoff isolated", async t => {
  const chat = "gemini::primary,openrouter::example/backup";
  const models = { chat, vision: chat, stt: "openai::gpt-transcribe" };
  const denied = () => new Response(`<title>Error 403 (Forbidden)!!1</title>
    <img src="//www.google.com/images/errors/robot.png">
    Your client does not have permission to get URL <code>/v1beta/openai/chat/completions</code> from this server.`,
  { status: 403, headers: { "Content-Type": "text/html; charset=UTF-8" } });
  const complete = () => new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  for (const [name, baseUrl] of [["official Google origin", undefined], ["custom Gemini origin", "https://proxy.example.test/v1beta/openai"]]) {
    await t.test(name, async t => {
      const store = openInviteStore(":memory:");
      const pilot = store.issue("pilot", "direct");
      const ordinary = store.issue("ordinary", "direct");
      const pilotToken = clientToken(), ordinaryToken = clientToken();
      store.redeem(pilot.code, pilotToken, { directEnabled: true });
      store.redeem(ordinary.code, ordinaryToken, { directEnabled: true });
      const calls = [];
      let pilotUnavailable = false;
      const gateway = await listenSafe(createInviteGateway({
        store, upstreamKey: "fixture", directModels: models,
        upstreams: { openai: { key: "fixture" }, gemini: { key: "fixture", baseUrl } },
        logUpstreamError: () => {},
        geminiIpv4InviteIds: [pilot.id],
        geminiIpv4Fetch: async (url, init) => {
          calls.push(["ipv4", new URL(url).hostname, JSON.parse(init.body).model]);
          return pilotUnavailable ? denied() : complete();
        },
        upstreamFetch: async (url, init) => {
          const { model } = JSON.parse(init.body);
          calls.push(["default", new URL(url).hostname, model]);
          return !baseUrl && model === "primary" ? denied() : complete();
        },
      }));
      t.after(async () => { gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve)); store.close(); });
      const send = async (token, provider, expected) => {
        calls.length = 0;
        const response = await fetch(`http://127.0.0.1:${gateway.address().port}/v1/chat/completions`, {
          method: "POST",
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ model: "primary", max_tokens: 120, messages: [{ role: "user", content: "test" }] }),
        });
        assert.equal(response.status, 200);
        assert.match(await response.text(), /data: \[DONE\]/);
        assert.equal(response.headers.get("X-Gloss-Upstream"), provider);
        assert.deepEqual(calls, expected);
      };
      if (baseUrl) {
        await send(pilotToken, "gemini", [["default", "proxy.example.test", "primary"]]);
        return;
      }
      const normalGemini = ["default", "generativelanguage.googleapis.com", "primary"];
      const pilotGemini = ["ipv4", "generativelanguage.googleapis.com", "primary"];
      const backup = ["default", "openrouter.ai", "example/backup"];
      await send(ordinaryToken, "openrouter", [normalGemini, backup]);
      await send(pilotToken, "gemini", [pilotGemini]);
      await send(ordinaryToken, "openrouter", [backup]);
      pilotUnavailable = true;
      await send(pilotToken, "openrouter", [pilotGemini, backup]);
      await send(pilotToken, "openrouter", [backup]);
    });
  }
});

const speechClip = () => ({
  model: defaultInviteModels.stt,
  input_audio: { format: "wav", data: Buffer.from(encodeWav(new Float32Array(400), 16_000)).toString("base64") },
});

test("the web app can redeem and call the trial API across origins", async t => {
  const store = openInviteStore(":memory:");
  const origin = "https://app.meetgloss.com";
  const localhost = "http://localhost:5173";
  const stream = 'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const gateway = await listenSafe(createInviteGateway({
    store, upstreamKey: "fixture", webOrigins: ` ${origin}, ${localhost} `,
    upstreamFetch: async url => url.endsWith("/audio/transcriptions")
      ? Response.json({ text: "Bonjour." }) : new Response(stream),
  }));
  t.after(async () => { gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve)); store.close(); });
  const base = `http://127.0.0.1:${gateway.address().port}/v1/`;
  const token = clientToken();
  const headers = { Origin: origin, Authorization: "Bearer " + token, "X-Gloss-Lang": "en" };
  const preflight = (route, method, requestOrigin = origin) => fetch(base + route, {
    method: "OPTIONS",
    headers: {
      Origin: requestOrigin, "Access-Control-Request-Method": method,
      "Access-Control-Request-Headers": "authorization,content-type,x-gloss-lang",
    },
  });
  const send = (route, body) => fetch(base + route, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const routes = {
    "invites/redeem": "POST", "invites/status": "GET", "models": "GET",
    "search": "POST", "chat/completions": "POST", "audio/transcriptions": "POST",
  };
  for (const [route, method] of Object.entries(routes)) {
    const response = await preflight(route, method);
    assert.equal(response.status, 204, route);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin, route);
    assert.equal(response.headers.get("Access-Control-Allow-Methods"), "GET, POST, OPTIONS", route);
    assert.equal(response.headers.get("Access-Control-Allow-Headers"), "Authorization, Content-Type, X-Gloss-Lang", route);
    assert.equal(response.headers.get("Vary"), "Origin", route);
  }
  assert.equal((await preflight("models", "GET", localhost)).headers.get("Access-Control-Allow-Origin"), localhost);

  function assertCors(response) {
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
    assert.equal(response.headers.get("Access-Control-Expose-Headers"),
      "X-Gloss-Trial-Remaining, X-Gloss-Model, X-Gloss-Upstream, Server-Timing");
    assert.equal(response.headers.get("Vary"), "Origin");
  }
  const redemption = await send("invites/redeem", { code: store.issue().code, token });
  assert.equal(redemption.status, 200);
  assertCors(redemption);
  assert.equal((await redemption.json()).defaults.chat, defaultInviteModels.chat);
  for (const route of ["invites/status", "models?output_modalities=transcription"]) {
    const response = await fetch(base + route, { headers });
    assert.equal(response.status, 200, route);
    assertCors(response);
    await response.json();
  }
  const chat = await send("chat/completions", {
    model: defaultInviteModels.chat, max_tokens: 32, messages: [{ role: "user", content: "Bonjour." }],
  });
  assert.equal(chat.status, 200);
  assert.match(chat.headers.get("Content-Type"), /^text\/event-stream/);
  assertCors(chat);
  assert.equal(chat.headers.get("X-Gloss-Model"), defaultInviteModels.chat);
  assert.equal(chat.headers.get("X-Gloss-Upstream"), "openrouter");
  assert.ok(chat.headers.get("X-Gloss-Trial-Remaining"));
  assert.match(chat.headers.get("Server-Timing"), /upstream;dur=/);
  assert.equal(await chat.text(), stream);
  const speech = await send("audio/transcriptions", speechClip());
  assert.equal(speech.status, 200);
  assertCors(speech);
  assert.deepEqual(await speech.json(), { text: "Bonjour." });
  const unauthenticated = await fetch(base + "models", { headers: { Origin: origin } });
  assert.equal(unauthenticated.status, 401);
  assertCors(unauthenticated);
  await unauthenticated.json();

  function assertNoCors(response) {
    assert.deepEqual([...response.headers.keys()].filter(name => name.startsWith("access-control-")), []);
  }
  for (const other of [`${origin}.example.org`, `${origin}:444`, "http://app.meetgloss.com", "null"]) {
    assertNoCors(await preflight("models", "GET", other));
    const response = await fetch(base + "models", { headers: { ...headers, Origin: other } });
    assert.equal(response.status, 200);
    assertNoCors(response);
    await response.json();
  }
  const desktop = await fetch(base + "models", { headers: { Authorization: headers.Authorization } });
  assert.equal(desktop.status, 200);
  assertNoCors(desktop);
  await desktop.json();
  const admin = await preflight("admin", "GET");
  assertNoCors(admin);
  await admin.text();
});

test("the trial web origin allowlist accepts only exact HTTPS or HTTP loopback origins", () => {
  const store = openInviteStore(":memory:");
  try {
    for (const webOrigins of ["*", "null", "http://app.meetgloss.com", "https://app.meetgloss.com/",
      "https://app.meetgloss.com/v1", "https://app.meetgloss.com?x=1", "https://app.meetgloss.com#invite=code",
      "https://test@app.meetgloss.com"]) {
      assert.throws(() => createInviteGateway({ store, upstreamKey: "fixture", webOrigins }), /GLOSS_INVITE_WEB_ORIGINS/);
    }
  } finally { store.close(); }
});

test("Only the mainland Qwen gateway disables default Flash thinking and forwards selected reasoning efforts", async (t) => {
  const store = openInviteStore(":memory:");
  const flash = "qwen/qwen3.6-flash", plus = "qwen/qwen3.6-plus";
  const mainland = clientToken(), ordinary = clientToken();
  store.redeem(store.issue("Qwen", "mainland").code, mainland, { mainlandEnabled: true });
  store.redeem(store.issue("Ordinary").code, ordinary);
  const bodies = [];
  const gateway = await listenSafe(createInviteGateway({
    store, mainlandEnabled: true, upstreamKey: "fixture", models: { ...defaultInviteModels, chat: flash },
    upstreamFetch: async (target, options) => {
      if (target.endsWith("/endpoints")) return Response.json({ data: { endpoints: [{
        tag: "alibaba", pricing: { prompt: "0.00000025", completion: "0.000001" },
      }] } });
      bodies.push(JSON.parse(options.body));
      return new Response('data: {"choices":[{"delta":{"content":"A short answer."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  }));
  t.after(async () => { gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve)); store.close(); });
  const base = `http://127.0.0.1:${gateway.address().port}/v1/`;
  const models = async token => (await (await fetch(base + "models", { headers: { Authorization: "Bearer " + token } })).json()).data;
  for (const model of (await models(mainland)).filter(item => [flash, plus].includes(item.id))) {
    assert.ok(model.supported_parameters.includes("reasoning"));
    assert.deepEqual(model.reasoning, { mandatory: false, supported_efforts: ["none", "low", "medium", "high"] });
  }
  assert.equal((await models(ordinary)).find(({ id }) => id === flash).reasoning, undefined);
  const send = async (token, model, reasoning, maxTokens = 900) => {
    const response = await fetch(base + "chat/completions", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ model, reasoning, gloss_purpose: model === plus ? "deep" : "answer",
        messages: [{ role: "user", content: "Answer from these sources." }], max_tokens: maxTokens }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /"finish_reason":"stop"/);
    return bodies.at(-1);
  };
  for (const reasoning of [undefined, { enabled: false }, { effort: "none", exclude: true }]) {
    const body = await send(mainland, flash, reasoning);
    assert.deepEqual(body.reasoning, { effort: "none" });
    assert.equal(body.max_tokens, 900);
    assert.deepEqual(body.provider, { only: ["alibaba"], allow_fallbacks: false, max_price: { prompt: 0.25, completion: 1 } },
      "the existing price and provider restrictions survive");
  }
  for (const effort of ["low", "medium", "high"]) {
    const body = await send(mainland, plus, { effort, arbitrary: "unused" });
    assert.deepEqual(body.reasoning, { effort, exclude: true });
  }
  assert.deepEqual((await send(mainland, flash, { effort: "low" }, 6700)).reasoning, { effort: "low", exclude: true });
  assert.equal(bodies.at(-1).max_tokens, 4096, "explicit thinking still respects the gateway's maximum");
  assert.equal((await send(mainland, plus)).reasoning, undefined, "a legacy deep request keeps its provider default");
  assert.equal((await send(ordinary, flash)).reasoning, undefined, "the same model outside mainland retains normal routing");
});

test("mainland invitations keep Qwen routing isolated and reserve model spend before forwarding", async () => {
  const store = openInviteStore(":memory:");
  const token = clientToken();
  const issued = store.issue("mainland pilot", "mainland");
  assert.throws(() => store.redeem(issued.code, token), { status: 503 });
  store.redeem(issued.code, token, { mainlandEnabled: true });
  const calls = [];
  const gateway = await listenSafe(createInviteGateway({
    store, upstreamKey: "test-router", mainlandEnabled: true,
    upstreamFetch: async (target, options) => {
      if (target.includes("/models/")) {
        const speech = target.includes("qwen3-asr");
        return Response.json({ data: { endpoints: [{
          tag: speech ? "deepinfra/us" : "alibaba",
          pricing: { prompt: speech ? "0.00000333" : "0.000000325", completion: speech ? "0" : "0.00000195" },
        }] } });
      }
      calls.push(JSON.parse(options.body));
      return target.endsWith("/audio/transcriptions")
        ? Response.json({ text: "Good morning." }) : new Response("data: [DONE]\n\n");
    },
  }));
  const base = "http://127.0.0.1:" + gateway.address().port + "/v1/";
  const send = (route, body) => fetch(base + route, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = { model: "qwen/qwen3.6-flash", messages: [{ role: "user", content: "Bonjour." }], max_tokens: 32, reasoning: { enabled: false } };
  try {
    assert.equal((await send("chat/completions", { ...text, model: defaultInviteModels.chat })).status, 400);
    assert.deepEqual(await (await send("audio/transcriptions", speechClip())).json(), { text: "Good morning." });
    assert.equal(await (await send("chat/completions", text)).text(), "data: [DONE]\n\n");
    assert.equal(calls[0].model, "qwen/qwen3-asr-0.6b");
    assert.deepEqual(calls[1].provider.only, ["alibaba"]);
    assert.equal(calls[1].provider.allow_fallbacks, false);
    assert.deepEqual(calls[1].reasoning, { effort: "none" });
    store.reserve(token, MAINLAND_INVITE_BUDGET_MICROS - 800).release();
    const denied = await send("chat/completions", { ...text, messages: [{ role: "user", content: "test ".repeat(600) }] });
    assert.equal(denied.status, 429);
    assert.equal((await denied.json()).error.code, "INVITE_QUOTA_EXHAUSTED");
    assert.equal(calls.length, 2);
  } finally {
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    store.close();
  }
});

test("Qwen requests from separate invites wait in the same speech queue", { timeout: 5000 }, async () => {
  const store = openInviteStore(":memory:");
  const tokens = [clientToken(), clientToken()];
  for (const token of tokens) store.redeem(store.issue().code, token);
  const firstStarted = Promise.withResolvers();
  const secondQueued = Promise.withResolvers();
  const release = Promise.withResolvers();
  const reserve = store.reserve;
  store.reserve = token => {
    const grant = reserve(token);
    if (token === tokens[1]) secondQueued.resolve();
    return grant;
  };
  let speechCalls = 0;
  const gateway = await listenSafe(createInviteGateway({
    store, upstreamKey: "test-operator-placeholder",
    upstreamFetch: async url => {
      if (url.endsWith("/chat/completions")) return new Response("data: [DONE]\n\n");
      if (++speechCalls === 1) {
        firstStarted.resolve();
        await release.promise;
      }
      return Response.json({ text: "Ready" });
    },
  }));
  const send = (token, route, body) => fetch("http://127.0.0.1:" + gateway.address().port + "/v1/" + route, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  try {
    const first = send(tokens[0], "audio/transcriptions", speechClip());
    await firstStarted.promise;
    const second = send(tokens[1], "audio/transcriptions", speechClip());
    await secondQueued.promise;
    const chat = await send(tokens[0], "chat/completions", {
      model: defaultInviteModels.chat, max_tokens: 10, messages: [{ role: "user", content: "Meeting test" }],
    });
    assert.equal(await chat.text(), "data: [DONE]\n\n");
    assert.equal(speechCalls, 1);
    release.resolve();
    assert.deepEqual(await Promise.all([first, second].map(async res => (await res).json())), [
      { text: "Ready" }, { text: "Ready" },
    ]);
    assert.equal(speechCalls, 2);
  } finally {
    release.resolve();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    store.close();
  }
});

test("The invite gateway retries a short confirmed budget hold and reports a long hold without forwarding private details", async () => {
  const store = openInviteStore(":memory:");
  const token = clientToken();
  store.redeem(store.issue().code, token);
  let calls = 0, after = "0", limitSource = "openrouter_in_flight_budget";
  const gateway = await listenSafe(createInviteGateway({
    store, upstreamKey: "test-operator-placeholder",
    upstreamFetch: async () => {
      if (++calls === 2 && after === "0") return Response.json({ text: "Recovered" });
      return Response.json({ error: {
        message: "private meeting detail", metadata: { limit_source: limitSource, raw: "private meeting detail" },
      } }, { status: 402, headers: { "Retry-After": after } });
    },
  }));
  const send = () => fetch("http://127.0.0.1:" + gateway.address().port + "/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(speechClip()),
  });
  try {
    assert.deepEqual(await (await send()).json(), { text: "Recovered" });
    assert.equal(calls, 2);
    after = "120";
    const long = await send();
    assert.equal(long.status, 402);
    assert.equal(long.headers.get("Retry-After"), "120");
    assert.deepEqual(await long.json(), { error: {
      message: "The meeting model is unavailable.", code: "OPENROUTER_IN_FLIGHT_BUDGET", retryAfterSeconds: 120,
    } });
    assert.equal(calls, 3);
    after = "0";
    limitSource = "openrouter_credits";
    const credit = await send();
    assert.equal(credit.status, 402);
    assert.deepEqual(await credit.json(), {
      error: { message: "The meeting model is unavailable.", code: "INVITE_UPSTREAM_BILLING" },
    });
    assert.equal(calls, 4);
  } finally {
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    store.close();
  }
});

test("An invitation with backup speech stops a stalled primary before sending the same WAV to its backup", { timeout: 8000 }, async () => {
  const store = openInviteStore(":memory:");
  const token = clientToken();
  store.redeem(store.issue().code, token);
  const clip = { ...speechClip(), language: "zh" };
  const calls = [];
  const upstreamLogs = [];
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreamKey: "router-test",
    upstreams: { openai: { key: "openai-test" } },
    models: { ...defaultInviteModels, stt: "openai::gpt-transcribe,openrouter::" + clip.model },
    logUpstreamError: line => upstreamLogs.push(JSON.parse(line)),
    upstreamFetch: async (url, options) => {
      if (new URL(url).hostname === "api.openai.com") {
        calls.push("primary");
        assert.deepEqual(options.body.getAll("languages[]"), ["zh"]);
        assert.equal(options.body.has("language"), false);
        assert.deepEqual(Buffer.from(await options.body.get("file").arrayBuffer()), Buffer.from(clip.input_audio.data, "base64"));
        return new Promise((_, reject) => {
          options.signal.addEventListener("abort", () => {
            calls.push("aborted");
            reject(options.signal.reason);
          }, { once: true });
        });
      }
      assert.deepEqual(calls, ["primary", "aborted"]);
      calls.push("backup");
      assert.deepEqual(JSON.parse(options.body), { ...clip, temperature: 0 });
      return Response.json({ text: "Complete caption" });
    },
  }));
  try {
    const response = await fetch("http://127.0.0.1:" + gateway.address().port + "/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ ...clip, model: "gpt-transcribe" }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Gloss-Upstream"), "openrouter");
    assert.match(response.headers.get("Server-Timing"), /^vps;dur=\d+(?:\.\d+)?, queue;dur=\d+(?:\.\d+)?, upstream;dur=\d+(?:\.\d+)?$/);
    assert.deepEqual(await response.json(), { text: "Complete caption" });
    assert.deepEqual(calls, ["primary", "aborted", "backup"]);
    assert.deepEqual(upstreamLogs.map(({ provider, model, status, reason }) => ({ provider, model, status, reason })), [
      { provider: "openai", model: "gpt-transcribe", status: 0, reason: "primary_timeout" },
    ]);
  } finally {
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    store.close();
  }
});

test("The operator CLI can issue a shareable invitation and revoke it while the gateway is running", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-invite-operator-"));
  const file = path.join(dir, "access.sqlite");
  const store = openInviteStore(file);
  const script = fileURLToPath(new URL("../scripts/invite-gateway.mjs", import.meta.url));
  const cli = (publicLinkUrl, ...args) => execFileSync(process.execPath, ["--experimental-sqlite", script, ...args], {
    encoding: "utf8", env: {
      GLOSS_INVITE_DB: file,
      GLOSS_INVITE_GATEWAY: "https://meet.example.org/v1",
      ...(publicLinkUrl && { GLOSS_INVITE_PUBLIC_LINK_URL: publicLinkUrl }),
    },
  });
  try {
    for (const [publicLinkUrl, expected] of [
      [undefined, "https://meet.example.org/v1"],
      ["https://try.meetgloss.test", "https://try.meetgloss.test/"],
      ["https://try.meetgloss.test/v1", "https://try.meetgloss.test/v1"],
    ]) {
      const issued = JSON.parse(cli(publicLinkUrl, "issue"));
      assert.equal(issued.invitation, expected + "#invite=" + issued.code);
      const token = clientToken();
      store.redeem(issued.code, token);
      cli(publicLinkUrl, "revoke", issued.id);
      assert.throws(() => store.authorize(token), { status: 403 });
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Desktop redemption uses one service and one activation for root and legacy invitation links", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-invite-redeem-"));
  const store = openInviteStore(":memory:");
  const server = await listenSafe(createInviteGateway({ store, upstreamKey: "test" }));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const { code } = store.issue();
  const redeem = async (invitePath) => {
    const link = origin + invitePath + "#invite=" + code;
    const run = `
      import { redeemInvite } from "./server/redeem-invite.mjs";
      console.log(await redeemInvite(process.argv[1]));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", run, link], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: { ...process.env, GLOSS_DATA_DIR: dir },
    });
    return stdout.trim();
  };
  const serviceId = await redeem("/");
  const [first] = store.listInvites().items;
  assert.equal(first.status, "active");
  assert.equal(Date.parse(first.expiresAt) - Date.parse(first.activatedAt), INVITE_MS);
  for (const invitePath of ["/v1", "/v1/"]) assert.equal(await redeem(invitePath), serviceId);
  assert.deepEqual(store.listInvites().items, [first]);
  const settings = JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8"));
  assert.deepEqual(settings.providers.filter(p => p.inviteExpiresAt).map(({ id, baseUrl }) => ({ id, baseUrl })), [
    { id: serviceId, baseUrl: origin + "/v1" },
  ]);
});

test("An invitation keeps its first deadline across restarts, accepts another client, and revokes both", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-invitations-"));
  const file = path.join(dir, "access.sqlite");
  let at = Date.now();
  const open = () => openInviteStore(file, { now: () => at });
  let gateway = open();
  const operator = open();
  try {
    const { id, code } = operator.issue();
    const token = clientToken();
    at += INVITE_MS + 10_000; // invitation age before first use is irrelevant
    const expires = at + INVITE_MS;
    assert.equal(gateway.redeem(code, token), new Date(expires).toISOString());
    gateway.close();
    gateway = open();
    at += 5_000;
    assert.equal(gateway.redeem(code, token), new Date(expires).toISOString());
    const sameCode = clientToken();
    assert.equal(gateway.redeem(code, sameCode), new Date(expires).toISOString());
    assert.throws(() => gateway.redeem(operator.issue().code, sameCode), { status: 409 });
    assert.equal(gateway.authorize(token).expiresAt, expires);
    operator.revoke(id);
    assert.throws(() => gateway.authorize(token), { status: 403 });
    assert.throws(() => gateway.authorize(sameCode), { status: 403 });
    assert.throws(() => gateway.redeem(code, token), { status: 403 });

    const next = operator.issue();
    const second = clientToken();
    gateway.redeem(next.code, second);
    at += INVITE_MS - 1;
    assert.ok(gateway.authorize(second));
    at++;
    assert.throws(() => gateway.reserve(second), { status: 403 });
    assert.throws(() => gateway.redeem(next.code, second), { status: 403 });
  } finally {
    operator.close();
    gateway.close();
    rmSync(dir, { force: true, recursive: true });
  }
});

test("Usage reservations share a persistent per-invitation lifetime limit across minute windows", () => {
  let at = Date.UTC(2026, 10, 30, 23, 59, 59);
  const store = openInviteStore(":memory:", { now: () => at, perMinute: 1, totalRequests: 2 });
  try {
    const token = clientToken();
    store.redeem(store.issue().code, token);
    store.reserve(token);
    assert.throws(() => store.reserve(token), { status: 429, code: "INVITE_RATE_LIMITED", retryAfter: "1" });
    at += 60_000;
    store.reserve(token);
    at += 60_000;
    assert.throws(() => store.reserve(token), { status: 429 });
    const other = clientToken();
    store.redeem(store.issue().code, other);
    store.reserve(other);
  } finally { store.close(); }
});

test("Two clients share role quotas, and only the advertised deep-answer choices can override the default", async (t) => {
  const store = openInviteStore(":memory:");
  const directModels = { ...defaultInviteModels, deep: "openai::gpt-default-deep" };
  const deepChoices = ["openai::gpt-choice-deep"];
  const issued = store.issue("Shared trial", "direct", { models: directModels, deepChoices,
    limits: { requests: 9, speechMinutes: 1, answers: 1, deepAnswers: 1 } });
  const tokens = [clientToken(), clientToken()];
  const calls = [];
  const gateway = await listenSafe(createInviteGateway({ store, upstreamKey: "router-fixture", upstreams: { openai: "direct-fixture" }, directModels, directDeepChoices: deepChoices,
    upstreamFetch: async (url, options) => {
      calls.push(JSON.parse(options.body).model);
      return url.endsWith("/audio/transcriptions") ? Response.json({ text: "Speech" }) : new Response("data: [DONE]\n\n");
    },
  }));
  t.after(async () => { await new Promise((resolve) => gateway.close(resolve)); store.close(); });
  const base = "http://127.0.0.1:" + gateway.address().port + "/v1";
  const post = (route, body, token) => fetch(base + route, { method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) });
  const first = await (await post("/invites/redeem", { code: issued.code, token: tokens[0] })).json();
  assert.deepEqual(first.deepChoices.map(({ model }) => model), ["gpt-default-deep", "gpt-choice-deep"]);
  const send = (purpose, model, client = 0) => post("/chat/completions", { gloss_purpose: purpose, model,
    messages: [{ role: "user", content: "Can we start?" }], max_tokens: 32 }, tokens[client]);
  const checkError = async (response, status, code) => {
    assert.equal(response.status, status);
    if (code) assert.equal((await response.json()).error.code, code);
  };
  assert.equal(await (await send("answer", first.defaults.chat)).text(), "data: [DONE]\n\n");
  const second = await (await post("/invites/redeem", { code: issued.code, token: tokens[1] })).json();
  assert.equal(second.expiresAt, first.expiresAt);
  assert.equal(second.remaining.answers, 0);
  await checkError(await send("answer", first.defaults.chat, 1), 429, "INVITE_ANSWER_QUOTA_EXHAUSTED");
  await checkError(await send("answer", "gpt-choice-deep", 1), 400);
  await checkError(await send("deep", "gpt-unapproved", 1), 400);
  assert.equal(await (await send("translate", first.defaults.chat, 1)).text(), "data: [DONE]\n\n");
  assert.equal(await (await send("deep", "gpt-choice-deep", 1)).text(), "data: [DONE]\n\n");
  await checkError(await send("deep", "gpt-default-deep"), 429, "INVITE_DEEP_QUOTA_EXHAUSTED");
  await checkError(await send("minutes", "gpt-choice-deep"), 400);
  assert.equal(await (await send("minutes", "gpt-default-deep")).text(), "data: [DONE]\n\n");
  const speech = await post("/audio/transcriptions", speechClip(), tokens[1]);
  assert.deepEqual(await speech.json(), { text: "Speech" });
  assert.deepEqual(store.remaining(tokens[0]), { requests: 4, speechMs: 59_975, answers: 0, deepAnswers: 0 });
  assert.deepEqual(calls, [first.defaults.chat, first.defaults.chat, "gpt-choice-deep", "gpt-default-deep", first.defaults.stt]);
});

test("Separate gateways enforce the same concurrency limit and recover abandoned slots after a restart", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-invite-limits-"));
  const file = path.join(dir, "access.sqlite");
  let at = Date.now();
  const options = { now: () => at, maxActive: 1 };
  const first = openInviteStore(file, options);
  const second = openInviteStore(file, options);
  try {
    const token = clientToken();
    first.redeem(first.issue().code, token);
    const running = first.reserve(token);
    assert.throws(() => second.reserve(token), { status: 429 });
    running.release();
    const abandoned = second.reserve(token);
    at += abandoned.timeoutMs;
    first.reserve(token).release();
  } finally {
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A redeemed invitation lists its models and uses meeting chat and short WAV transcription", async () => {
  const store = openInviteStore(":memory:");
  const calls = [];
  const upstreamKey = "test-operator-placeholder";
  const app = createInviteGateway({ store, upstreamKey, upstreamFetch: async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, authorization: options.headers.Authorization, body });
    if (url.endsWith("/audio/transcriptions")) return Response.json({ text: "The meeting starts now." });
    return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n');
  } });
  const server = await listenSafe(app);
  const base = "http://127.0.0.1:" + server.address().port + "/v1";
  const token = clientToken();
  const post = (route, body, auth = true) => fetch(base + route, {
    method: "POST", headers: {
      "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer " + token } : {}),
    }, body: JSON.stringify(body),
  });
  const headers = { Authorization: "Bearer " + token };
  try {
    const invite = store.issue();
    assert.equal((await fetch(base + "/models")).status, 401);
    const attempts = await Promise.all([token, clientToken()].map((candidate) =>
      post("/invites/redeem", { code: invite.code, token: candidate }, false)));
    assert.deepEqual(attempts.map((res) => res.status), [200, 200]);
    const redemptions = await Promise.all(attempts.map((res) => res.json()));
    assert.equal(redemptions[0].expiresAt, redemptions[1].expiresAt);
    const active = store.issue();
    const activeToken = clientToken();
    const activated = await post("/invites/redeem", { code: active.code, token: activeToken }, false);
    assert.equal(activated.status, 200);
    const details = await activated.json();
    assert.deepEqual(Object.keys(details).sort(), ["deepChoices", "defaults", "expiresAt", "profile", "remaining", "sources", "speech", "webSearch", "webSearchProvider"]);
    assert.deepEqual(details.speech, { provider: "openrouter", mode: "chunked" });
    assert.deepEqual(details.defaults, defaultInviteModels);
    headers.Authorization = "Bearer " + activeToken;
    const send = (route, body) => fetch(base + route, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const models = await (await fetch(base + "/models?output_modalities=transcription", { headers })).json();
    assert.deepEqual(models.data.map((m) => m.id), [details.defaults.stt]);
    const chat = { model: details.defaults.chat, messages: [{ role: "user", content: "Summarize this meeting." }], max_tokens: 900 };
    assert.equal((await send("/chat/completions", { ...chat, model: "other/model" })).status, 400);
    const reply = await send("/chat/completions", { ...chat, temperature: 0,
      response_format: { type: "json_object" }, reasoning: { enabled: false } });
    assert.equal(reply.status, 200);
    assert.match(await reply.text(), /data: \[DONE\]/);
    assert.deepEqual(calls[0].body.messages, chat.messages);
    assert.deepEqual(calls[0].body.response_format, { type: "json_object" });
    assert.equal(calls[0].body.temperature, 0);
    assert.deepEqual(calls[0].body.reasoning, { enabled: false });
    assert.equal(calls[0].authorization, "Bearer " + upstreamKey);
    assert.equal(calls[0].url, "https://openrouter.ai/api/v1/chat/completions");
    const wav = Buffer.from(encodeWav(new Float32Array(16_000), 16_000)).toString("base64");
    const speech = await send("/audio/transcriptions", {
      model: details.defaults.stt, language: "en", input_audio: { data: wav, format: "wav" },
    });
    assert.equal(speech.status, 200);
    assert.deepEqual(await speech.json(), { text: "The meeting starts now." });
    assert.equal((await send("/embeddings", {})).status, 404);
    store.revoke(active.id);
    const revoked = await send("/chat/completions", chat);
    assert.equal(revoked.status, 403);
    assert.deepEqual((await revoked.json()).error, { message: "This invitation has expired or was revoked." });
    assert.equal(calls.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});

test("Stopping a meeting stream closes the upstream HTTP connection; an oversized response closes cleanly", { timeout: 12_000 }, async () => {
  let notifyStopped;
  const stopped = new Promise((resolve) => { notifyStopped = resolve; });
  let large = false;
  const upstream = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (large) return res.end(Buffer.alloc(4 * 1024 * 1024 + 1, 97));
    res.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n');
    res.once("close", notifyStopped);
  });
  await listenSafe(upstream);
  const store = openInviteStore(":memory:", { maxActive: 1 });
  const token = clientToken();
  store.redeem(store.issue().code, token);
  const gateway = await listenSafe(createInviteGateway({
    store, upstreamKey: "test-operator-placeholder",
    upstreamFetch: (_url, init) => fetch("http://127.0.0.1:" + upstream.address().port, init),
  }));
  const send = (signal) => fetch("http://127.0.0.1:" + gateway.address().port + "/v1/chat/completions", {
    method: "POST", signal,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ model: defaultInviteModels.chat, max_tokens: 256, messages: [{ role: "user", content: "Hello" }] }),
  });
  try {
    const controller = new AbortController();
    const response = await send(controller.signal);
    const { value } = await response.body.getReader().read();
    assert.match(new TextDecoder().decode(value), /hello/);
    controller.abort();
    await stopped;
    large = true;
    await assert.rejects(async () => { const next = await send(); await next.arrayBuffer(); });
  } finally {
    upstream.closeAllConnections();
    gateway.closeAllConnections();
    await Promise.all([upstream, gateway].map((server) => new Promise((resolve) => server.close(resolve))));
    store.close();
  }
});

test("An official-mix code has its own model catalog and reports the upstream that served a fallback", async () => {
  const store = openInviteStore(":memory:");
  const ordinary = store.issue();
  const mixed = store.issue("official trial", "direct");
  let routerBody, anthropicBody;
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreamKey: "router-test",
    upstreams: { gemini: { key: "gemini-test" }, anthropic: { key: "anthropic-test" } },
    directModels: {
      chat: "gemini::gemini-3.5-flash-lite,openrouter::google/gemini-3.5-flash-lite",
      deep: "anthropic::claude-sonnet-5-5",
    },
    upstreamFetch: async (url, init) => {
      const host = new URL(url).hostname;
      if (host === "api.anthropic.com") {
        anthropicBody = JSON.parse(init.body);
        return new Response('data: {"type":"message_stop"}\n\n', { headers: { "Content-Type": "text/event-stream" } });
      }
      if (host !== "openrouter.ai") return Response.json({}, { status: 429 });
      routerBody = JSON.parse(init.body);
      return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    },
  }));
  const base = "http://127.0.0.1:" + gateway.address().port + "/v1";
  const redeem = (code, token) => fetch(base + "/invites/redeem", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, token }),
  });
  const chat = (token, model) => fetch(base + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ model, max_tokens: 16, temperature: 0, reasoning: { enabled: false }, messages: [{ role: "user", content: "Hi" }] }),
  });
  try {
    const ordinaryToken = clientToken();
    const mixedToken = clientToken();
    assert.deepEqual((await (await redeem(ordinary.code, ordinaryToken)).json()).defaults, defaultInviteModels);
    const mixedModel = (await (await redeem(mixed.code, mixedToken)).json()).defaults.chat;
    assert.equal(mixedModel, "gemini-3.5-flash-lite");
    assert.equal((await chat(ordinaryToken, mixedModel)).status, 400);
    const fallback = await chat(mixedToken, mixedModel);
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers.get("X-Gloss-Upstream"), "openrouter");
    assert.equal(fallback.headers.get("X-Gloss-Model"), "google/gemini-3.5-flash-lite");
    assert.deepEqual(routerBody.reasoning, { effort: "low", exclude: true });
    assert.equal(routerBody.temperature, undefined);
    await fallback.text();
    const deep = await chat(mixedToken, "claude-sonnet-5-5");
    assert.equal(deep.status, 200);
    assert.equal(deep.headers.get("X-Gloss-Upstream"), "anthropic");
    assert.equal(anthropicBody.model, "claude-sonnet-5-5");
    assert.equal(anthropicBody.temperature, undefined);
    await deep.text();
  } finally {
    await new Promise(resolve => gateway.close(resolve));
    store.close();
  }
});

test("Multi-upstream pool routes OpenAI multipart STT concurrently, Gemini chat without thinking, Anthropic vision SSE, and falls back on 429", { timeout: 8000 }, async () => {
  const store = openInviteStore(":memory:");
  const firstSpeech = Promise.withResolvers();
  const secondSpeech = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  let sttCalls = 0;
  const recorded = [];
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreams: {
      openai: { key: "sk-openai-pool" },
      gemini: { key: "AIza-gemini-pool" },
      anthropic: { key: "sk-ant-pool" },
    },
    models: {
      stt: "openai::gpt-4o-mini-transcribe",
      translate: "gemini::gemini-2.5-flash-lite",
      chat: "gemini::gemini-2.5-flash,openai::gpt-4.1-mini",
      vision: "anthropic::claude-sonnet-4-5",
      deep: "anthropic::claude-sonnet-4-5",
    },
    upstreamFetch: async (url, init) => {
      recorded.push({ url: String(url), headers: init.headers, body: init.body });
      if (String(url).endsWith("/audio/transcriptions")) {
        const call = ++sttCalls;
        if (call === 1) {
          firstSpeech.resolve();
          await releaseFirst.promise;
          return Response.json({ text: "First clip." });
        }
        secondSpeech.resolve();
        return Response.json({ text: "Second clip." });
      }
      if (String(url).includes("generativelanguage.googleapis.com")) {
        const body = JSON.parse(init.body);
        if (body.model === "gemini-2.5-flash") {
          return Response.json({ error: { message: "rate limited" } }, { status: 429 });
        }
        return new Response('data: {"choices":[{"delta":{"content":"译文"}}]}\n\ndata: [DONE]\n\n', {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (String(url).startsWith("https://api.openai.com/v1/chat/completions")) {
        return new Response('data: {"choices":[{"delta":{"content":"Fallback reply"}}]}\n\ndata: [DONE]\n\n', {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (String(url).startsWith("https://api.anthropic.com/v1/messages")) {
        const sse = [
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Slide summary"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ].join("");
        return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
      }
      throw new Error("Unexpected URL: " + url);
    },
  }));
  const base = "http://127.0.0.1:" + gateway.address().port + "/v1";
  const token = clientToken();
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  try {

    const redeemed = await (await fetch(base + "/invites/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: store.issue().code, token }),
    })).json();
    assert.deepEqual(redeemed.defaults, {
      chat: "gemini-2.5-flash",
      vision: "claude-sonnet-4-5",
      stt: "gpt-4o-mini-transcribe",
      translate: "gemini-2.5-flash-lite",
      deep: "claude-sonnet-4-5",
    });

    const catalog = await (await fetch(base + "/models", { headers })).json();
    assert.deepEqual(catalog.data.map((m) => m.id), ["gemini-2.5-flash", "claude-sonnet-4-5", "gemini-2.5-flash-lite"]);

    // OpenAI STT runs concurrently (second speech starts before first releases).
    const wav = Buffer.from(encodeWav(new Float32Array(16_000), 16_000)).toString("base64");
    const s1 = fetch(base + "/audio/transcriptions", {
      method: "POST", headers, body: JSON.stringify({ model: "gpt-4o-mini-transcribe", language: "en", input_audio: { data: wav, format: "wav" } }),
    });
    await firstSpeech.promise;
    const s2 = fetch(base + "/audio/transcriptions", {
      method: "POST", headers, body: JSON.stringify({ model: "gpt-4o-mini-transcribe", language: "en", input_audio: { data: wav, format: "wav" } }),
    });
    await secondSpeech.promise;
    releaseFirst.resolve();
    assert.deepEqual(await Promise.all([s1, s2].map((p) => p.then((r) => r.json()))), [
      { text: "First clip." },
      { text: "Second clip." },
    ]);
    const sttReq = recorded.find((c) => c.url.endsWith("/audio/transcriptions"));
    assert.equal(sttReq.headers.Authorization, "Bearer sk-openai-pool");
    assert.ok(sttReq.body instanceof FormData);
    assert.equal(sttReq.body.get("model"), "gpt-4o-mini-transcribe");
    assert.equal(sttReq.body.get("language"), "en");

    // Gemini translate sends reasoning_effort: "none".
    const trRes = await fetch(base + "/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "gemini-2.5-flash-lite",
        max_tokens: 120,
        reasoning: { enabled: false },
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    assert.match(await trRes.text(), /"content":"译文"/);
    const trReq = JSON.parse(recorded.find((c) => c.url.includes("generativelanguage.googleapis.com") && JSON.parse(c.body).model === "gemini-2.5-flash-lite").body);
    assert.equal(trReq.reasoning_effort, "none");

    // Gemini 429 automatically falls back to OpenAI gpt-4.1-mini.
    const chatRes = await fetch(base + "/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "gemini-2.5-flash", max_tokens: 200, messages: [{ role: "user", content: "Hi" }] }),
    });
    assert.match(await chatRes.text(), /"content":"Fallback reply"/);

    // Anthropic vision translates base64 image + system prompt and converts SSE to OpenAI chunks + [DONE].
    const visRes = await fetch(base + "/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "claude-sonnet-4-5",
        max_tokens: 300,
        temperature: 0,
        messages: [
          { role: "system", content: "Summarize slide." },
          { role: "user", content: [
            { type: "text", text: "Explain" },
            { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
          ] },
        ],
      }),
    });
    const visText = await visRes.text();
    assert.match(visText, /"content":"Slide summary"/);
    assert.match(visText, /"finish_reason":"stop"/);
    assert.match(visText, /data: \[DONE\]/);
    const antReq = recorded.find((c) => c.url.startsWith("https://api.anthropic.com/v1/messages"));
    assert.equal(antReq.headers["x-api-key"], "sk-ant-pool");
    const antBody = JSON.parse(antReq.body);
    assert.equal(antBody.system, "Summarize slide.");
    assert.deepEqual(antBody.messages[0].content[1], {
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "AAAA" },
    });
  } finally {
    releaseFirst.resolve();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
    store.close();
  }
});

test("Invite gateway startup rejects missing provider keys or unsupported STT providers", () => {
  const store = openInviteStore(":memory:");
  try {
    assert.throws(() => createInviteGateway({ store, upstreams: {} }), /upstream API key/);
    assert.throws(
      () => createInviteGateway({ store, upstreams: { anthropic: { key: "k" } }, models: { chat: "anthropic::claude-sonnet-4-5", vision: "anthropic::claude-sonnet-4-5", stt: "anthropic::claude-sonnet-4-5" } }),
      /does not support speech transcription/,
    );
    assert.throws(
      () => createInviteGateway({ store, upstreams: { openai: { key: "k" } }, models: { chat: "anthropic::claude-sonnet-4-5", vision: "openai::gpt-4.1-mini", stt: "openai::whisper-1" } }),
      /API key for anthropic/,
    );
    assert.throws(
      () => createInviteGateway({
        store,
        upstreams: { openai: { key: "k1" }, anthropic: { key: "k2" } },
        models: {
          chat: "openai::shared-model,anthropic::shared-model",
          vision: "anthropic::shared-model",
          stt: "openai::whisper-1",
        },
      }),
      /Conflicting fallback chains/,
    );
  } finally {
    store.close();
  }
});

test("Invite gateway falls back on 504, maps Anthropic context overflow to length, and holds Qwen lock until body completes", { timeout: 8000 }, async () => {
  const store = openInviteStore(":memory:");
  const t1 = clientToken(), t2 = clientToken();
  for (const tk of [t1, t2]) store.redeem(store.issue().code, tk);
  const bodyStarted = Promise.withResolvers();
  const allowBodyEnd = Promise.withResolvers();
  let sttCalls = 0;
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreams: {
      openrouter: { key: "sk-or" },
      anthropic: { key: "sk-ant" },
    },
    models: {
      chat: "openrouter::google/gemini-2.5-flash-lite,anthropic::claude-haiku-4-5",
      vision: "openrouter::google/gemini-2.5-flash-lite,anthropic::claude-haiku-4-5",
      stt: defaultInviteModels.stt,
    },
    upstreamFetch: async (url) => {
      if (String(url).includes("openrouter.ai/api/v1/chat/completions")) {
        return new Response("gateway timeout", { status: 504 });
      }
      if (String(url).includes("api.anthropic.com/v1/messages")) {
        const sse = [
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Cut"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"model_context_window_exceeded"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ].join("");
        return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
      }
      if (String(url).endsWith("/audio/transcriptions")) {
        const call = ++sttCalls;
        if (call === 1) {
          // Headers arrive immediately, but body stays open until allowBodyEnd resolves.
          const stream = new ReadableStream({
            async start(controller) {
              bodyStarted.resolve();
              await allowBodyEnd.promise;
              controller.enqueue(new TextEncoder().encode(JSON.stringify({ text: "First body done" })));
              controller.close();
            },
          });
          return new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return Response.json({ text: "Second body done" });
      }
      throw new Error("Unexpected URL: " + url);
    },
  }));
  const base = "http://127.0.0.1:" + gateway.address().port + "/v1";
  try {
    const chat = await (await fetch(base + "/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + t1, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "google/gemini-2.5-flash-lite", max_tokens: 100, messages: [{ role: "user", content: "Hi" }] }),
    })).text();
    assert.match(chat, /"content":"Cut"/);
    assert.match(chat, /"finish_reason":"length"/);

    const s1 = fetch(base + "/audio/transcriptions", {
      method: "POST", headers: { Authorization: "Bearer " + t1, "Content-Type": "application/json" }, body: JSON.stringify(speechClip()),
    });
    await bodyStarted.promise;
    const s2 = fetch(base + "/audio/transcriptions", {
      method: "POST", headers: { Authorization: "Bearer " + t2, "Content-Type": "application/json" }, body: JSON.stringify(speechClip()),
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(sttCalls, 1, "second Qwen request must wait until first response body completes");
    allowBodyEnd.resolve();
    assert.deepEqual(await Promise.all([s1, s2].map((p) => p.then((r) => r.json()))), [
      { text: "First body done" },
      { text: "Second body done" },
    ]);
  } finally {
    allowBodyEnd.resolve();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
    store.close();
  }
});

test("Invite gateway releases body-read slot before upstream finishes and maps gpt-5.1 to reasoning_effort none", { timeout: 8000 }, async () => {
  const store = openInviteStore(":memory:", { maxActive: 8, perMinute: 120, totalRequests: 100 });
  const token = clientToken();
  store.redeem(store.issue().code, token);
  const bodies = [];
  const allArrived = Promise.withResolvers();
  const releaseAll = Promise.withResolvers();
  let inUpstream = 0;
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreams: { openai: { key: "sk-openai-pool" } },
    models: { chat: "openai::gpt-5.1", vision: "openai::gpt-5.1", stt: "openai::gpt-4o-mini-transcribe" },
    upstreamFetch: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (++inUpstream === 7) allArrived.resolve();
      await releaseAll.promise;
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  }));
  const base = "http://127.0.0.1:" + gateway.address().port + "/v1";
  try {
    const reqs = Array.from({ length: 7 }, () =>
      fetch(base + "/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.1", max_tokens: 120, reasoning: { enabled: false }, messages: [{ role: "user", content: "Hi" }] }),
      }),
    );
    await allArrived.promise;
    releaseAll.resolve();
    const responses = await Promise.all(reqs);
    assert.ok(responses.every((r) => r.status === 200), "all 7 concurrent streams succeed when body-read slot releases early");
    for (const r of responses) assert.match(await r.text(), /"content":"ok"/);
    assert.equal(bodies[0].reasoning_effort, "none");
    assert.equal(bodies[0].max_completion_tokens, 120);
  } finally {
    releaseAll.resolve();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
    store.close();
  }
});

test("Direct Gemini 3.x uses minimal reasoning_effort, defaults to IPv4 for all invitations when allowlist is empty, and retries generic 400 INVALID_ARGUMENT before fallback", async (t) => {
  const store = openInviteStore(":memory:");
  const tokenA = clientToken(), tokenB = clientToken();
  const models = {
    chat: "gemini::gemini-3.5-flash-lite,openrouter::google/gemini-3.5-flash-lite",
    vision: "gemini::gemini-3.5-flash-lite,openrouter::google/gemini-3.5-flash-lite",
    stt: "openai::gpt-4o-mini-transcribe",
  };
  store.redeem(store.issue("user-a", "direct", { models, limits: { requests: 50, answers: 20 } }).code, tokenA, { directEnabled: true });
  store.redeem(store.issue("user-b", "direct", { models, limits: { requests: 50, answers: 20 } }).code, tokenB, { directEnabled: true });

  const calls = [];
  let mode = "ok-on-minimal";
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreamKey: "sk-router-pool",
    upstreams: { openai: { key: "sk-openai-pool" }, gemini: { key: "AIza-pool" } },
    directModels: models,
    logUpstreamError: () => {},
    geminiIpv4Fetch: async (url, init) => {
      const host = new URL(url).hostname;
      const body = JSON.parse(init.body);
      calls.push({ transport: "ipv4", host, body });
      if (mode === "retry-to-low" && body.reasoning_effort === "minimal") {
        return Response.json({ error: { status: "INVALID_ARGUMENT", code: 400, message: "Request contains an invalid argument." } }, { status: 400 });
      }
      if (mode === "fallback-router") {
        return Response.json({ error: { status: "INVALID_ARGUMENT", code: 400, message: "Request contains an invalid argument." } }, { status: 400 });
      }
      return new Response('data: {"choices":[{"delta":{"content":"gemini ipv4 ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
    upstreamFetch: async (url, init) => {
      const host = new URL(url).hostname;
      const body = JSON.parse(init.body);
      calls.push({ transport: "default", host, body });
      if (host === "openrouter.ai") {
        return new Response('data: {"choices":[{"delta":{"content":"backup ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      throw new Error("Official Gemini should have used geminiIpv4Fetch");
    },
  }));
  t.after(async () => { gateway.closeAllConnections(); await new Promise((resolve) => gateway.close(resolve)); store.close(); });
  const base = "http://127.0.0.1:" + gateway.address().port + "/v1";
  const send = (token = tokenA) => fetch(base + "/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gemini-3.5-flash-lite", max_tokens: 120, temperature: 0, reasoning: { enabled: false }, messages: [{ role: "user", content: "Hi" }] }),
  });

  // Both invitations route through geminiIpv4Fetch with reasoning_effort="minimal"
  for (const tk of [tokenA, tokenB]) {
    calls.length = 0;
    const res = await send(tk);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-Gloss-Upstream"), "gemini");
    assert.match(await res.text(), /gemini ipv4 ok/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].transport, "ipv4");
    assert.equal(calls[0].body.reasoning_effort, "minimal");
    assert.equal(calls[0].body.temperature, 0);
  }

  // Generic 400 INVALID_ARGUMENT retries once with reasoning_effort="low" (and no temperature) on IPv4
  mode = "retry-to-low";
  calls.length = 0;
  const res2 = await send();
  assert.equal(res2.status, 200);
  assert.match(await res2.text(), /gemini ipv4 ok/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].transport, "ipv4");
  assert.equal(calls[0].body.reasoning_effort, "minimal");
  assert.equal(calls[1].transport, "ipv4");
  assert.equal(calls[1].body.reasoning_effort, "low");
  assert.equal("temperature" in calls[1].body, false);

  // Persistent 400 INVALID_ARGUMENT falls back seamlessly to OpenRouter
  mode = "fallback-router";
  calls.length = 0;
  const res3 = await send();
  assert.equal(res3.status, 200);
  assert.equal(res3.headers.get("X-Gloss-Upstream"), "openrouter");
  assert.match(await res3.text(), /backup ok/);
  assert.equal(calls.at(-1).host, "openrouter.ai");
});

test("Default concurrency supports 10 simultaneous meeting streams and admin overview records 429/403 gateway rejections by invite ID", { timeout: 8000 }, async (t) => {
  const defaultStore = openInviteStore(":memory:");
  assert.equal(defaultStore.maxActive, 12);
  const tenToken = clientToken();
  defaultStore.redeem(defaultStore.issue().code, tenToken);
  const arrived10 = Promise.withResolvers();
  const release10 = Promise.withResolvers();
  let inflight = 0;
  const g10 = await listenSafe(createInviteGateway({
    store: defaultStore,
    upstreamKey: "sk-router",
    upstreamFetch: async () => {
      if (++inflight === 10) arrived10.resolve();
      await release10.promise;
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  }));
  t.after(async () => {
    release10.resolve();
    g10.closeAllConnections();
    await new Promise((r) => g10.close(r));
    defaultStore.close();
  });
  const base10 = "http://127.0.0.1:" + g10.address().port + "/v1";
  const batch10 = Array.from({ length: 10 }, () =>
    fetch(base10 + "/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + tenToken, "Content-Type": "application/json" },
      body: JSON.stringify({ model: defaultInviteModels.chat, max_tokens: 32, messages: [{ role: "user", content: "Hi" }] }),
    }),
  );
  await arrived10.promise;
  release10.resolve();
  const res10 = await Promise.all(batch10);
  assert.ok(res10.every((r) => r.status === 200), "10 simultaneous requests succeed under default maxActive=12");
  for (const r of res10) await r.text();

  // Now verify 429 concurrent_limit, rate_limit, quota_exhausted, and 403 invite_inactive show up in admin overview
  const store = openInviteStore(":memory:", { maxActive: 1, perMinute: 2, totalRequests: 10 });
  const auth = openAdminAuth(":memory:");
  const server = await listenSafe(createServer());
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    auth.close();
    store.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const holdFirst = Promise.withResolvers();
  const firstStarted = Promise.withResolvers();
  server.on("request", createInviteGateway({
    store,
    upstreamKey: "sk-router",
    admin: { auth, publicAddress: origin + "/v1" },
    upstreamFetch: async (url) => {
      if (String(url).endsWith("/key")) return Response.json({ data: { limit: null, limit_remaining: null } });
      firstStarted.resolve();
      await holdFirst.promise;
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  }));

  const inv = store.issue("机密用户姓名", "default", { limits: { answers: 1, requests: 10 } });
  const tk = clientToken();
  store.redeem(inv.code, tk);
  const sendChat = (purpose = "answer") => fetch(origin + "/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
    body: JSON.stringify({ model: defaultInviteModels.chat, gloss_purpose: purpose, max_tokens: 32, messages: [{ role: "user", content: "Secret meeting text" }] }),
  });

  // 1) Concurrent limit (429) while first stream is open
  const first = sendChat("answer");
  await firstStarted.promise;
  const second = await sendChat("translate");
  assert.equal(second.status, 429);
  await second.text();
  holdFirst.resolve();
  assert.equal((await first).status, 200);
  await (await first).text();

  // 2) Answer quota exhausted (429 INVITE_ANSWER_QUOTA_EXHAUSTED)
  const third = await sendChat();
  assert.equal(third.status, 429);
  assert.equal((await third.json()).error.code, "INVITE_ANSWER_QUOTA_EXHAUSTED");

  // 3) Revoked invite attempting speech (403 invite_inactive)
  store.revoke(inv.id);
  const fourth = await fetch(origin + "/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
    body: JSON.stringify(speechClip()),
  });
  assert.equal(fourth.status, 403);
  await fourth.text();

  const loginRes = await fetch(origin + "/v1/admin/api/login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ password: auth.issueLogin().code }),
  });
  const cookie = loginRes.headers.get("set-cookie").split(";")[0];
  const overview = await (await fetch(origin + "/v1/admin/api/overview", { headers: { Cookie: cookie } })).json();
  assert.equal(overview.gateRejections.total, 3);
  assert.deepEqual(overview.gateRejections.totals, {
    concurrent_limit: 1,
    INVITE_ANSWER_QUOTA_EXHAUSTED: 1,
    invite_inactive: 1,
  });
  assert.equal(overview.gateRejections.entries.length, 3);
  assert.ok(overview.gateRejections.entries.every((e) => e.inviteId === inv.id));
  const serialized = JSON.stringify(overview.gateRejections);
  assert.ok(!serialized.includes(tk), "overview must not expose client token");
  assert.ok(!serialized.includes(inv.code), "overview must not expose invite code");
  assert.ok(!serialized.includes("机密用户姓名"), "gateRejections entries carry only inviteId, not label");
  assert.ok(!serialized.includes("Secret meeting text"), "overview must never expose request text");
});

test("Per-minute rate limit returns Retry-After and INVITE_RATE_LIMITED", async (t) => {
  const store = openInviteStore(":memory:", {
    now: () => Date.UTC(2026, 11, 11, 12, 0, 15),
    perMinute: 1,
  });
  const token = clientToken();
  store.redeem(store.issue().code, token);
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreamKey: "sk-router",
    upstreamFetch: async () => new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }),
  }));
  t.after(async () => {
    gateway.closeAllConnections();
    await new Promise((r) => gateway.close(r));
    store.close();
  });
  const send = () => fetch("http://127.0.0.1:" + gateway.address().port + "/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ model: defaultInviteModels.chat, max_tokens: 32, messages: [{ role: "user", content: "Hi" }] }),
  });
  const first = await send();
  assert.equal(first.status, 200);
  await first.text();
  const second = await send();
  assert.equal(second.status, 429);
  assert.equal(second.headers.get("retry-after"), "45");
  assert.equal((await second.json()).error.code, "INVITE_RATE_LIMITED");
});

test("direct-invite minutes receive thinking headroom without consuming deepAnswers quota", async (t) => {
  const store = openInviteStore(":memory:");
  const models = {
    chat: "gemini::gemini-2.5-flash",
    vision: "gemini::gemini-2.5-flash",
    deep: "openai::gpt-5.4",
    stt: "openai::gpt-transcribe",
  };
  const inv = store.issue("minutes-headroom", "direct", {
    models,
    limits: { requests: 20, answers: 5, deepAnswers: 2, speechMinutes: 10, webSearches: 0 },
  });
  const token = clientToken();
  store.redeem(inv.code, token, { directEnabled: true });
  const upstreamBodies = [];
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreamKey: "sk-router",
    directModels: models,
    upstreams: { openai: { key: "sk-oa" }, gemini: { key: "sk-gm" } },
    upstreamFetch: async (_url, init) => {
      upstreamBodies.push(JSON.parse(init.body));
      return new Response('data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  }));
  t.after(async () => {
    gateway.closeAllConnections();
    await new Promise((r) => gateway.close(r));
    store.close();
  });
  const origin = "http://127.0.0.1:" + gateway.address().port + "/v1";
  const res = await fetch(origin + "/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-5.4",
      gloss_purpose: "minutes",
      gloss_effort: "low",
      gloss_output_tokens: 4000,
      max_tokens: 6048,
      response_format: { type: "json_object" },
      messages: [{ role: "user", content: "Generate bilingual minutes JSON" }],
    }),
  });
  assert.equal(res.status, 200);
  await res.text();
  assert.equal(upstreamBodies.length, 1);
  assert.equal(upstreamBodies[0].max_completion_tokens, 5024);
  assert.equal(upstreamBodies[0].reasoning_effort, "low");
  const status = await (await fetch(origin + "/invites/status", {
    headers: { Authorization: "Bearer " + token },
  })).json();
  assert.equal(status.remaining.deepAnswers, 2, "minutes must not consume deepAnswers quota");
});
