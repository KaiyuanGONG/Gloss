import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-wave1-integration-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");

const { createApp } = await import("../server/app.mjs");
const { writeMeetingMinutes } = await import("../server/archived-minutes.mjs");
const { createInviteGateway } = await import("../server/invite-gateway.mjs");
const { createWsConnection } = await import("../server/invite-realtime.mjs");
const { openInviteStore } = await import("../server/invite-store.mjs");
const { OpenAiLiveEngine } = await import("../src/lib/speech/engines/openai-live.mjs");
const { createWebRuntime } = await import("../src/web-runtime/router.ts");
const { createMemoryStorage } = await import("../src/web-runtime/storage.ts");

test.after(() => {
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const clientToken = () => "gls_" + "c".repeat(64);

function makeSpeechFrame(channel, at, amplitude = 2000) {
  const samples = new Int16Array(320);
  for (let i = 0; i < samples.length; i++) samples[i] = amplitude;
  return { channel, at, sampleRate: 16000, samples };
}

test("T2 OpenAiLiveEngine integrates end-to-end with T6 gateway proxy (gloss-session.*) and ephemeral modes", async (t) => {
  // 1. Proxy mode: verify OpenAiLiveEngine -> /v1/realtime/session -> /v1/realtime/proxy (gloss-session subprotocol)
  const store = openInviteStore(":memory:");
  const inviteToken = clientToken();
  store.redeem(
    store.issue("wave1-proxy", "direct", { limits: { requests: 20, speechMinutes: 10, answers: 10 } }).code,
    inviteToken,
    { directEnabled: true },
  );

  const upstreamPackets = [];
  const upstreamServer = createServer();
  upstreamServer.on("upgrade", (req, socket, head) => {
    const accept = createHash("sha1")
      .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"));
    const conn = createWsConnection(socket, { maskOutbound: false, expectMasked: true, head });
    conn.sendText(JSON.stringify({ type: "session.created", session: { id: "sess_wave1" } }));
    conn.onMessage((msg) => {
      const packet = JSON.parse(String(msg));
      upstreamPackets.push(packet);
      if (packet.type === "input_audio_buffer.commit") {
        conn.sendText(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "item_1" }));
        conn.sendText(JSON.stringify({
          type: "conversation.item.input_audio_transcription.delta",
          item_id: "item_1",
          delta: "Bonjour ",
        }));
        conn.sendText(JSON.stringify({
          type: "conversation.item.input_audio_transcription.completed",
          item_id: "item_1",
          transcript: "Bonjour team.",
          language: "fr",
        }));
      }
    });
  });
  upstreamServer.listen(0, "127.0.0.1");
  await once(upstreamServer, "listening");
  const upstreamWsUrl = `ws://127.0.0.1:${upstreamServer.address().port}/v1/realtime?intent=transcription`;

  const gateway = createInviteGateway({
    store,
    upstreamKey: "sk-or-test",
    upstreams: { openai: { key: "sk-oa-proxy" } },
    directModels: { chat: "openai::gpt-5.4-mini", vision: "openai::gpt-5.4-mini", stt: "openai::gpt-transcribe" },
    realtime: {
      mode: "proxy",
      upstreamWsUrl,
    },
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  t.after(async () => {
    gateway.closeAllConnections();
    upstreamServer.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => gateway.close(resolve)),
      new Promise((resolve) => upstreamServer.close(resolve)),
    ]);
    store.close();
  });

  const baseUrl = `http://127.0.0.1:${gateway.address().port}/v1`;
  const engine = new OpenAiLiveEngine({ gatewayUrl: baseUrl });
  t.after(() => engine.stop("error").catch(() => {}));
  const events = [];
  const finalReady = Promise.withResolvers();

  await engine.start(
    {
      meetingId: "mtg_wave1_proxy",
      channel: "system",
      languages: ["fr", "en"],
      keywords: ["cardiologie"],
      credentials: { mode: "ephemeral", token: inviteToken, expiresAt: Date.now() + 60_000 },
    },
    (event) => {
      events.push(event);
      if (event.type === "final") finalReady.resolve(event);
    },
  );

  engine.gate({ type: "speech-start", channel: "system", at: 100, prob: 0.9 });
  engine.push(makeSpeechFrame("system", 100));
  engine.gate({ type: "speech-end", channel: "system", at: 120, reason: "pause" });
  for (let ms = 120; ms <= 340; ms += 20) {
    engine.push(makeSpeechFrame("system", ms, 0));
  }

  const finalEvent = await finalReady.promise;
  await engine.stop("user");

  assert.equal(finalEvent.text, "Bonjour team.");
  assert.equal(finalEvent.source, "stream");
  assert.equal(finalEvent.language, "fr");
  assert.ok(events.some((e) => e.type === "partial" && e.text === "Bonjour " && e.stableChars === 8));
  const sessionUpdate = upstreamPackets.find((p) => p.type === "session.update");
  assert.ok(sessionUpdate, "gateway proxy must forward OpenAiLiveEngine session.update");
  assert.deepEqual(sessionUpdate.session.audio.input.transcription.languages, ["fr", "en"]);
  assert.equal(sessionUpdate.session.audio.input.transcription.model, "gpt-live-transcribe");

  // 2. Ephemeral mode: unpinned gateway defaults to gpt-live-transcribe and forwards ordered languages[]
  const secretCalls = [];
  const ephStore = openInviteStore(":memory:");
  const ephToken = clientToken();
  ephStore.redeem(
    ephStore.issue("wave1-eph", "direct", { limits: { requests: 10, speechMinutes: 5, answers: 5 } }).code,
    ephToken,
    { directEnabled: true },
  );
  const ephGateway = createInviteGateway({
    store: ephStore,
    upstreamKey: "sk-or-test",
    upstreams: { openai: { key: "sk-oa-eph" } },
    directModels: { chat: "openai::gpt-5.4-mini", vision: "openai::gpt-5.4-mini", stt: "openai::gpt-transcribe" },
    realtime: { mode: "ephemeral" },
    upstreamFetch: async (url, init) => {
      secretCalls.push({ url: String(url), body: JSON.parse(init.body) });
      return Response.json({ value: "ek_wave1_123", expires_at: Math.floor(Date.now() / 1000) + 120 });
    },
  }).listen(0, "127.0.0.1");
  await once(ephGateway, "listening");
  t.after(async () => {
    ephGateway.closeAllConnections();
    await new Promise((resolve) => ephGateway.close(resolve));
    ephStore.close();
  });

  const ephRes = await fetch(`http://127.0.0.1:${ephGateway.address().port}/v1/realtime/session`, {
    method: "POST",
    headers: { Authorization: "Bearer " + ephToken, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-live-transcribe", languages: ["fr", "en"], keywords: ["ECG"] }),
  });
  assert.equal(ephRes.status, 200);
  assert.equal(secretCalls.length, 1);
  assert.equal(secretCalls[0].body.session.audio.input.transcription.model, "gpt-live-transcribe");
  assert.deepEqual(secretCalls[0].body.session.audio.input.transcription.languages, ["fr", "en"]);
  assert.deepEqual(secretCalls[0].body.session.audio.input.transcription.keywords, ["ECG"]);
});

test("T5 dual-runtime routes resolve confirmed participants while hiding unconfirmed speaker codes", async (t) => {
  const capturedBodies = [];
  const fakeLlm = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "gpt-test" }] }));
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    capturedBodies.push({ url: req.url, body });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end('data: {"choices":[{"delta":{"content":"TITLE: Sync\\n- Point 1"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  }).listen(0, "127.0.0.1");
  await once(fakeLlm, "listening");
  const llmBase = `http://127.0.0.1:${fakeLlm.address().port}/v1`;
  t.after(async () => {
    fakeLlm.closeAllConnections();
    await new Promise((resolve) => fakeLlm.close(resolve));
  });

  // Server runtime: configure local loopback provider so ask/checkpoint routes succeed
  const app = createApp();
  const srv = app.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(async () => {
    app.locals.sessionStore.dispose();
    srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
  });
  const srvBase = `http://127.0.0.1:${srv.address().port}`;
  const providerRes = await fetch(srvBase + "/api/providers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Fixture",
      kind: "openai",
      baseUrl: llmBase,
      key: "sk-test-local-1234",
      defaults: { chat: "gpt-test", vision: "gpt-test", stt: "gpt-test", notes: "gpt-test" },
    }),
  });
  assert.equal(providerRes.status, 200);

  const memoryPayload = [
    { at: 1000, kind: "speech", who: "them", spk: "B", text: "Budget is approved." },
    { at: 2000, kind: "speech", who: "them", spk: "C", text: "I will prepare slides." },
  ];
  const participantsPayload = [{ id: "B", name: "Lin" }];

  for (const endpoint of ["/api/checkpoint", "/api/ask"]) {
    const res = await fetch(srvBase + endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(endpoint === "/api/checkpoint"
          ? { entries: memoryPayload }
          : { question: "Summarize status", mode: "addressed", memory: memoryPayload }),
        participants: participantsPayload,
      }),
    });
    assert.equal(res.status, 200);
    const sseBody = await res.text();
    assert.match(sseBody, /"type":"done"/, sseBody);
  }

  // Server minutes builder
  let minutesUserPrompt = "";
  let minutesSystemPrompt = "";
  await writeMeetingMinutes(
    {
      entries: memoryPayload,
      participants: participantsPayload,
      config: { minutesModel: "fixture", meetingLang: "en", targetLang: "zh", deepEffort: "none", myNames: [], scene: "general" },
    },
    {
      complete: async () => ({ text: "", usage: { input: 1, output: 1, cost: 0 } }),
      completeJson: async ({ system, user }) => {
        minutesSystemPrompt = system;
        minutesUserPrompt = user;
        return { data: { summary: ["Budget approved"] }, model: "fixture", usage: { input: 1, output: 1, cost: 0 } };
      },
    },
  );

  // Web runtime: /api/checkpoint & /api/ask parity
  const webUpstream = "https://models.example/v1";
  const webFetcher = async (url, init) => fetch(String(url).replace(webUpstream, llmBase), init);
  const web = createWebRuntime({ db: createMemoryStorage(), fetch: webFetcher });
  const webRes = await web.request("/api/providers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "WebFixture",
      kind: "openai",
      baseUrl: webUpstream,
      key: "sk-test-web-1234",
      defaults: { chat: "gpt-test", vision: "gpt-test", stt: "gpt-test" },
    }),
  });
  assert.equal(webRes.status, 200);
  for (const endpoint of ["/api/checkpoint", "/api/ask"]) {
    const res = await web.request(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(endpoint === "/api/checkpoint"
          ? { entries: memoryPayload }
          : { question: "Summarize status", mode: "addressed", memory: memoryPayload }),
        participants: participantsPayload,
      }),
    });
    assert.equal(res.status, 200);
    const sseBody = await res.text();
    assert.match(sseBody, /"type":"done"/, sseBody);
  }

  // Every captured LLM payload (4 HTTP calls + server minutes prompt) resolves Lin for B and hides THEM-B/THEM-C
  assert.equal(capturedBodies.length, 4);
  for (const call of capturedBodies) {
    const text = JSON.stringify(call.body.messages);
    assert.match(text, /Lin: Budget is approved\./);
    assert.match(text, /THEM: I will prepare slides\./);
    assert.match(text, /B = Lin/);
    assert.doesNotMatch(text, /THEM-[A-H]|SPEAKER-[A-H]|THEM-A or SPEAKER-A/);
  }
  assert.match(minutesUserPrompt, /Lin: Budget is approved\./);
  assert.match(minutesUserPrompt, /THEM: I will prepare slides\./);
  assert.match(minutesUserPrompt, /B = Lin/);
  assert.doesNotMatch(minutesUserPrompt + "\n" + minutesSystemPrompt, /Keep exact speaker tokens|THEM-B|THEM-C/);
});
