// The web search services Gloss can ask, without settings: the app passes the
// one the user set up (web-search.mjs), the trial gateway the operator's. No
// imports from the app's config, so the gateway can load it as it is.

/** An error of a known kind, as errors.mjs makes them. */
const fail = (kind, message) => Object.assign(new Error(message), { kind });

export const MAX_RESULTS = 5;
const TIMEOUT_MS = 10_000;
export const SEARCH_NAMES = { tavily: "Tavily", brave: "Brave Search", searxng: "SearXNG", bocha: "博查", deepseek: "DeepSeek" };

/** @typedef {{ title: string, url: string, snippet: string, date?: string }} WebResult */

const clip = (value, max) =>
  typeof value === "string"
    ? value.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" })[m]).replace(/\s+/g, " ").trim().slice(0, max)
    : "";

/** At most `count` results with a web address, each once, cut to a sensible length. */
export function cleanResults(list, count = MAX_RESULTS) {
  const seen = new Set();
  /** @type {WebResult[]} */
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    let url;
    try {
      url = new URL(item?.url);
    } catch {
      continue;
    }
    if (!["http:", "https:"].includes(url.protocol) || seen.has(url.href)) continue;
    seen.add(url.href);
    const title = clip(item.title, 200) || url.hostname;
    const snippet = clip(item.snippet, 600);
    const date = clip(item.date, 40);
    out.push({ title, url: url.href, snippet, ...(date ? { date } : {}) });
    if (out.length >= count) break;
  }
  return out;
}

async function call(label, url, init, signal) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw fail("network", `连不上联网查询服务（${label}）。`);
  }
  if (!res.ok) {
    const detail = clip(await res.text().catch(() => ""), 200);
    throw fail(res.status === 401 || res.status === 403 ? "config" : "provider", `联网查询服务返回 ${res.status}${detail ? `：${detail}` : ""}`);
  }
  try {
    return await res.json();
  } catch {
    throw fail("provider", `联网查询服务返回 ${res.status}：不是 JSON`);
  }
}

const SEARCHERS = {
  async tavily(query, { key, count, signal }) {
    const data = await call("Tavily", "https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, max_results: count, search_depth: "basic", include_answer: false }),
    }, signal);
    return (data?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content, date: r.published_date }));
  },
  async deepseek(query, { key, count, signal }) {
    const data = await call("DeepSeek", "https://api.deepseek.com/v1/tools/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query: [...query].slice(0, 128).join(""), count }),
    }, signal);
    return (data?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.summary || r.snippet, date: r.date }));
  },
  async brave(query, { key, count, lang, signal }) {
    const params = new URLSearchParams({ q: query, count: String(count) });
    if (lang && lang !== "auto") params.set("search_lang", lang === "zh" ? "zh-hans" : lang);
    const data = await call("Brave Search", `https://api.search.brave.com/res/v1/web/search?${params}`, {
      headers: { Accept: "application/json", "X-Subscription-Token": key },
    }, signal);
    return (data?.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.description, date: r.age }));
  },
  async searxng(query, { baseUrl, key, lang, signal }) {
    const params = new URLSearchParams({ q: query, format: "json" });
    if (lang && lang !== "auto") params.set("language", lang);
    const data = await call("SearXNG", `${baseUrl}/search?${params}`, {
      headers: { Accept: "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    }, signal);
    return (data?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content, date: r.publishedDate }));
  },
  // Through the Gloss trial gateway, with the invitation's own token.
  async trial(query, { baseUrl, key, count, signal, onRemaining }) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let res;
    try {
      res = await fetch(`${baseUrl}/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query }), redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw fail("network", "连不上联网查询服务（Gloss 试用）。");
    }
    const data = await res.json().catch(() => null);
    if (res.status === 429 && ["INVITE_SEARCH_QUOTA_EXHAUSTED", "INVITE_QUOTA_EXHAUSTED"].includes(data?.error?.code)) {
      onRemaining?.({ webSearches: 0 });
      throw fail("config", "试用的联网查询次数用完了。");
    }
    if (res.status === 404) throw fail("config", "这个试用不含联网查询。");
    if (!res.ok) throw fail("provider", `联网查询服务返回 ${res.status}`);
    const remaining = res.headers.get("X-Gloss-Trial-Remaining");
    if (remaining) {
      try { onRemaining?.(JSON.parse(remaining)); } catch { /* Older gateways may omit usage. */ }
    }
    return (data?.results ?? []).slice(0, count);
  },
  async bocha(query, { key, count, signal }) {
    const data = await call("博查", "https://api.bochaai.com/v1/web-search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, count, summary: true, freshness: "noLimit" }),
    }, signal);
    return (data?.data?.webPages?.value ?? []).map((r) => ({ title: r.name, url: r.url, snippet: r.summary || r.snippet, date: r.datePublished }));
  },
};

/**
 * One search. `setup` is { kind, key?, baseUrl? }; the query is cut to 300 characters.
 * @returns {Promise<{ service: string, results: WebResult[] }>}
 */
export async function searchWith(setup, query, { lang, signal, count = MAX_RESULTS } = {}) {
  const search = SEARCHERS[setup?.kind];
  if (!search) throw fail("config", "不认识这个联网查询服务。");
  const q = clip(query, 300);
  if (!q) throw fail("input", "请输入问题。");
  return { service: setup.name ?? SEARCH_NAMES[setup.kind], results: cleanResults(await search(q, { ...setup, count, lang, signal }), count) };
}
