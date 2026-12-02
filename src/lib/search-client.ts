import { api, type AiConfig } from "./ai";
import { useGlossStore } from "./store";

/** Sets up the web search service (saved at once, like the AI services); `kind: ""` removes it. */
export async function saveSearch(body: { kind: string; key?: string; baseUrl?: string }) {
  const next = await api<AiConfig>("/api/search", { method: "PUT", body: JSON.stringify(body) });
  useGlossStore.setState({ config: next, aiAvailable: next.available });
  return next;
}

/** One real search, to see that the service answers; it counts against the service's allowance. */
export const checkSearch = () =>
  api<{ ok: true; service: string; count: number; ms: number }>("/api/search/check", { method: "POST" });
