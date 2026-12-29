import { api, type AiConfig } from "./ai";
import { useGlossStore } from "./store";

/** An invitation can only use its sponsored search route, including on an older gateway. */
export function availableSearch(config: AiConfig | null) {
  const search = config?.search;
  if (!config || config.privacy || !search?.usable) return null;
  if (!config.inviteService) return search.kind === "trial" ? null : search;
  const invite = config.providers.find((p) => p.id === config.inviteService);
  if (!invite?.inviteExpiresAt || Date.parse(invite.inviteExpiresAt) <= Date.now()) return null;
  return search.kind === "trial" ? search : null;
}

// Status can change after a search or when the invitation host adjusts an allowance.
let searchRefresh = 0;
export async function refreshInvitationSearch(config: AiConfig | null) {
  if (!config?.inviteService || config.privacy || useGlossStore.getState().config?.providers !== config.providers) return;
  const sequence = ++searchRefresh;
  const next = await api<AiConfig>("/api/config");
  const current = useGlossStore.getState().config;
  if (!current || sequence !== searchRefresh || current.providers !== config.providers || current.privacy ||
      next.inviteService !== current.inviteService || next.search?.kind !== "trial") return;
  const active = current.providers.find(p => p.id === current.inviteService);
  const refreshed = next.providers.find(p => p.id === next.inviteService);
  if (active && refreshed && (active.inviteExpiresAt !== refreshed.inviteExpiresAt || active.usable !== refreshed.usable ||
      active.defaults.deep !== refreshed.defaults.deep || current.inviteDeepModel !== next.inviteDeepModel ||
      JSON.stringify(active.invite?.deepChoices) !== JSON.stringify(refreshed.invite?.deepChoices))) {
    useGlossStore.setState({ config: next, aiAvailable: next.available });
    return;
  }
  if (next.search.status !== current.search?.status || next.search.provider !== current.search?.provider ||
      next.search.usable !== current.search?.usable || next.search.name !== current.search?.name)
    useGlossStore.setState({ config: { ...current, search: next.search } });
}

/** Sets up the web search service (saved at once, like the AI services); `kind: ""` removes it. */
export async function saveSearch(body: { kind: string; key?: string; baseUrl?: string }) {
  const next = await api<AiConfig>("/api/search", { method: "PUT", body: JSON.stringify(body) });
  useGlossStore.setState({ config: next, aiAvailable: next.available });
  return next;
}

/** One real search, to see that the service answers; it counts against the service's allowance. */
export const checkSearch = () =>
  api<{ ok: true; service: string; count: number; ms: number }>("/api/search/check", { method: "POST" });
