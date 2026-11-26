import { api, type AiConfig } from "./ai";
import { useGlossStore } from "./store";

/** Saves part of the settings and keeps the store in sync. */
export async function saveConfig(patch: Partial<AiConfig>) {
  const next = await api<AiConfig>("/api/config", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
  useGlossStore.setState({ config: next, aiAvailable: next.available });
  return next;
}
