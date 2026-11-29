import { api } from "./ai";
import { useGlossStore } from "./store";

/** Where saved meetings are kept (server/library.mjs). */
export type LibraryInfo = {
  dir: string;
  defaultDir: string;
  /** Set by the GLOSS_LIBRARY_DIR environment variable; the app cannot change it. */
  fixed: boolean;
  custom: boolean;
  /** The path looks like a folder a sync service uploads. */
  synced: boolean;
};
export const readLibrary = () => api<LibraryInfo>("/api/library");
/** "" goes back to the default place. The library page reads the new place again. */
export async function moveLibrary(dir: string) {
  const info = await api<LibraryInfo>("/api/library", { method: "PUT", body: JSON.stringify({ dir }) });
  useGlossStore.setState((s) => ({ libraryVersion: s.libraryVersion + 1 }));
  return info;
}
/** Shows the library, or one meeting's folder, in the system's file manager. */
export const openLibraryFolder = (id?: string) =>
  api<{ opened: string }>("/api/library/open", { method: "POST", body: JSON.stringify(id ? { id } : {}) });

/** "3.4 MB", "820 KB". */
export function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
