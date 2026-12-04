import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TRIAL_LIMITS, openInviteStore } from "../server/invite-store.mjs";
import { createInviteGateway, defaultInviteModels } from "../server/invite-gateway.mjs";

const clientToken = () => "gls_" + randomBytes(32).toString("hex");
const limits = (extra = {}) => ({ limits: { ...DEFAULT_TRIAL_LIMITS, requests: 6000, ...extra } });

test("New command-line invitations include the default search allowance", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-invite-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = path.join(dir, "invites.sqlite");
  const cli = fileURLToPath(new URL("../scripts/invite-gateway.mjs", import.meta.url));
  for (const command of ["issue", "issue-direct"]) {
    const grant = JSON.parse(execFileSync(process.execPath, ["--experimental-sqlite", cli, command], {
      encoding: "utf8", env: { ...process.env, GLOSS_INVITE_DB: db, GLOSS_INVITE_GATEWAY: "http://localhost/v1", GLOSS_INVITE_DIRECT_CHAT_MODEL: "fixture" },
    }));
    const store = openInviteStore(db);
    try {
      const token = clientToken();
      store.redeem(grant.code, token, { directEnabled: true });
      assert.equal(store.remaining(token).webSearches, DEFAULT_TRIAL_LIMITS.webSearches);
      assert.equal(store.authorize(token).profile, command === "issue" ? "default" : "direct");
    } finally { store.close(); }
  }
});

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

async function gatewayWith(store, options = {}) {
  const server = createInviteGateway({ store, upstreamKey: "test-router", upstreamFetch: async () => new Response("data: [DONE]\n\n"), ...options }).listen(0, "127.0.0.1");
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
  const gateway = await gatewayWith(store, { search: { kind: "searxng", baseUrl: searx.url } });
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

test("Ordinary and mainland invitations use their configured search providers", async (t) => {
  const store = openInviteStore(":memory:");
  const ordinaryToken = clientToken();
  const directToken = clientToken();
  const mainlandToken = clientToken();
  const mainland = store.issue("mainland", "mainland", limits());
  store.redeem(store.issue("ordinary", "default", limits()).code, ordinaryToken);
  store.redeem(store.issue("direct", "direct", limits()).code, directToken, { directEnabled: true });
  store.redeem(mainland.code, mainlandToken, { mainlandEnabled: true });

  const upstreamRequests = [];
  let deepSeekAvailable = true;
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const address = String(url);
    if (new URL(address).hostname === "127.0.0.1") return localFetch(url, init);
    upstreamRequests.push({ address, key: init.headers.Authorization, body: JSON.parse(init.body) });
    if (address === "https://api.tavily.com/search") return Response.json({ results: [] });
    assert.equal(address, "https://api.deepseek.com/v1/tools/search");
    if (!deepSeekAvailable) return Response.json({ error: "fixture unavailable" }, { status: 503 });
    return Response.json({ results: [{ title: "广州天气", url: "https://weather.example/", summary: "明天晴", date: null }] });
  });

  const gateway = await gatewayWith(store, {
    directModels: defaultInviteModels,
    mainlandEnabled: true,
    search: { kind: "tavily", key: "tavily-fixture" },
    mainlandSearch: { kind: "deepseek", key: "deepseek-fixture" },
  });
  try {
    assert.equal((await gateway.status(ordinaryToken)).webSearch, true);
    assert.equal((await gateway.status(mainlandToken)).webSearch, true);
    for (const [token, kind] of [[ordinaryToken, "tavily"], [directToken, "tavily"], [mainlandToken, "deepseek"]]) {
      const status = await gateway.status(token);
      assert.equal(status.webSearchProvider, kind);
      assert.doesNotMatch(JSON.stringify(status), /tavily-fixture|deepseek-fixture/);
    }
    assert.equal((await (await gateway.search(ordinaryToken, "local forecast")).json()).service, "Tavily");
    const result = await gateway.search(mainlandToken, "🌤".repeat(129));
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), {
      service: "DeepSeek",
      results: [{ title: "广州天气", url: "https://weather.example/", snippet: "明天晴" }],
    });
    assert.equal(upstreamRequests[0].key, "Bearer tavily-fixture");
    assert.deepEqual(upstreamRequests[1], {
      address: "https://api.deepseek.com/v1/tools/search",
      key: "Bearer deepseek-fixture",
      body: { query: "🌤".repeat(128), count: 5 },
    });
    assert.equal(store.remaining(mainlandToken).webSearches, 19);
    assert.equal(store.listInvites({ includeUsage: true }).items.find((item) => item.id === mainland.id).usage.reservedMicros, 1000);
    deepSeekAvailable = false;
    const failed = await gateway.search(mainlandToken, "budget report");
    assert.ok(failed.status >= 400);
    assert.deepEqual(upstreamRequests.slice(2).map(request => request.address), ["https://api.deepseek.com/v1/tools/search"]);
  } finally {
    gateway.server.close();
    store.close();
  }
});

test("Mainland invitations with no mainland search configuration stay unavailable", async () => {
  const store = openInviteStore(":memory:");
  const token = clientToken();
  store.redeem(store.issue("mainland", "mainland", limits()).code, token, { mainlandEnabled: true });
  const gateway = await gatewayWith(store, { mainlandEnabled: true, search: { kind: "tavily", key: "fixture" } });
  try {
    const status = await gateway.status(token);
    assert.equal(status.webSearch, false);
    assert.equal(status.webSearchProvider, null);
    assert.equal((await gateway.search(token, "forecast")).status, 404);
    assert.equal(store.remaining(token).webSearches, 20);
  } finally {
    gateway.server.close();
    store.close();
  }
});

test("A mainland invite reports only the searches its remaining budget can cover", async () => {
  const store = openInviteStore(":memory:");
  const token = clientToken();
  const invite = store.issue("mainland", "mainland", { ...limits(), mainlandBudgetMicros: 999 });
  store.redeem(invite.code, token, { mainlandEnabled: true });
  const gateway = await gatewayWith(store, { mainlandEnabled: true, mainlandSearch: { kind: "deepseek", key: "fixture" } });
  try {
    const status = await gateway.status(token);
    assert.equal(status.webSearchProvider, "deepseek");
    assert.equal(status.remaining.webSearches, 0);
    assert.equal((await gateway.search(token, "forecast")).status, 429);
    store.adjust(invite.id, "top-up", { budgetCents: 1 });
    assert.equal((await gateway.status(token)).remaining.webSearches, 10);
  } finally {
    gateway.server.close();
    store.close();
  }
});

test("Invitations from before web search have none until the operator adds some", async () => {
  const searx = await fakeSearx();
  const store = openInviteStore(":memory:");
  const token = clientToken();
  const legacy = store.issue("old", "default", { limits: { speechMinutes: 120, answers: 60, deepAnswers: 10, requests: 6000 } });
  store.redeem(legacy.code, token);
  const gateway = await gatewayWith(store, { search: { kind: "searxng", baseUrl: searx.url } });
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
  const gateway = await gatewayWith(store);
  try {
    assert.equal((await gateway.status(token)).webSearch, false);
    assert.equal((await gateway.search(token, "acme")).status, 404);
  } finally {
    gateway.server.close();
  }
  assert.throws(() => createInviteGateway({ store, upstreamKey: "k", search: { kind: "tavily" } }), /GLOSS_INVITE_SEARCH_KEY/);
  assert.throws(() => createInviteGateway({ store, upstreamKey: "k", search: { kind: "google" } }), /GLOSS_INVITE_SEARCH must be/);
  assert.throws(() => createInviteGateway({ store, upstreamKey: "k", mainlandSearch: { kind: "deepseek" } }), /GLOSS_INVITE_SEARCH_MAINLAND_KEY/);
});
