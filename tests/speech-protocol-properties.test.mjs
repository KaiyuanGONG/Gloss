import assert from "node:assert/strict";
import { listenSafe } from "./fixtures/loopback.mjs";
import { once } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";
import { checkpointLine, checkpointStream, parseCheckpoint } from "../src/lib/checkpoints.mjs";
import { displayMinutes, speakerText } from "../src/lib/minutes.mjs";
import { buildOpenAIBatchFormData } from "../src/lib/speech/engines/openai-batch.mjs";
import { buildSessionUpdate, OpenAiLiveEngine } from "../src/lib/speech/engines/openai-live.mjs";

const token = "gls_" + "b".repeat(64);
const config = {
  meetingId: "protocol-test", channel: "system", languages: ["fr", "en"],
  keywords: ["<ABC>", "Anne\nDupont"], credentials: { mode: "ephemeral", token },
};

async function gatewayUrl(t, realtime, upstreamFetch) {
  const store = openInviteStore(":memory:", { now: realtime.now });
  store.redeem(store.issue("test", "direct").code, token, { directEnabled: true });
  const server = await listenSafe(createInviteGateway({
    store, upstreamKey: "test-router", upstreams: { openai: { key: "test-oa" } },
    directModels: { chat: "openai::gpt-5.4-mini", vision: "openai::gpt-5.4-mini", stt: "openai::gpt-transcribe" },
    realtime, upstreamFetch,
  }));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  return "http://127.0.0.1:" + server.address().port + "/v1";
}

test("batch and live requests preserve the leading language and clean names and controls identically", () => {
  const myNames = ["Anne  Dupont"];
  for (const leading of ["fr", "en", "ja", "zh"]) {
    const languages = [leading, "fr", "de", leading.toUpperCase()];
    const ordered = [...new Set([leading, "fr", "de"])];
    for (const sep of ["\n", "\t", "\u0000", "\u001b", "\u007f", "\u0085", "  "]) {
      const keywords = ["<Anne" + sep + "DUPONT>", "JS" + sep + "SDK", "js sdk", "!!!", "X".repeat(250)];
      const { transcription } = buildSessionUpdate({ languages, keywords }, { excludeNames: myNames }).session.audio.input;
      const form = buildOpenAIBatchFormData({ bytes: new Uint8Array(2), languages, keywords, myNames });
      assert.deepEqual(transcription.languages, ordered);
      assert.deepEqual(form.getAll("languages[]"), ordered);
      assert.deepEqual(transcription.keywords, ["JS SDK", "X".repeat(80)]);
      assert.deepEqual(form.getAll("keywords[]"), transcription.keywords);
    }
  }
});

test("real gateway ephemeral secret payload agrees with WebSocket PCM and manual-turn settings", async t => {
  const inputs = [];
  const url = await gatewayUrl(t, { mode: "ephemeral" }, async (_, init) => {
    inputs.push(JSON.parse(init.body).session.audio.input);
    return Response.json({ value: "ek_fixture", expires_at: Date.now() + 60_000 });
  });
  for (const languages of [["fr", "en"], ["zh", "ja"], ["en", "de"]]) {
    const keywords = ["Glo<ss>", "abc\u0000def", "!!!", "gloss"];
    const res = await fetch(url + "/realtime/session", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ languages, keywords }),
    });
    assert.equal(res.status, 200);
    await res.json();
    const input = inputs.at(-1);
    assert.deepEqual(input.format, { type: "audio/pcm", rate: 24000 });
    assert.equal(input.turn_detection, null);
    assert.deepEqual(input.transcription.languages, languages);
    assert.deepEqual(input.transcription.keywords, ["Gloss", "abc def"]);
  }
});

test("every proxy reconnect consumes a fresh ticket, and ticket TTL does not truncate authorized speech", { timeout: 8000 }, async t => {
  let now = Date.now();
  const updates = Array.from({ length: 3 }, () => Promise.withResolvers());
  const sessions = [];
  const url = await gatewayUrl(t, {
    mode: "proxy", now: () => now, tokenTtlSec: 60, maxDurationSec: 180,
    connectUpstream(session) {
      const update = updates[sessions.length];
      const peer = {
        sendText(raw) { update.resolve(JSON.parse(raw)); },
        onMessage(fn) { this.message = fn; },
        onClose(fn) { this.disconnect = fn; },
        onError() {},
      };
      sessions.push({ session, peer });
      // The ticket was consumed before the last upstream handshake finished.
      if (sessions.length === 3) now = session.expiresAt + 1;
      return peer;
    },
  });
  const engine = new OpenAiLiveEngine({
    gatewayUrl: url, wallNow: () => now, baseReconnectDelayMs: 1, excludeNames: ["Anne  Dupont"],
  });
  try {
    await engine.start(config, () => {});
    for (let i = 0; i < updates.length; i++) {
      const update = await updates[i].promise;
      assert.deepEqual(sessions[i].session.keywords, ["ABC"]);
      assert.deepEqual(update.session.audio.input.transcription.keywords, ["ABC"]);
      if (i < 2) sessions[i].peer.disconnect(1011, "transport lost");
    }
    await delay(30);
    assert.equal(engine.state, "open");
    assert.equal(engine.reconnectCount, 2);
    const { session, peer } = sessions.at(-1);
    now = session.inviteExpiresAt + 1;
    peer.message("{}", false);
    await once(engine._ws, "close");
    assert.equal(engine.state, "closed");
  } finally {
    await engine.stop("error");
  }
});

test("late session responses cannot reopen stopped capture or arm a new deadline", async () => {
  for (const mode of ["proxy", "ephemeral", "byok-browser"]) {
    const reply = Promise.withResolvers();
    let timers = 0, sockets = 0;
    const engine = new OpenAiLiveEngine({
      sessionEndpoint: "/api/speech/realtime-session", fetch: () => reply.promise,
      setTimeout() { timers++; }, createWebSocket() { sockets++; },
    });
    const credentials = mode === "byok-browser" ? { mode, key: "fixture" } : config.credentials;
    const started = engine.start({ ...config, credentials }, () => {});
    await engine.stop("user");
    reply.resolve(Response.json({
      mode, token: "fixture", value: "fixture", url: "ws://127.0.0.1/", maxDurationSec: 60, expiresAt: Date.now() + 60_000,
    }));
    await started;
    assert.equal(engine.state, "closed");
    assert.equal(engine.sessionLimits, null);
    assert.equal(engine._cachedTrialSession, null);
    assert.equal(engine._cachedByokSecret, null);
    assert.deepEqual([timers, sockets], [0, 0]);
  }
});

test("default desktop proxy leaves the configured speech provider in control", async () => {
  const conn = await new OpenAiLiveEngine().resolveConnection({ credentials: { mode: "server-proxy" } });
  assert.equal(new URL(conn.url).searchParams.has("provider"), false);
});

test("internal speaker codes stay out of subsequent notes and every rendered minutes field", () => {
  for (const id of "ABCDEFGH") {
    for (const label of ["THEM-" + id, "SPEAKER-" + id, "说话人 " + id, "SPEAKER " + id]) {
      const text = "今天" + label + "提交";
      const note = parseCheckpoint("TITLE: " + text + "\n- " + text);
      assert.ok(!checkpointLine({ ...note, from: 0, to: 1 }).includes(label));
      const speakers = { [id]: { confirmed: false, name: "unverified" } };
      const rendered = displayMinutes({
        title: text, summary: [text], decisions: [text], open: [text],
        actions: [{ owner: text, task: text, dueText: text }],
        email: { subject: text, body: text }, emailTranslation: { subject: text, body: text },
      }, speakers);
      assert.ok(!JSON.stringify(rendered).includes(label));
      assert.ok(!JSON.stringify(rendered).includes("unverified"));
      assert.equal(speakerText(text, { [id]: { name: "Lin", confirmed: true } }), "今天Lin提交");
    }
  }
  assert.equal(speakerText("THEM-A A", {}, "en"), "the other speaker A");
  assert.equal(speakerText("API说话人 B发言"), "API对方发言");
  assert.equal(speakerText("Speaker API, speaker a, 说话人 AI"), "Speaker API, speaker a, 说话人 AI");
});

async function webProvider(fetch, chat, baseUrl) {
  const app = createWebRuntime({ db: createMemoryStorage(), fetch });
  const post = (path, body) => app.request("/api/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const setup = await post("providers", {
    name: "Fixture", kind: "openai", baseUrl, key: "test-key",
    defaults: { chat, stt: "gpt-transcribe" },
  });
  assert.equal(setup.status, 200);
  return post;
}

test("PWA retries direct Gemini minimal once as low, without temperature, draft text or raw provider errors", async () => {
  const official = "https://generativelanguage.googleapis.com/v1beta/openai";
  for (const [model, url, status, info, calls, success] of [
    ["gemini-3.5-flash-lite", official, 400, { status: "INVALID_ARGUMENT" }, 2, true],
    ["google/gemini-3-flash", official, 400, { param: "reasoning_effort" }, 2, true],
    ["models/gemini-3.5-flash-lite", official, 400, { status: "INVALID_ARGUMENT" }, 2, false],
    ["gemini-3.5-flash-lite", official, 400, { param: "model" }, 1, false],
    ["gemini-3.5-flash-lite", official, 403, { status: "INVALID_ARGUMENT" }, 1, false],
    ["gemini-3.5-flash-lite", "https://example.test/v1", 400, { status: "INVALID_ARGUMENT" }, 1, false],
  ]) {
    const sent = [];
    const post = await webProvider(async (_, init) => {
      sent.push(JSON.parse(init.body));
      if (sent.length === 2 && success)
        return Response.json({ choices: [{ message: { content: "你好" }, finish_reason: "stop" }] });
      return Response.json({ error: { ...info, message: "private-upstream-data" } }, { status });
    }, model, url);
    const output = await (await post("translate", { text: "Hello!", previousTranslation: "stale-draft" })).text();
    assert.equal(sent.length, calls);
    assert.doesNotMatch(output, /private-upstream-data|test-key/);
    assert.doesNotMatch(JSON.stringify(sent), /previous_translation|previousTranslation|stale-draft/);
    if (url === official) assert.equal(sent[0].reasoning_effort, "minimal");
    if (calls === 2) {
      assert.equal(sent[1].reasoning_effort, "low");
      assert.ok(!Object.hasOwn(sent[1], "temperature"));
      assert.deepEqual(sent[1].messages, sent[0].messages);
      assert.equal(sent[1].max_tokens, sent[0].max_tokens + 2048);
    }
    assert.ok(output.includes(success ? "你好" : '"type":"error"'));
  }
});

test("PWA retries rejected languages[] once, keeping the multipart recording and all other fields", async () => {
  for (const [param, code, status, calls, success] of [
    ["languages[]", "unsupported_parameter", 400, 2, true],
    ["languages", "invalid_parameter", 400, 2, true],
    ["languages[]", "unknown_parameter", 400, 2, false],
    ["languages", "unsupported_value", 400, 2, false],
    ["model", "unknown_parameter", 400, 1, false],
    ["languages", "invalid_request", 400, 1, false],
    ["languages", "unsupported_parameter", 429, 1, false],
  ]) {
    const sent = [];
    const post = await webProvider(async (_, init) => {
      const file = init.body.get("file");
      sent.push({ langs: init.body.getAll("languages[]"), file: await file.text(), model: init.body.get("model") });
      if (sent.length === 2 && success) return Response.json({ text: "Bonjour." });
      return Response.json({ error: { param, code, message: "private-upstream-data" } }, { status });
    }, "gpt-4.1-mini", "https://example.test/v1");
    const result = await post("transcribe", { audioBase64: btoa("RIFF"), languages: ["fr", "en"] });
    assert.equal(sent.length, calls);
    assert.deepEqual(sent[0], { langs: ["fr", "en"], file: "RIFF", model: "gpt-transcribe" });
    if (calls === 2) assert.deepEqual(sent[1], { ...sent[0], langs: [] });
    assert.equal(result.ok, success);
    assert.doesNotMatch(await result.text(), /private-upstream-data|test-key/);
  }
});

test("checkpoint deltas resolve speakers identically at every split, without buffering a whole note", () => {
  const speakers = { B: { name: "Lin", confirmed: true }, C: { name: "unused", confirmed: false } };
  for (const label of ["THEM-B", "SPEAKER-C", "说话人 B", "SPEAKER A", "Speaker B", "THEM-S11", "Speaker API"]) {
    const raw = "TITLE: Today\n- " + label + "-完成，" + label + "说话。\n- " + label;
    const expected = speakerText(raw, speakers, "en");
    for (let split = 0; split <= raw.length; split++) {
      const packets = [];
      const emit = checkpointStream(packet => packets.push(packet), speakers, "en");
      for (const delta of [raw.slice(0, split), raw.slice(split)]) emit({ type: "delta", delta, firstTokenMs: 1 });
      assert.match(packets[0].delta, /^T/);
      emit({ type: "done" });
      assert.equal(packets.at(-1).type, "done");
      assert.equal(packets.map(p => p.delta).join(""), expected, label + " at " + split);
      assert.ok(packets.slice(0, -1).every(p => p.firstTokenMs === 1));
    }
  }
});

test("PWA checkpoints, multibatch minutes and on-demand email resolve only confirmed names", async () => {
  const participants = [{ id: "B", name: "Lin", confirmed: true }, { id: "C", name: "unused", confirmed: false }];
  const notes = [{ from: 1, to: 2, title: "THEM-B", points: ["说话人 C"] }];
  const entries = Array.from({ length: 8 }, (_, i) => ({
    at: 100 + i, kind: "speech", who: "them", spk: "B", text: "Hello " + "x".repeat(2500),
  }));
  const data = {
    title: "THEM-B", summary: ["今天说话人 C同意"], decisions: ["SPEAKER-B"], open: ["SPEAKER-C"],
    actions: [{ owner: "THEM-B", task: "SPEAKER-C review", dueText: "THEM-A" }, { owner: "SPEAKER-C", task: "Review" }],
    email: { subject: "THEM-B", body: "SPEAKER-C replies" }, emailTranslation: { body: "说话人 B" },
  };
  const prompts = [];
  let batches = 0;
  const post = await webProvider(async (_, init) => {
    const { messages: [system, user] } = JSON.parse(init.body);
    prompts.push(user.content);
    let content = JSON.stringify(data);
    if (system.content.startsWith("Condense")) { batches++; content = "THEM-B condensed, SPEAKER-C"; }
    if (user.content.includes("EARLIER NOTES:")) content = "TITLE: THEM-B\n- 说话人 C答复";
    return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
  }, "gpt-4.1-mini", "https://example.test/v1");
  const stream = await (await post("checkpoint", { entries, previous: ["THEM-B, SPEAKER-C"], participants })).text();
  const result = await (await post("minutes", { memory: entries, notes, participants })).json();
  const mail = await (await post("minutes/email", { minutes: data, notes, participants })).json();
  assert.ok(batches >= 2);
  assert.match(stream, /TITLE: Lin/);
  assert.match(prompts.at(-2), /Lin condensed/);
  assert.equal(result.data.actions[0].owner, "Lin");
  assert.equal(result.data.actions[1].owner, "");
  assert.equal(mail.email.subject, "Lin");
  assert.equal(mail.emailTranslation.body, "Lin");
  assert.doesNotMatch(JSON.stringify({ prompts, stream, result, mail }), /THEM-[A-H]|SPEAKER-[A-H]|说话人\s*[A-H]|unused/);
});
