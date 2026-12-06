import { json } from "./http.ts";
import type { WebStorage } from "./storage.ts";

export const liveScreenKey = (id: string) => `live/${id}`;
export const savedScreenKey = (meeting: string, file: string) => `meeting/${meeting}/${file}`;
/**
 * A saved meeting's recording (audio.webm…) sits beside its screenshots, under
 * the same meeting/<id>/ prefix, so deleting the meeting deletes it too.
 */
export const savedAudioKey = savedScreenKey;

export function isBrowserAsset(path: string) {
  return path === "/api/health" || /^\/api\/(?:screens\/[^/]+|meetings\/[\w-]+\/screens\/[^/]+)$/.test(path);
}

export async function browserAsset(db: WebStorage, path: string) {
  if (path === "/api/health") return json({ app: "gloss-web", ready: true });
  const live = path.match(/^\/api\/screens\/([\w-]+)\.jpg$/);
  const archived = path.match(/^\/api\/meetings\/([\w-]+)\/(screens\/\d{3,5}\.jpg)$/);
  const key = live ? liveScreenKey(live[1]) : archived ? savedScreenKey(archived[1], archived[2]) : "";
  const blob = key && await db.get<Blob>("screens", key);
  return blob ? new Response(blob, { headers: { "Content-Type": blob.type || "image/jpeg", "Cache-Control": "no-store" } })
    : json({ error: "画面不存在。 / Screen not found.", kind: "input" }, 404);
}
