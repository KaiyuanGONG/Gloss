import { api, type AiConfig } from "./ai";
import { useGlossStore } from "./store";

let saveQueue: Promise<unknown> = Promise.resolve();
let latestSeq = 0;

/** Saves part of the settings serially and keeps the store in sync with the latest save. */
export function saveConfig(patch: Partial<AiConfig>): Promise<AiConfig> {
  const seq = ++latestSeq;
  const run = saveQueue.then(async () => {
    const next = await api<AiConfig>("/api/config", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
    if (seq === latestSeq) useGlossStore.setState({ config: next, aiAvailable: next.available });
    return next;
  });
  saveQueue = run.catch(() => {});
  return run;
}
