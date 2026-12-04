import { cleanResults, SEARCH_NAMES } from "../../server/search-services.mjs";
import type { WebResult } from "../lib/ai.ts";
import { fields, inputError, type DirectSearch } from "./provider-settings.ts";
import { jsonPost, responseData, type Send } from "./provider-transport.ts";

type SearchSetup = { kind: DirectSearch | "trial"; key: string; baseUrl?: string; name: string };
export type SearchOptions = { signal?: AbortSignal; lang?: string };

function array(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(fields) : [];
}

export async function searchService(
  send: Send, setup: SearchSetup, query: string, opts: SearchOptions = {}, usage?: (response: Response) => void,
): Promise<{ service: string; results: WebResult[] }> {
  query = query.replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, 300);
  if (!query) throw inputError(opts.lang, "请输入搜索内容。", "Enter a search query.");
  const { signal, lang } = opts;
  const auth = setup.key ? { Authorization: "Bearer " + setup.key } : undefined;
  const post = (url: string, body: unknown) => send(url, jsonPost(body, signal, auth), lang, 10_000);
  const get = (url: string, headers?: Record<string, string>) => send(url, { signal, headers }, lang, 10_000);
  const body = (response: Response) => responseData(response, lang);
  let candidates: unknown;
  switch (setup.kind) {
    case "trial": {
      const response = await post(`${setup.baseUrl}/search`, { query });
      usage?.(response);
      candidates = (await body(response)).results;
      break;
    }
    case "brave": {
      const params = new URLSearchParams({ q: query, count: "5" });
      const data = await body(await get(`https://api.search.brave.com/res/v1/web/search?${params}`, { "X-Subscription-Token": setup.key }));
      candidates = array(fields(data.web).results).map((r) => ({ title: r.title, url: r.url, snippet: r.description, date: r.age }));
      break;
    }
    case "searxng": {
      const params = new URLSearchParams({ q: query, format: "json" });
      const data = await body(await get(`${setup.baseUrl}/search?${params}`, auth));
      candidates = array(data.results).map((r) => ({ title: r.title, url: r.url, snippet: r.content, date: r.publishedDate }));
      break;
    }
    case "deepseek": {
      const data = await body(await post("https://api.deepseek.com/v1/tools/search", { query: [...query].slice(0, 128).join(""), count: 5 }));
      candidates = array(data.results).map((r) => ({ title: r.title, url: r.url, snippet: r.summary || r.snippet, date: r.date }));
      break;
    }
    case "bocha": {
      const data = await body(await post("https://api.bochaai.com/v1/web-search", { query, count: 5, summary: true, freshness: "noLimit" }));
      candidates = array(fields(fields(data.data).webPages).value).map((r) => ({ title: r.name, url: r.url, snippet: r.summary || r.snippet, date: r.datePublished }));
      break;
    }
    case "tavily": {
      const data = await body(await post("https://api.tavily.com/search", { query, max_results: 5, search_depth: "basic", include_answer: false }));
      candidates = array(data.results).map((r) => ({ title: r.title, url: r.url, snippet: r.content, date: r.published_date }));
    }
  }
  return { service: setup.name, results: cleanResults(candidates) };
}

export const isSearch = (kind: string): kind is DirectSearch => Object.hasOwn(SEARCH_NAMES, kind);
export const searchName = (kind: DirectSearch) => (SEARCH_NAMES as Record<DirectSearch, string>)[kind];
