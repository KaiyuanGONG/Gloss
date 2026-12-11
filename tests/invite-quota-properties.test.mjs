import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createCircuitBreaker } from "../server/circuit-breaker.mjs";
import test from "node:test";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";
import { listenSafe } from "./fixtures/loopback.mjs";

const tokens = ["a", "b"].map(c => "gls_" + c.repeat(64));
const minute = 1_800_000_000_000;

async function gateway(t, now, mainland = false, { maxActive, circuitBreaker, realtime } = {}) {
  const store = openInviteStore(":memory:", { now, maxActive });
  const invite = mainland
    ? store.issue("meter", "mainland", { mainlandBudgetMicros: 10_000, limits: { speechMinutes: 1 } })
    : store.issue("default limits");
  for (const token of tokens) store.redeem(invite.code, token, { mainlandEnabled: mainland });
  const clients = [];
  const server = await listenSafe(createInviteGateway({
    store, circuitBreaker, mainlandEnabled: mainland, upstreamKey: "fixture", upstreams: { openai: { key: "fixture" } },
    upstreamFetch: async () => Response.json({ value: "ek_fixture", expires_at: now() + 60_000 }),
    realtime: {
      now, mode: "ephemeral", costPerMinuteUsd: 0.06, // One microdollar per millisecond.
      connectUpstream: () => ({
        onMessage(cb) { this.reply = cb; }, onError() {}, onClose() {}, close() {},
        sendText() { this.reply("accepted", false); },
      }),
      ...realtime,
    },
  }));
  t.after(async () => {
    for (const client of clients) client.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const mint = token => fetch("http://127.0.0.1:" + server.address().port + "/v1/realtime/session", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: "{}",
  });
  async function connect(token) {
    const session = await (await mint(token)).json();
    assert.equal(session.mode, "proxy");
    const client = new WebSocket(session.url, ["realtime", "gloss-session." + session.token]);
    clients.push(client);
    await once(client, "open");
    return client;
  }
  return { store, mint, connect, usage: () => store.getInvite(invite.id).usage };
}

test("default invitation accepts 600 per minute across devices, rejects 601 without charging and resets at the boundary", async t => {
  let now = minute + 15_000;
  const { store, mint, usage } = await gateway(t, () => now);
  for (let i = 0; i < 599; i++) store.reserve(tokens[i % 2]).release();
  assert.equal((await mint(tokens[1])).status, 200);
  const denied = await mint(tokens[0]);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get("retry-after"), "45");
  assert.equal((await denied.json()).error.code, "INVITE_RATE_LIMITED");
  now = minute + 59_999;
  assert.equal((await mint(tokens[1])).headers.get("retry-after"), "1");
  assert.equal(usage().requests, 600);
  now++;
  assert.equal((await mint(tokens[0])).status, 200);
  assert.equal(usage().requests, 601);
});

test("default concurrency admits 12 on one invitation, refuses 13 and frees a slot immediately on release", async t => {
  const { store, mint, usage } = await gateway(t, () => minute);
  const leases = Array.from({ length: 12 }, (_, i) => store.reserve(tokens[i % 2]));
  assert.equal((await mint(tokens[0])).status, 429);
  assert.equal(usage().requests, 12);
  leases.pop().release();
  assert.equal((await mint(tokens[1])).status, 200);
  assert.equal(usage().requests, 13);
  for (const lease of leases) lease.release();
});

test("An unused proxy ticket releases the slot on expiry without an upgrade", { timeout: 10000 }, async t => {
  const { mint, usage } = await gateway(t, () => minute, false, {
    maxActive: 1, realtime: { mode: "proxy", tokenTtlSec: 1 },
  });
  assert.equal((await mint(tokens[0])).status, 200);
  assert.equal((await mint(tokens[1])).status, 429);
  await delay(1100); // Store clock remains frozen, so only the ticket timer can release this slot.
  assert.equal((await mint(tokens[1])).status, 200);
  assert.equal(usage().speechMs, 0);
});

test("An expired ticket or failed upgrade releases concurrency and the half-open probe", { timeout: 8000 }, async t => {
  let now = minute, attempts = 0, status = 400;
  const circuitBreaker = createCircuitBreaker({ now: () => now, failureThreshold: 1, cooldownMs: 2000 });
  const { mint, usage } = await gateway(t, () => now, false, {
    maxActive: 1, circuitBreaker,
    realtime: {
      mode: "proxy", tokenTtlSec: 10,
      connectUpstream() { attempts++; throw Object.assign(new Error("Fixture handshake failed"), { status }); },
    },
  });
  circuitBreaker.recordFailure("openai");
  now += 2001;
  for (const reason of ["expired", "client", "upstream"]) {
    const response = await mint(tokens[0]);
    assert.equal(response.status, 200);
    const session = await response.json();
    if (reason === "expired") now = session.expiresAt;
    if (reason === "upstream") status = 503;
    const client = new WebSocket(session.url, ["realtime", "gloss-session." + session.token]);
    await once(client, "error");
    assert.equal(circuitBreaker.snapshot().openai.probesInFlight, 0);
    assert.equal(circuitBreaker.state("openai"), reason === "upstream" ? "open" : "half-open");
  }
  assert.equal(attempts, 2);
  assert.equal((await mint(tokens[1])).status, 503);
  assert.equal(usage().requests, 3);
  assert.equal(usage().speechMs, 0);
  now += 2001;
  assert.equal((await mint(tokens[1])).status, 200);
});

test("mainland metering deducts each increment once and warns at exactly 80% across devices", t => {
  const store = openInviteStore(":memory:", { now: () => minute });
  t.after(() => store.close());
  const invite = store.issue("alert", "mainland", { mainlandBudgetMicros: 10_000 });
  const alerts = [];
  const [a, b] = tokens.map(token => {
    store.redeem(invite.code, token, { mainlandEnabled: true });
    return store.reserve(token, 1, { purpose: "stt", onQuotaAlerts: events => alerts.push(...events) });
  });
  for (const [lease, ms] of [[a, 3000], [b, 1999], [a, 6000], [a, 6000]])
    assert.equal(lease.meterSpeech(ms, ms), true);
  assert.deepEqual(alerts, []);
  assert.equal(b.meterSpeech(2000, 2000), true);
  assert.equal(b.meterSpeech(4001, 4001), false);
  assert.equal(store.getInvite(invite.id).usage.reservedMicros, 8000);
  assert.equal(a.meterSpeech(8000, 8000), true);
  assert.deepEqual(alerts.map(({ metric, used, limit }) => [metric, used, limit]), [["budgetMicros", 8000, 10000]]);
  assert.equal(store.getInvite(invite.id).usage.reservedMicros, 10000);
  a.release();
  b.release();
});

test("two mainland WebSockets share one budget and settle exactly once per connection", { timeout: 8000 }, async t => {
  const { connect, mint, usage } = await gateway(t, () => minute, true);
  const [a, b] = await Promise.all(tokens.map(connect));
  const frame = ms => JSON.stringify({ type: "input_audio_buffer.append", audio: Buffer.alloc(ms * 48).toString("base64") });
  for (const [client, ms] of [[a, 3000], [b, 2000], [a, 3000], [b, 2000]]) {
    const reply = once(client, "message");
    client.send(frame(ms));
    assert.equal((await reply)[0].data, "accepted");
  }
  assert.equal(usage().reservedMicros, 10000);
  const rejected = Promise.race([once(a, "close"), once(a, "message")]);
  a.send(frame(20)); // A single real frame must not get through on another device's spent budget.
  assert.equal((await rejected)[0].code, 4002);
  const settled = once(b, "close");
  b.close();
  await settled;
  assert.equal((await mint(tokens[1])).status, 402);
  const { requests, speechMs, reservedMicros, estimatedMicros, pricedRequests } = usage();
  assert.deepEqual({ requests, speechMs, reservedMicros, estimatedMicros, pricedRequests },
    { requests: 2, speechMs: 10000, reservedMicros: 10000, estimatedMicros: 10000, pricedRequests: 2 });
});
