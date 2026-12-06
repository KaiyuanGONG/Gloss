import { api, type AiConfig, type AiConfigPatch } from "./ai";
import { tr } from "./i18n";
import { useGlossStore } from "./store";

let saveQueue: Promise<unknown> = Promise.resolve();

/** Saves partial settings serially and reflects each acknowledged write. */
export function saveConfig(patch: AiConfigPatch | ((config: AiConfig) => AiConfigPatch)): Promise<AiConfig> {
  const run = saveQueue.then(async () => {
    let body: AiConfigPatch;
    if (typeof patch === "function") {
      const config = useGlossStore.getState().config;
      if (!config) throw new Error(tr("设置仍在加载，请重试。", "Settings are still loading. Try again."));
      body = patch(config);
    } else body = patch;
    const next = await api<AiConfig>("/api/config", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    useGlossStore.setState({ config: next, aiAvailable: next.available });
    return next;
  });
  saveQueue = run.catch(() => {});
  return run;
}
