import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";
import { openAdminAuth } from "../server/invite-admin-auth.mjs";
import { routeHealth, streamCompletion } from "../server/invite-route-health.mjs";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";

test("Only a confirmed endpoint failure cools down, with one recovery probe and a usable final target", () => {
  let time = 10;
  const health = routeHealth(() => time, 50);
  health.geminiResult("unsupported_parameter");
  assert.equal(health.skipGemini(true), false);
  health.geminiResult("provider_endpoint_unavailable");
  assert.equal(health.skipGemini(true), true);
  assert.equal(health.skipGemini(false), false);
  health.geminiResult("provider_endpoint_unavailable");
  time += 51;
  assert.equal(health.skipGemini(true), false);
  assert.equal(health.skipGemini(true), true);
  health.geminiResult();
  assert.equal(health.skipGemini(true), false);
});

test("Stream outcomes distinguish stop, empty output, limits, refusal, provider error and a lost connection", () => {
  const delta = 'data: {"choices":[{"delta":{"content":"private text"}}]}\n\n';
  for (const [end, expected] of [['data: [DONE]\n\n', "complete"], ["", "incomplete"],
    ['data: {"choices":[{"finish_reason":"length"}]}\n\n', "length"],
    ['data: {"choices":[{"finish_reason":"length","native_finish_reason":"model_context_window_exceeded"}]}\n\n', "context_window"],
    ['data: {"choices":[{"finish_reason":"content_filter"}]}\n\n', "refusal"], ['data: {"error":{}}\n\n', "stream_error"]]) {
    const stream = streamCompletion();
    for (const part of [delta, end.slice(0, 7), end.slice(7)]) stream.push(Buffer.from(part));
    assert.equal(stream.result(), expected);
  }
  const empty = streamCompletion();
  empty.push(Buffer.from("data: [DONE]\n\n"));
  assert.equal(empty.result(), "empty");
});

test("Direct deep answers, SSE close outcomes, Gemini cooldown, and mixed-language speech pass through the gateway", { timeout: 20_000 }, async t => {
  const store = openInviteStore(":memory:"), auth = openAdminAuth(":memory:");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); auth.close(); store.close(); });
  const origin = "http://127.0.0.1:" + server.address().port;
  const token = "gls_" + "a".repeat(64), headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const models = { chat: "gemini::gemini-3-flash,openai::gpt-5.4-mini", deep: "anthropic::claude-sonnet-5-5",
    vision: "gemini::gemini-3-flash,openai::gpt-5.4-mini", stt: "openai::gpt-transcribe,openrouter::mock/audio" };
  const alternatives = ["openai::gpt-5.4-mini", "gemini::gemini-3-pro"];
  const lease = store.issue("direct", "direct", { models, deepChoices: alternatives, limits: { requests: 100, answers: 30, deepAnswers: 30 } });
  store.redeem(lease.code, token, { directEnabled: true });
  const payloads = [], forms = [];
  let denyGemini = false, rejectSpeech = false, rejectHints = false;
  let completion = "stop";
  let anthropicEnding = "stop";
  const cancelledUpstream = Promise.withResolvers();
  server.on("request", createInviteGateway({ store, upstreamKey: "fixture", upstreams: { openai: "fixture", anthropic: "fixture", gemini: "fixture" },
    directModels: models, directDeepChoices: alternatives, admin: { auth, publicAddress: origin + "/v1" }, logUpstreamError: () => {},
    upstreamFetch: async (url, init) => {
      if (url.endsWith("/key")) return Response.json({ data: {} });
      if (init.body instanceof FormData) {
        forms.push({ languages: init.body.getAll("languages[]"), language: init.body.get("language") });
        if (rejectHints && init.body.has("languages[]")) return Response.json({ error: {
          code: "unsupported_parameter", param: "languages",
        } }, { status: 400 });
        return rejectSpeech ? new Response("", { status: 503 }) : Response.json({ text: "Bonjour. Hello." });
      }
      const body = JSON.parse(init.body);
      payloads.push(body);
      if (url.endsWith("transcriptions")) return Response.json({ text: "Bonjour." });
      if (denyGemini && body.model.startsWith("gemini"))
        return new Response("<title>Error 403 (Forbidden)!!1</title> google.com/images/errors/robot.png Your client does not have permission to get URL <code>/v1beta/openai/chat/completions</code> from this server.",
          { status: 403, headers: { "content-type": "text/html" } });
      if (url.endsWith("/messages")) {
        const text = 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\n';
        if (anthropicEnding === "early-eof") return new Response(text);
        if (anthropicEnding === "wait") return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            init.signal.addEventListener("abort", () => {
              controller.error(init.signal.reason);
              cancelledUpstream.resolve();
            }, { once: true });
          },
        }));
        return new Response(text + 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\ndata: {"type":"message_stop"}\n\n');
      }
      return new Response(`data: {"choices":[{"delta":{"content":"done"},"finish_reason":"${completion}"}]}\n\ndata: [DONE]\n\n`);
    },
  }));
  const post = (path, body, signal) => fetch(origin + "/v1/" + path, { method: "POST", signal, headers: { ...headers, Origin: origin }, body: JSON.stringify(body) });
  const chat = async (model, purpose, effort) => {
    const res = await post("chat/completions", { model, gloss_purpose: purpose, gloss_effort: effort, gloss_output_tokens: 2400,
      max_tokens: 900, messages: [{ role: "user", content: "confidential canary" }] });
    assert.equal(res.status, 200);
    const streamed = await res.text();
    if (model === "claude-sonnet-5-5" && anthropicEnding === "stop") assert.match(streamed, /"finish_reason":"stop"[\s\S]*data: \[DONE\]/);
    return payloads.at(-1);
  };
  const claude = await chat("claude-sonnet-5-5", "deep", "medium");
  assert.equal(claude.max_tokens, 5472);
  assert.deepEqual(claude.thinking, { type: "adaptive" });
  assert.deepEqual(claude.output_config, { effort: "medium" });
  assert.deepEqual((await chat("claude-sonnet-5-5", "deep", "none")).thinking, { type: "between_tools" });
  const openai = await chat("gpt-5.4-mini", "deep", "high");
  assert.equal(openai.max_completion_tokens, 8192);
  assert.equal(openai.reasoning_effort, "high");
  assert.equal(openai.gloss_effort, undefined);
  assert.equal((await chat("gemini-3-pro", "deep", "high")).reasoning_effort, "high");
  denyGemini = true;
  const initial = payloads.length;
  await chat("gemini-3-flash", "answer");
  await chat("gemini-3-flash", "answer");
  completion = "length";
  await chat("gemini-3-flash", "answer");
  completion = "content_filter";
  await chat("gemini-3-flash", "answer");
  assert.deepEqual(payloads.slice(initial).map(b => b.model), ["gemini-3-flash", ...Array(4).fill("gpt-5.4-mini")]);
  const clip = { model: "gpt-transcribe", languages: ["en", "fr"], input_audio: { format: "wav",
    data: Buffer.from(encodeWav(new Float32Array(400), 16_000)).toString("base64") } };
  assert.equal((await post("audio/transcriptions", clip)).status, 200);
  assert.deepEqual(forms[0], { languages: ["en", "fr"], language: null });
  rejectHints = true;
  assert.equal((await post("audio/transcriptions", clip)).status, 200);
  assert.deepEqual(forms.slice(1), [{ languages: ["en", "fr"], language: null }, { languages: [], language: null }]);
  rejectHints = false;
  rejectSpeech = true;
  assert.equal((await post("audio/transcriptions", clip)).status, 200);
  assert.equal(payloads.at(-1).model, "mock/audio");
  assert.equal(payloads.at(-1).language, undefined);
  assert.equal(payloads.at(-1).languages, undefined);
  const login = await post("admin/api/login", { password: auth.issueLogin().code });
  const snapshot = async () => (await fetch(origin + "/v1/admin/api/overview", { headers: { Cookie: login.headers.get("set-cookie").split(";")[0] } })).json();
  await chat("claude-sonnet-5-5", "minutes");
  const overview = await snapshot();
  assert.equal(overview.routeHealth.purposes.deep?.failures ?? 0, 0);
  assert.equal(overview.routeHealth.purposes.minutes?.failures ?? 0, 0);
  assert.deepEqual(overview.routeHealth.purposes.answer, { primaryFailures: 1, skipped: 3, backupSuccesses: 2, failures: 1, clientAborted: 0, truncated: 1,
    reasons: { length: 1, refusal: 1 } });
  assert.doesNotMatch(JSON.stringify(overview.routeHealth), /confidential|Bearer|fixture|gls_/);
  // An upstream stopping after a text delta must still count as incomplete.
  anthropicEnding = "early-eof";
  await chat("claude-sonnet-5-5", "minutes");
  assert.deepEqual((await snapshot()).routeHealth.purposes.minutes.reasons, { incomplete: 1 });
  // A deliberate client disconnect still aborts the upstream, without blaming it.
  anthropicEnding = "wait";
  const cancel = new AbortController();
  const active = await post("chat/completions", { model: "claude-sonnet-5-5", gloss_purpose: "deep", max_tokens: 300,
    messages: [{ role: "user", content: "fixture" }] }, cancel.signal);
  assert.match(new TextDecoder().decode((await active.body.getReader().read()).value), /"content":"ok"/);
  cancel.abort();
  await cancelledUpstream.promise;
  const afterAbort = await snapshot();
  assert.equal(afterAbort.routeHealth.purposes.deep?.failures ?? 0, 0);
  assert.equal(afterAbort.routeHealth.purposes.deep?.clientAborted, 1);
});

test("Gemini front-door refusals back off exponentially (60s -> 5m -> 15m -> 60m) and reset on success", () => {
  assert.equal(routeHealth(() => 1234).summary().startedAt, 1234);
  let time = 1_000_000;
  const health = routeHealth(() => time);
  const expectedDelays = [60_000, 300_000, 900_000, 3_600_000, 3_600_000];
  for (const [index, delay] of expectedDelays.entries()) {
    if (index > 0) {
      assert.equal(health.skipGemini(true), true);
      time = health.summary().geminiRetryAt;
      assert.equal(health.skipGemini(true), false, `probe ${index + 1} allowed`);
    }
    health.geminiResult("provider_endpoint_unavailable");
    assert.equal(health.summary().geminiRetryAt, time + delay);
  }
  time = health.summary().geminiRetryAt;
  assert.equal(health.skipGemini(true), false);
  health.geminiResult("aborted");
  assert.equal(health.summary().geminiRetryAt, time);
  assert.equal(health.skipGemini(true), false);
  health.geminiResult();
  assert.equal(health.summary().geminiRetryAt, null);
  health.geminiResult("provider_endpoint_unavailable");
  assert.equal(health.summary().geminiRetryAt, time + 60_000);
});
