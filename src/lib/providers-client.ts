import { api, type AiConfig, type Provider, type ProviderCaps, type ProviderDefaults, type ProviderKind } from "./ai";
import { useGlossStore } from "./store";

export type Slot = keyof ProviderDefaults;
/** What a service said when asked for its model list. */
export type CheckResult =
  | {
      ok: true;
      /** The service has no model list; model IDs are typed in. */
      noList?: boolean;
      models: number;
      lists: Record<Slot, string[]>;
      caps: ProviderCaps;
      suggested: ProviderDefaults;
    }
  | { ok: false; code: "auth" | "network" | "other"; message: string };

export type ServiceDraft = {
  id?: string;
  preset?: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string;
  key?: string;
  defaults?: ProviderDefaults;
  caps?: Partial<ProviderCaps>;
};

const keep = (next: AiConfig) => {
  useGlossStore.setState({ config: next, aiAvailable: next.available });
  return next;
};
const send = (url: string, method: string, body?: unknown) =>
  api<AiConfig & { created?: string }>(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Asks the service for its model list only; nothing is charged. */
export const checkService = (draft: Partial<ServiceDraft>) =>
  api<CheckResult>("/api/providers/check", { method: "POST", body: JSON.stringify(draft) });
export async function createService(draft: ServiceDraft) {
  const next = await send("/api/providers", "POST", draft);
  keep(next);
  return next.created ?? "";
}
export async function activateInvitation(invitation: string) {
  const next = await send("/api/invites/redeem", "POST", { invitation });
  keep(next);
  return next.created ?? "";
}
export const updateService = async (id: string, patch: Partial<ServiceDraft>) =>
  keep(await send(`/api/providers/${encodeURIComponent(id)}`, "PUT", patch));
export const deleteService = async (id: string) => keep(await send(`/api/providers/${encodeURIComponent(id)}`, "DELETE"));

/** The four things a service can do, in the order they are shown. */
export const CAPS: { cap: keyof ProviderCaps; slot: Slot; zh: string; en: string }[] = [
  { cap: "text", slot: "chat", zh: "文字", en: "Text" },
  { cap: "vision", slot: "vision", zh: "看图", en: "Vision" },
  { cap: "stt", slot: "stt", zh: "听写", en: "Speech" },
  { cap: "embed", slot: "embed", zh: "向量", en: "Embeddings" },
];
export const capsOfProvider = (provider: Provider) => CAPS.filter((c) => provider.caps[c.cap]);
