import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { DEFAULT_TRIAL_LIMITS, openInviteStore } from "../server/invite-store.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";

const clientToken = () => "gls_" + randomBytes(32).toString("hex");
const limits = (extra = {}) => ({ limits: { ...DEFAULT_TRIAL_LIMITS, requests: 6000, ...extra } });

/** The operator's SearXNG, recording each query. */
async function fakeSearx() {
  const queries = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    queries.push(Object.fromEntries(url.searchParams));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ results: [{ title: "Acme SLA", url: "https://acme.example/sla", content: "99.95% uptime." }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: `http://127.0.0.1:${server.address().port}`, queries, close: () => server.close() };
}

async function gatewayWith(store, search) {
  const server = createInviteGateway({ store, upstreamKey: "test-router", upstreamFetch: async () => new Response("data: [DONE]\n\n"), search }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/v1/`;
  const search_ = (token, query) =>
    fetch(base + "search", { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ query }) });
  const status = async (token) => (await fetch(base + "invites/status", { headers: { Authorization: "Bearer " + token } })).json();
  return { server, search: search_, status };
}

test("An invitation's web searches go through the operator's service, are counted, and stop at the limit", async () => {
  const searx = await fakeSearx();
  const store = openInviteStore(":memory:");
  const token = clientToken();
  store.redeem(store.issue("search", "default", limits({ webSearches: 2 })).code, token);
  const gateway = await gatewayWith(store, { kind: "searxng", baseUrl: searx.url });
  try {
    const before = await gateway.status(token);
    assert.equal(before.webSearch, true, "the client learns that the trial can search");
    assert.equal(before.remaining.webSearches, 2);

    const first = await gateway.search(token, "acme sla");
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { service: "SearXNG", results: [{ title: "Acme SLA", url: "https://acme.example/sla", snippet: "99.95% uptime." }] });
    assert.equal(JSON.parse(first.headers.get("x-gloss-trial-remaining")).webSearches, 1);
    assert.deepEqual(searx.queries[0], { q: "acme sla", format: "json" });

    assert.equal((await gateway.search(token, "second")).status, 200);
    const third = await gateway.search(token, "third");
    assert.equal(third.status, 429);
    assert.equal((await third.json()).error.code, "INVITE_SEARCH_QUOTA_EXHAUSTED");
    assert.equal(searx.queries.length, 2, "nothing is searched past the limit");
    assert.equal(store.remaining(token).webSearches, 0);

    assert.equal((await gateway.search(token, "")).status, 400);
    assert.equal((await gateway.search(token, "x".repeat(301))).status, 400);
    assert.ok((await gateway.search(clientToken(), "acme")).status >= 400, "an unknown token searches nothing");
    assert.equal(searx.queries.length, 2);
  } finally {
    gateway.server.close();
    searx.close();
  }
});

test("Invitations from before web search have none until the operator adds some", async () => {
  const searx = await fakeSearx();
  const store = openInviteStore(":memory:");
  const token = clientToken();
  const legacy = store.issue("old", "default", { limits: { speechMinutes: 120, answers: 60, deepAnswers: 10, requests: 6000 } });
  store.redeem(legacy.code, token);
  const gateway = await gatewayWith(store, { kind: "searxng", baseUrl: searx.url });
  try {
    assert.equal((await gateway.search(token, "acme")).status, 429);
    assert.equal(searx.queries.length, 0);
    store.adjust(legacy.id, "add-searches", { webSearches: 3 });
    assert.equal((await gateway.search(token, "acme")).status, 200);
    assert.equal(store.remaining(token).webSearches, 2);
  } finally {
    gateway.server.close();
    searx.close();
  }
});

test("A gateway without a search service says so; a search service needs its key", async () => {
  const store = openInviteStore(":memory:");
  const token = clientToken();
  store.redeem(store.issue("plain", "default", limits()).code, token);
  const gateway = await gatewayWith(store, undefined);
  try {
    assert.equal((await gateway.status(token)).webSearch, false);
    assert.equal((await gateway.search(token, "acme")).status, 404);
  } finally {
    gateway.server.close();
  }
  assert.throws(() => createInviteGateway({ store, upstreamKey: "k", search: { kind: "tavily" } }), /GLOSS_INVITE_SEARCH_KEY/);
  assert.throws(() => createInviteGateway({ store, upstreamKey: "k", search: { kind: "google" } }), /GLOSS_INVITE_SEARCH must be/);
});
