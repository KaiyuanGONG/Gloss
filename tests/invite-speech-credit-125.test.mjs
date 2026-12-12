import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { encodePcm16Wav } from "../src/lib/speech/chunked-engine.mjs";
import { buildSessionUpdate, upsample16kTo24k } from "../src/lib/speech/engines/openai-live.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { createInviteSpeechCredit } from "../server/invite-speech-credit.mjs";
import { openInviteStore } from "../server/invite-store.mjs";
import { listenSafe } from "./fixtures/loopback.mjs";

const signal = (length = 16_000, phase = 0) => Int16Array.from({ length }, (_, i) =>
  Math.round(2200 * Math.sin((i + phase) / 17) + 360 * Math.sin(i / 31)));
const wavOf = samples => Buffer.from(encodePcm16Wav([samples]).wav);
function packets(samples, size = 320) {
  const packets = [buildSessionUpdate({ languages: ["en"], keywords: [] })];
  for (let i = 0; i < samples.length; i += size) {
    const pcm = upsample16kTo24k(samples.subarray(i, i + size), samples[i - 1] ?? null);
    packets.push({ type: "input_audio_buffer.append", audio: Buffer.from(pcm.buffer).toString("base64") });
  }
  packets.push({ type: "input_audio_buffer.commit" });
  return packets;
}

test("all 65,536 PCM16 values survive the batch WAV round trip exactly", () => {
  const values = Int16Array.from({ length: 65536 }, (_, i) => i - 32768);
  const wav = wavOf(values);
  assert.equal(values.filter((value, i) => value !== wav.readInt16LE(44 + 2 * i)).length, 0);
});

async function setup(t, { requests = 30 } = {}) {
  const store = openInviteStore(":memory:");
  const token = "gls_" + randomBytes(32).toString("hex");
  const invitation = store.issue("test", "direct", { limits: { requests, speechMinutes: 1 } });
  store.redeem(invitation.code, token, { directEnabled: true });
  const calls = [];
  let failed = false;
  const gateway = await listenSafe(createInviteGateway({
    store, upstreamKey: "test-router", upstreams: { openai: { key: "test-live" } },
    directModels: { chat: "openai::gpt-5.4-mini", vision: "openai::gpt-5.4-mini", stt: "openai::gpt-transcribe" },
    upstreamFetch: async url => {
      assert.match(String(url), /audio\/transcriptions/);
      calls.push("batch");
      if (failed) return Response.json({ error: { code: "unsupported_audio" } }, { status: 400 });
      return Response.json({ text: "A test response." });
    },
    realtime: {
      mode: "proxy", now: () => at, connectUpstream: async () => {
        let reply;
        return {
          onMessage(fn) { reply = fn; }, onClose() {}, onError() {}, close() {},
          sendText(raw) {
            if (JSON.parse(raw).type === "input_audio_buffer.commit") {
              calls.push("live");
              queueMicrotask(() => reply(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "one" }), false));
            }
          },
        };
      },
    },
  }));
  const at = Date.now(), base = "http://127.0.0.1:" + gateway.address().port + "/v1";
  const send = async (path, body) => {
    const response = await fetch(base + path, { method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  let socket;
  t.after(async () => {
    if (socket && socket.readyState === 1) {
      const close = once(socket, "close"); socket.close(); await close;
    }
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    store.close();
  });
  const session = await send("/realtime/session", { model: "gpt-live-transcribe", languages: ["en"] });
  assert.equal(session.status, 200);
  socket = new WebSocket(session.data.url, ["realtime", "gloss-session." + session.data.token]);
  await once(socket, "open");
  const live = async samples => {
    const committed = once(socket, "message");
    for (const packet of packets(samples)) socket.send(JSON.stringify(packet));
    await committed;
  };
  const batch = samples => send("/audio/transcriptions", {
    model: "gpt-transcribe", input_audio: { format: "wav", data: wavOf(samples).toString("base64") },
  });
  return { calls, live, batch, usage: () => store.getInvite(invitation.id).usage, fail() { failed = true; },
    close: async () => { const closed = once(socket, "close"); socket.close(); await closed; } };
}

test("metered live speech and identical batch refinement use one trial second and both requests", { timeout: 8000 }, async t => {
  const app = await setup(t);
  const pcm = signal();
  await app.live(pcm);
  assert.equal(app.usage().speechMs, 1000);
  assert.equal((await app.batch(pcm)).status, 200);
  assert.equal(app.usage().speechMs, 1000);
  assert.equal(app.usage().requests, 2);
  assert.equal(app.usage().pricedRequests, 1, "batch spend is still recorded while the live socket is open");
  assert.deepEqual(app.calls, ["live", "batch"]);
  assert.equal((await app.batch(pcm)).status, 200);
  assert.equal(app.usage().speechMs, 2000, "matching is single-use");
});

test("the full upstream bill survives the duration credit, including live session teardown", { timeout: 8000 }, async t => {
  const app = await setup(t);
  const pcm = signal(32000);
  await app.live(pcm);
  await app.close();
  const liveCost = app.usage().estimatedMicros;
  assert.ok(liveCost > 0);
  assert.equal((await app.batch(pcm)).status, 200);
  assert.equal(app.usage().speechMs, 2000);
  assert.equal(app.usage().pricedRequests, 2);
  assert.ok(app.usage().estimatedMicros > liveCost);
});

test("two parallel HTTP requests can only spend a matching receipt once", { timeout: 8000 }, async t => {
  const app = await setup(t);
  const pcm = signal();
  await app.live(pcm);
  const results = await Promise.all([app.batch(pcm), app.batch(pcm)]);
  assert.deepEqual(results.map(r => r.status), [200, 200]);
  assert.equal(app.usage().requests, 3);
  assert.equal(app.usage().speechMs, 2000);
});

test("earlier batch request is never credited retroactively, silence and changed audio pay normally", { timeout: 8000 }, async t => {
  const app = await setup(t);
  const pcm = signal();
  assert.equal((await app.batch(pcm)).status, 200);
  await app.live(pcm);
  assert.equal(app.usage().speechMs, 2000);
  const changed = pcm.slice();
  changed[977] += 1;
  assert.equal((await app.batch(changed)).status, 200);
  assert.equal(app.usage().speechMs, 3000);
  const quiet = new Int16Array(16000);
  await app.live(quiet);
  assert.equal((await app.batch(quiet)).status, 200);
  assert.equal(app.usage().speechMs, 5000);
});

test("a duration match cannot bypass the trial's request limit", { timeout: 8000 }, async t => {
  const app = await setup(t, { requests: 1 });
  const pcm = signal();
  await app.live(pcm);
  const result = await app.batch(pcm);
  assert.equal(result.status, 429);
  assert.equal(result.data.error.code, "INVITE_QUOTA_EXHAUSTED");
  assert.equal(app.usage().speechMs, 1000);
  assert.equal(app.usage().requests, 1);
  assert.deepEqual(app.calls, ["live"]);
});

test("an upstream error does not restore a receipt consumed by a valid reservation", { timeout: 8000 }, async t => {
  const app = await setup(t);
  const pcm = signal();
  await app.live(pcm);
  app.fail();
  assert.ok((await app.batch(pcm)).status >= 400);
  assert.equal(app.usage().speechMs, 1000);
  assert.ok((await app.batch(pcm)).status >= 400);
  assert.equal(app.usage().speechMs, 2000);
  assert.equal(app.usage().requests, 3);
});

function fixture() {
  let at = 0;
  const ledger = createInviteSpeechCredit({ now: () => at });
  const live = (id, pcm, { size, edit, ms = Math.ceil(pcm.length / 16) } = {}) => {
    const forward = ledger.stream(id);
    const wire = packets(pcm, size);
    edit?.(wire);
    for (const packet of wire) forward(packet, ms);
  };
  const due = (id, pcm, reserve = ms => ms, wav = wavOf(pcm)) =>
    ledger.reserve(id, wav, Math.ceil(pcm.length / 16), reserve);
  return { live, due, forward: ledger.stream, advance: ms => { at += ms; } };
}

test("each receipt is short-lived, invitation-scoped and non-persistent", () => {
  const app = fixture(), pcm = signal();
  app.live("A", pcm);
  assert.equal(app.due("B", pcm), 1000);
  assert.equal(fixture().due("A", pcm), 1000);
  app.advance(14999);
  assert.equal(app.due("A", pcm), 0);
  app.live("B", pcm);
  app.advance(15000);
  assert.equal(app.due("B", pcm), 1000);
});

test("a declined reservation keeps the original timer and only synchronous success consumes the receipt", () => {
  const app = fixture(), pcm = signal();
  app.live("A", pcm);
  assert.throws(() => app.due("A", pcm, ms => { assert.equal(ms, 0); throw Error("concurrent limit"); }), /concurrent/);
  assert.equal(app.due("A", pcm), 0);
  assert.equal(app.due("A", pcm), 1000);
  app.live("A", pcm);
  app.advance(10000);
  assert.throws(() => app.due("A", pcm, () => { throw Error("limit"); }), /limit/);
  app.advance(5100);
  assert.equal(app.due("A", pcm), 1000);
});

test("only complete, exact, metered PCM can pair, including odd frame tails", () => {
  const pcm = signal();
  const edits = [
    wire => wire.pop(),
    wire => wire.shift(),
    wire => { wire[0].session.audio.input.format.rate = 16000; },
    wire => { wire[0].session.audio.input.turn_detection = { type: "server_vad" }; },
    wire => { wire[1].audio = "!"; },
    wire => { wire[3] = { type: "input_audio_buffer.clear" }; },
    wire => { wire[2] = undefined; },
    wire => { wire[7].audio = wire[8].audio; },
    wire => { wire.splice(2, 1); },
  ];
  for (const edit of edits) {
    const app = fixture();
    app.live("A", pcm, { edit });
    assert.equal(app.due("A", pcm), 1000);
  }
  const stub = fixture();
  stub.live("A", pcm, { ms: 999 });
  assert.equal(stub.due("A", pcm), 1000);
  const odd = fixture();
  odd.live("A", pcm, { size: 319 });
  assert.equal(odd.due("A", pcm), 0);
});

test("a successful lease meter cannot fund two receipts without additional billed audio", () => {
  const app = fixture(), pcm = signal();
  const send = app.forward("A");
  for (let i = 0; i < 2; i++) for (const packet of packets(pcm)) send(packet, 1000);
  assert.equal(app.due("A", pcm), 0);
  assert.equal(app.due("A", pcm), 1000);
});

test("malformed WAV, DC offset, quiet dither, isolated spikes and sub-200 ms clips never match", () => {
  const pcm = signal();
  const app = fixture();
  app.live("A", pcm);
  const otherRate = wavOf(pcm);
  otherRate.writeUInt32LE(8000, 24);
  assert.equal(app.due("A", pcm, undefined, otherRate), 1000);
  const wrongHeader = wavOf(pcm);
  wrongHeader[0] = 0;
  assert.equal(app.due("A", pcm, undefined, wrongHeader), 1000);
  assert.equal(app.due("A", pcm), 0);
  for (const clip of [new Int16Array(16000).fill(200), pcm.map(v => v % 3),
    pcm.map((_, i) => i === 17 ? 10000 : 0), pcm.slice(0, 3199)]) {
    app.live("A", clip);
    assert.equal(app.due("A", clip), Math.ceil(clip.length / 16));
  }
});

test("old receipts are bounded even during rapid repeated commits", () => {
  const app = fixture(), pcm = signal(3200);
  for (let i = 0; i < 12; i++) app.live("A", pcm);
  assert.equal(Array.from({ length: 12 }, () => app.due("A", pcm)).filter(ms => !ms).length, 8);
  for (let i = 0; i < 258; i++) app.live("id" + i, pcm);
  assert.equal(app.due("id0", pcm), 200);
  assert.equal(app.due("id257", pcm), 0);
});
