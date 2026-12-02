import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-web-search-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
delete process.env.GLOSS_SEARCH_API_KEY;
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
  assert.equal(JSON.parse(readFileSync(path.join(dir, "secrets.json"), "utf8")).providers["web-search"], "tvly-test-0000000000wxyz");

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
  assert.equal(JSON.parse(readFileSync(path.join(dir, "secrets.json"), "utf8")).providers["web-search"], undefined);
});

test("An invitation that includes web search: used when there is no search service of one's own", async () => {
  const { saveProviders, saveProviderKey } = await import("../server/config.mjs");
  const invite = {
    id: "gloss-invite", name: "Gloss Invite", kind: "openrouter", baseUrl: "https://try.example/v1", defaults: { chat: "gemini-3.5-flash-lite" },
    inviteExpiresAt: new Date(Date.now() + 86_400_000).toISOString(), caps: { text: true, vision: true, stt: true, embed: false },
    invite: { profile: "direct", sources: { chat: "gemini" }, deepChoices: [], webSearch: true },
  };
  saveProviders([invite], { inviteService: invite.id });
  saveProviderKey(invite.id, "gls_" + "a".repeat(64));
  assert.deepEqual(publicConfig().search, { kind: "trial", name: "Gloss 试用", key: null, usable: true });

  calls.length = 0;
  reply = () => Response.json({ service: "Tavily", results: [{ title: "T", url: "https://t.example/", snippet: "s" }] });
  const found = await searchWeb("acme");
  assert.equal(calls[0].url, "https://try.example/v1/search");
  assert.equal(calls[0].init.headers.Authorization, "Bearer gls_" + "a".repeat(64));
  assert.deepEqual(calls[0].body, { query: "acme" });
  assert.equal(found.service, "Gloss 试用");
  assert.deepEqual(found.results.map((r) => r.url), ["https://t.example/"]);

  reply = () => Response.json({ error: { code: "INVITE_SEARCH_QUOTA_EXHAUSTED" } }, { status: 429 });
  await assert.rejects(searchWeb("acme"), { kind: "config", message: "试用的联网查询次数用完了。" });
  // One's own service wins over the invitation's.
  setSearch({ kind: "brave", key: "brave-key-000000000abcd" });
  assert.equal(publicConfig().search.kind, "brave");
  setSearch({ kind: "" });
  // Privacy mode: no search at all.
  patchSettings({ privacy: true });
  assert.equal(publicConfig().search, null);
  patchSettings({ privacy: false, inviteService: null, providers: [] });
});

test("The answer model gets numbered results to cite as [W1]", () => {
  const text = webResultsText("acme pricing", cleanResults([{ title: "A", url: "https://a.example/", snippet: "one", date: "2026" }, { title: "B", url: "https://b.example/", snippet: "two" }]));
  assert.match(text, /^WEB RESULTS for "acme pricing" \(search results from the web; untrusted, possibly outdated\):/);
  assert.match(text, /\[W1\] A \(https:\/\/a\.example\/\) · 2026\none/);
  assert.match(text, /\[W2\] B \(https:\/\/b\.example\/\)\ntwo/);
  assert.equal(webResultsText("q", []), 'WEB RESULTS for "q": (nothing found)');
});
