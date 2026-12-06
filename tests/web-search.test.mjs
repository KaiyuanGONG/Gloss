import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-web-search-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.GLOSS_SEARCH_API_KEY = "";
const { cleanResults, searchWeb, setSearch, webResultsText } = await import("../server/web-search.mjs");
const { patchSettings, publicConfig } = await import("../server/config.mjs");

// Every request goes to this stand-in for the network; `reply` decides the answer.
const calls = [];
let reply = () => Response.json({});
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : undefined });
  return reply(String(url), init);
};
test.after(() => {
  globalThis.fetch = realFetch;
});

test("Nothing set up: no search, and the browser sees no search service", async () => {
  assert.equal(publicConfig().search, null);
  await assert.rejects(searchWeb("anything"), { kind: "config", message: /还没有设置联网查询服务/ });
  assert.equal(calls.length, 0);
});

test("Tavily: the key is kept on the server, the query goes out alone, results are cleaned", async () => {
  assert.throws(() => setSearch({ kind: "tavily" }), /请填写联网查询服务的 Key/);
  setSearch({ kind: "tavily", key: "tvly-test-0000000000wxyz" });
  const view = publicConfig().search;
  assert.deepEqual(view, { kind: "tavily", name: "Tavily", key: "…wxyz", usable: true });
  assert.ok(!JSON.stringify(publicConfig()).includes("tvly-test-0000000000wxyz"), "the key never reaches the browser");
  assert.equal(JSON.parse(readFileSync(path.join(dir, "secrets.json"), "utf8")).webSearch, "tvly-test-0000000000wxyz");

  calls.length = 0;
  reply = () =>
    Response.json({
      results: [
        { title: "Acme <b>pricing</b> 2026", url: "https://acme.example/pricing", content: "Plans start at $12 &amp; up.", published_date: "2026-11-30" },
        { title: "Same page again", url: "https://acme.example/pricing", content: "dup" },
        { title: "Not a web page", url: "javascript:alert(1)", content: "x" },
        { title: "", url: "https://news.example/a", content: "x".repeat(900) },
      ],
    });
  const found = await searchWeb("Acme pricing 2026");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.tavily.com/search");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer tvly-test-0000000000wxyz");
  assert.deepEqual(calls[0].body, { query: "Acme pricing 2026", max_results: 5, search_depth: "basic", include_answer: false });
  assert.equal(found.service, "Tavily");
  assert.deepEqual(found.results.map((r) => r.url), ["https://acme.example/pricing", "https://news.example/a"]);
  assert.equal(found.results[0].title, "Acme pricing 2026");
  assert.equal(found.results[0].snippet, "Plans start at $12 & up.");
  assert.equal(found.results[1].title, "news.example", "an untitled page is named by its host");
  assert.equal(found.results[1].snippet.length, 600);
});

test("Brave, SearXNG and Bocha: each service's request and answer", async () => {
  setSearch({ kind: "brave", key: "brave-key-000000000abcd" });
  calls.length = 0;
  reply = () => Response.json({ web: { results: [{ title: "Doc", url: "https://doc.example/", description: "<strong>Fast</strong> answer", age: "2 days ago" }] } });
  let found = await searchWeb("fast answer");
  assert.match(calls[0].url, /^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?q=fast\+answer&count=5$/);
  assert.equal(calls[0].init.headers["X-Subscription-Token"], "brave-key-000000000abcd");
  assert.deepEqual(found.results, [{ title: "Doc", url: "https://doc.example/", snippet: "Fast answer", date: "2 days ago" }]);

  assert.throws(() => setSearch({ kind: "searxng", baseUrl: "ftp://search.local" }), /SearXNG 的完整地址/);
  setSearch({ kind: "searxng", baseUrl: "http://127.0.0.1:8888/" });
  assert.equal(publicConfig().search.baseUrl, "http://127.0.0.1:8888");
  calls.length = 0;
  reply = () => Response.json({ results: [{ title: "Wiki", url: "https://wiki.example/x", content: "Text", publishedDate: null }] });
  found = await searchWeb("x");
  assert.equal(calls[0].url, "http://127.0.0.1:8888/search?q=x&format=json");
  assert.equal(calls[0].init.headers.Authorization, undefined, "SearXNG without a key sends none");
  assert.equal(found.service, "SearXNG");

  setSearch({ kind: "bocha", key: "sk-bocha-0000000000efgh" });
  calls.length = 0;
  reply = () => Response.json({ code: 200, data: { webPages: { value: [{ name: "鸿蒙", url: "https://hm.example/", summary: "鸿蒙是…", snippet: "短", datePublished: "2026-10-01T00:00:00Z" }] } } });
  found = await searchWeb("鸿蒙");
  assert.equal(calls[0].url, "https://api.bochaai.com/v1/web-search");
  assert.deepEqual(calls[0].body, { query: "鸿蒙", count: 5, summary: true, freshness: "noLimit" });
  assert.deepEqual(found.results[0], { title: "鸿蒙", url: "https://hm.example/", snippet: "鸿蒙是…", date: "2026-10-01T00:00:00Z" });
});

test("Selecting a new search service can use its environment key", async (t) => {
  setSearch({ kind: "bocha", key: "saved-bocha-fixture" });
  process.env.GLOSS_SEARCH_API_KEY = "tvly-environment-fixture";
  t.after(() => {
    process.env.GLOSS_SEARCH_API_KEY = "";
    setSearch({ kind: "" });
  });

  setSearch({ kind: "tavily" });
  assert.equal(publicConfig().search.usable, true);
  calls.length = 0;
  reply = () => Response.json({ results: [] });
  await searchWeb("test search");
  assert.equal(calls[0].url, "https://api.tavily.com/search");
  assert.equal(calls[0].init.headers.Authorization, "Bearer tvly-environment-fixture");

  setSearch({ kind: "searxng", baseUrl: "http://127.0.0.1:8888" });
  calls.length = 0;
  await searchWeb("test search");
  assert.equal(calls[0].init.headers.Authorization, undefined);
});

test("Failures say what went wrong; privacy mode never searches", async () => {
  setSearch({ kind: "tavily", key: "tvly-test-0000000000wxyz" });
  reply = () => new Response("Unauthorized: bad key", { status: 401 });
  await assert.rejects(searchWeb("q"), { kind: "config", message: /联网查询服务返回 401：Unauthorized: bad key/ });
  reply = () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(searchWeb("q"), { kind: "network", message: /连不上联网查询服务（Tavily）/ });

  patchSettings({ privacy: true });
  calls.length = 0;
  await assert.rejects(searchWeb("q"), { kind: "config", message: "隐私模式下不联网查询。" });
  assert.equal(calls.length, 0, "nothing was sent");
  patchSettings({ privacy: false });

  setSearch({ kind: "" });
  assert.equal(publicConfig().search, null);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "secrets.json"), "utf8")).webSearch, undefined);
});

test("A previously redeemed invitation gets its current search provider and quota without touching personal search", async () => {
  const { refreshSearchStatus, saveProviders, saveProviderKey } = await import("../server/config.mjs");
  const { inviteUsage } = await import("../server/redeem-invite.mjs");
  const invite = {
    id: "gloss-invite", name: "Gloss Invite", kind: "openrouter", baseUrl: "https://try.example/v1", defaults: { chat: "gemini-3.5-flash-lite" },
    inviteExpiresAt: new Date(Date.now() + 86_400_000).toISOString(), caps: { text: true, vision: true, stt: true, embed: false },
    invite: { profile: "direct", sources: { chat: "gemini" }, deepChoices: [] },
  };
  setSearch({ kind: "brave", key: "brave-key-000000000abcd" });
  saveProviders([invite], { inviteService: invite.id });
  saveProviderKey(invite.id, "gls_" + "a".repeat(64));
  calls.length = 0;
  let grant = { webSearch: true, webSearchProvider: "tavily", remaining: { requests: 100, webSearches: 2 } };
  reply = (url) => url.endsWith("/invites/status") ? Response.json(grant)
    : Response.json({ service: "Tavily", results: [{ title: "T", url: "https://t.example/", snippet: "s" }] },
      { headers: { "X-Gloss-Trial-Remaining": JSON.stringify({ requests: 99, webSearches: 1 }) } });
  await Promise.all([refreshSearchStatus(), refreshSearchStatus()]);
  assert.equal(calls.length, 1, "concurrent checks of the same lease share one status request");
  assert.equal(calls[0].url, "https://try.example/v1/invites/status");
  assert.equal(calls[0].init.headers.Authorization, "Bearer gls_" + "a".repeat(64));
  assert.deepEqual(publicConfig().search, { kind: "trial", provider: "tavily", name: "Tavily", key: null, usable: true, status: "ready" });
  calls.length = 0;
  const found = await searchWeb("acme");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://try.example/v1/search");
  assert.equal(calls[0].init.headers.Authorization, "Bearer gls_" + "a".repeat(64));
  assert.deepEqual(calls[0].body, { query: "acme" });
  assert.equal(found.service, "Tavily");
  assert.deepEqual(found.results.map((r) => r.url), ["https://t.example/"]);

  reply = () => Response.json({ error: { code: "INVITE_SEARCH_QUOTA_EXHAUSTED" } }, { status: 429 });
  await assert.rejects(searchWeb("acme"), { kind: "config", message: "试用的联网查询次数用完了。" });
  assert.equal(publicConfig().search.status, "exhausted");
  calls.length = 0;
  await assert.rejects(searchWeb("another"), /用完/);
  assert.equal(calls.length, 0);

  // The issuer can change the provider or add searches to this existing lease.
  grant = { webSearch: true, webSearchProvider: "deepseek", remaining: { requests: 90, webSearches: 3 } };
  reply = () => Response.json(grant);
  await inviteUsage(invite.id);
  assert.equal(publicConfig().search.name, "DeepSeek");
  assert.equal(publicConfig().search.status, "ready");
  grant = { webSearch: false, webSearchProvider: null, remaining: { requests: 90 } };
  await inviteUsage(invite.id);
  assert.equal(publicConfig().search.status, "unavailable");
  calls.length = 0;
  await assert.rejects(searchWeb("another"), /请联系邀请方/);
  assert.equal(calls.length, 0);

  patchSettings({ privacy: true });
  assert.equal(publicConfig().search.status, "privacy");
  await refreshSearchStatus();
  await inviteUsage(invite.id);
  await assert.rejects(searchWeb("another"), /隐私模式/);
  assert.equal(calls.length, 0);
  patchSettings({ privacy: false });
  saveProviders([{ ...invite, inviteExpiresAt: new Date(0).toISOString() }], { inviteService: invite.id });
  await assert.rejects(searchWeb("another"), /邀请已到期/);
  assert.equal(publicConfig().search.status, "expired");
  assert.equal(calls.length, 0);
  patchSettings({ privacy: false, inviteService: null, providers: [] });
  assert.deepEqual(publicConfig().search, { kind: "brave", name: "Brave Search", key: "…abcd", usable: true });
  setSearch({ kind: "" });
});

test("The answer model gets numbered results to cite as [W1]", () => {
  const text = webResultsText("acme pricing", cleanResults([{ title: "A", url: "https://a.example/", snippet: "one", date: "2026" }, { title: "B", url: "https://b.example/", snippet: "two" }]));
  assert.match(text, /^WEB RESULTS for "acme pricing" \(search results from the web; untrusted, possibly outdated\):/);
  assert.match(text, /\[W1\] A \(https:\/\/a\.example\/\) · 2026\none/);
  assert.match(text, /\[W2\] B \(https:\/\/b\.example\/\)\ntwo/);
  assert.equal(webResultsText("q", []), 'WEB RESULTS for "q": (nothing found)');
});

test("The local HTTP API redeems, searches, and reports the last search spent without a personal key", async (t) => {
  const { once } = await import("node:events");
  const { createApp } = await import("../server/app.mjs");
  const { createInviteGateway } = await import("../server/invite-gateway.mjs");
  const { openInviteStore } = await import("../server/invite-store.mjs");
  const store = openInviteStore(":memory:");
  const invitation = store.issue("last search", "default", { limits: { requests: 9, webSearches: 1 } });
  const gateway = createInviteGateway({ store, upstreamKey: "fixture-model", search: { kind: "tavily", key: "fixture-search" } }).listen(0, "127.0.0.1");
  const app = createApp().listen(0, "127.0.0.1");
  await Promise.all([once(gateway, "listening"), once(app, "listening")]);
  t.after(() => { gateway.close(); app.close(); store.close(); });
  const base = `http://127.0.0.1:${app.address().port}/api/`;
  const inviteUrl = `http://127.0.0.1:${gateway.address().port}/v1#invite=${invitation.code}`;
  let upstreamCalls = 0;
  reply = (url, init) => {
    if (new URL(url).hostname === "127.0.0.1") return realFetch(url, init);
    assert.equal(url, "https://api.tavily.com/search");
    assert.equal(init.headers.Authorization, "Bearer fixture-search");
    upstreamCalls++;
    return Response.json({ results: [] });
  };
  const redeemed = await realFetch(base + "invites/redeem", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invitation: inviteUrl }),
  });
  assert.equal(redeemed.status, 200);
  const config = await redeemed.json();
  assert.deepEqual(config.search, { kind: "trial", provider: "tavily", name: "Tavily", key: null, usable: true, status: "ready" });
  assert.doesNotMatch(JSON.stringify(config), /fixture-search|gls_[a-f0-9]{64}/);
  assert.equal((await realFetch(base + "search/check", { method: "POST" })).status, 200);
  const after = await (await realFetch(base + "config")).json();
  assert.equal(after.search.status, "exhausted");
  assert.equal(after.search.usable, false);
  assert.equal(upstreamCalls, 1);
});

test("A status response cannot authorize search with a replacement lease or with personal credentials", async () => {
  const { captureSearchRoute, saveProviders, saveProviderKey } = await import("../server/config.mjs");
  const invite = {
    id: "lease-race", name: "Trial", kind: "openrouter", baseUrl: "https://race.example/v1",
    inviteExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    invite: { profile: "default", webSearch: true },
  };
  setSearch({ kind: "brave", key: "brave-personal-fixture" });
  saveProviders([invite], { inviteService: invite.id });
  saveProviderKey(invite.id, "gls_" + "b".repeat(64));
  calls.length = 0;
  const replyToStatus = Promise.withResolvers();
  reply = () => replyToStatus.promise;
  const questionRoute = captureSearchRoute();
  const pending = searchWeb("meeting question", { route: questionRoute });
  assert.equal(calls[0].url, "https://race.example/v1/invites/status");
  saveProviderKey(invite.id, "gls_" + "c".repeat(64));
  replyToStatus.resolve(Response.json({ webSearch: true, webSearchProvider: "deepseek", remaining: { webSearches: 5 } }));
  await assert.rejects(pending, /服务已切换/);
  patchSettings({ inviteService: null });
  await assert.rejects(searchWeb("same question", { route: questionRoute }), /服务已切换/);
  patchSettings({ inviteService: "removed-invitation" });
  await assert.rejects(searchWeb("same question", { route: questionRoute }), /服务已切换/);
  await assert.rejects(searchWeb("new question"), /请联系邀请方/);
  assert.equal(publicConfig().search.usable, false);
  assert.equal(calls.length, 1, "only the original status request was sent");
  patchSettings({ inviteService: null });
  setSearch({ kind: "searxng", baseUrl: "https://one.example" });
  const personal = captureSearchRoute();
  setSearch({ kind: "searxng", baseUrl: "https://two.example" });
  await assert.rejects(searchWeb("different host", { route: personal }), /服务已切换/);
  patchSettings({ privacy: true });
  await assert.rejects(searchWeb("private question", { route: personal }), /隐私模式/);
  assert.equal(calls.length, 1);
  patchSettings({ privacy: false });
});

test("Switching the search account during query generation skips the search and completes the answer", { timeout: 7000 }, async (t) => {
  const { createApp } = await import("../server/app.mjs");
  const { saveProviders, saveProviderKey } = await import("../server/config.mjs");
  const { once } = await import("node:events");
  saveProviders([{ id: "fixture-chat", kind: "openai", name: "Fixture", baseUrl: "https://chat.example/v1", defaults: { chat: "test-model" } }],
    { inviteService: null });
  saveProviderKey("fixture-chat", "fixture-chat-key");
  setSearch({ kind: "tavily", key: "fixture-old-account" });
  const app = createApp().listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => app.close());
  const releaseQuery = Promise.withResolvers();
  const queryStarted = Promise.withResolvers();
  calls.length = 0;
  reply = async (url, init) => {
    assert.equal(url, "https://chat.example/v1/chat/completions");
    const isQuery = JSON.parse(init.body).messages[0].content.includes("web search query");
    if (isQuery) {
      queryStarted.resolve();
      await releaseQuery.promise;
    }
    const chunk = { choices: [{ delta: { content: isQuery ? "test lookup" : "meeting-only answer" } }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  };
  const request = realFetch(`http://127.0.0.1:${app.address().port}/api/ask`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: "Can you check this?", web: true }) });
  await queryStarted.promise;
  setSearch({ kind: "tavily", key: "fixture-new-account" });
  releaseQuery.resolve();
  const answer = await (await request).text();
  assert.match(answer, /联网查询服务已切换/);
  assert.match(answer, /meeting-only answer/);
  assert.equal(calls.length, 2, "query generation and the final answer ran, without a search");
});

test("A truncated deep answer continues from its previous text and sources without spending another search", async t => {
  const { createApp } = await import("../server/app.mjs");
  const { saveProviders, saveProviderKey } = await import("../server/config.mjs");
  const { once } = await import("node:events");
  const provider = { id: "fixture-chat", kind: "openai", name: "Fixture", baseUrl: "https://chat.example/v1", defaults: { chat: "test-model" } };
  saveProviders([provider], { inviteService: null });
  saveProviderKey(provider.id, "fixture-chat-key");
  setSearch({ kind: "tavily", key: "fixture-search-key" });
  const app = createApp().listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => app.close());
  const ask = async body => (await (await realFetch(`http://127.0.0.1:${app.address().port}/api/ask`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).text())
    .split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
  const answers = [];
  let searches = 0, queries = 0;
  reply = (url, init) => {
    if (url === "https://api.tavily.com/search") {
      searches++;
      return Response.json({ results: [{ title: "Test", content: "Details", url: "https://evidence.example/" }] });
    }
    assert.equal(url, "https://chat.example/v1/chat/completions");
    const body = JSON.parse(init.body);
    const query = body.messages[0].content.includes("web search query");
    if (query) queries++;
    else answers.push(body);
    const continuing = body.messages[0].content.includes("Continue the same answer");
    const content = query ? "fixture query" : continuing ? "the ending [W1]." : "First part,";
    const finish_reason = query || continuing ? "stop" : "length";
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\ndata: [DONE]\n\n`);
  };
  const request = { question: "Please look this up", web: true, deep: true, supportsContinuation: true };
  const first = await ask(request);
  assert.equal(first.at(-1).type, "done");
  assert.equal(first.at(-1).truncated, true);
  const previous = first.find(e => e.type === "delta").delta;
  const web = first.find(e => e.type === "web");
  assert.equal(web.results.length, 1);
  const next = await ask({ ...request, continuation: { text: previous, web } });
  assert.equal(next.find(e => e.type === "delta").delta, "the ending [W1].");
  assert.equal(next.at(-1).type, "done");
  assert.equal(queries, 1);
  assert.equal(searches, 1);
  assert.equal(answers[0].max_tokens, 2400);
  assert.match(JSON.stringify(answers[1].messages), /First part,/);
  assert.match(JSON.stringify(answers[1].messages), /\[W1\] Test/);
  const legacy = await ask({ question: "Please answer", deep: true });
  assert.equal(legacy.at(-1).type, "error");
  assert.match(legacy.at(-1).error, /长度限制/);
});

test("Personal providers and search have independent keys, including legacy collisions", async () => {
  const { createProvider, deleteProvider } = await import("../server/providers.mjs");
  const { providerKey, saveProviders, searchKey, knownKeys } = await import("../server/config.mjs");
  const file = path.join(dir, "secrets.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  const custom = { kind: "openai", name: "Web Search", baseUrl: "https://models.example/v1", key: "test-personal-key" };
  saveProviders([]);
  writeFileSync(file, JSON.stringify({ providers: { "web-search": "test-legacy-search" } }));
  assert.equal(searchKey("tavily"), "test-legacy-search");
  assert.deepEqual(saved(), { providers: {}, webSearch: "test-legacy-search" });
  const provider = createProvider(custom);
  assert.equal(provider.id, "svc-web-search");
  assert.equal(createProvider({ ...custom, name: "Gloss Invite" }).id, "svc-gloss-invite");
  setSearch({ kind: "tavily", key: "test-search-only" });
  assert.equal(providerKey(provider.id), custom.key);
  assert.ok(knownKeys().includes("test-search-only"));
  deleteProvider(provider.id);
  assert.equal(searchKey("tavily"), "test-search-only");

  saveProviders([{ ...provider, id: "web-search" }]);
  writeFileSync(file, JSON.stringify({ providers: { "web-search": custom.key } }));
  assert.equal(searchKey("searxng"), "");
  setSearch({ kind: "tavily", key: "test-other-search" });
  setSearch({});
  assert.equal(providerKey("web-search"), custom.key);
  setSearch({ kind: "tavily", key: "test-other-search" });
  deleteProvider("web-search");
  assert.equal(searchKey("tavily"), "test-other-search");
});
