import { cleanExtractedCandidates, termKey } from "../lib/glossary.mjs";
import { normalizePresetId } from "../lib/meeting-presets.mjs";
import { hasArchiveContent, openSession, writeSession } from "../lib/session-merge.mjs";
import { createAiRoutes } from "./ai-routes.ts";
import { browserAsset, isBrowserAsset, liveScreenKey } from "./assets.ts";
import { createDocuments } from "./documents.ts";
import { batchUpsertGlossaryTerms, deleteGlossaryTerms, mergeGlossaryTerms, readGlossary, saveGlossaryTerm } from "./glossary.ts";
import { apiError, errorBody, json } from "./http.ts";
import { createMeetings } from "./meetings.ts";
import { createProviders } from "./providers.ts";
import { createIndexedStorage, type WebStorage } from "./storage.ts";
import { screensToKeep } from "../lib/screen-keep.mjs";
import { speechBus } from "../lib/speech/bus.mjs";
import {
  createSpeechEngine,
  hasSpeechEngine,
  listSpeechEngines,
  registerSpeechEngine,
} from "../lib/speech/registry.mjs";

type RuntimeOptions = {
  db?: WebStorage;
  fetch?: typeof fetch;
  gateway?: string;
  location?: Pick<Location, "href">;
  history?: Pick<History, "replaceState">;
  assetWorker?: () => Promise<void>;
  onInviteError?: (message: string) => void;
};

export function createWebRuntime({
  db = createIndexedStorage(),
  fetch: fetcher = globalThis.fetch.bind(globalThis),
  gateway = "https://try.meetgloss.com/v1",
  location,
  history,
  assetWorker,
  onInviteError,
}: RuntimeOptions = {}) {
  const providers = createProviders(db, { fetch: fetcher, gateway });
  const documents = createDocuments(db, { providers });
  const meetings = createMeetings(db, documents);
  const ai = createAiRoutes({
    providers, db, documents, historyHits: meetings.historyHits,
    glossary: async () => (await readGlossary(db)).entries,
    saveScreen: (id, image, thumb) => db.update(["screens"], async (tx) => {
      await tx.put("screens", liveScreenKey(id), image);
      if (thumb) await tx.put("screens", liveScreenKey(`${id}-thumb`), thumb);
      const recent = (await tx.get<string[]>("screens", "meta/live-index")) ?? [];
      const ids = [...recent.filter((entry) => entry !== id), id];
      for (const expired of ids.slice(0, -400)) {
        await tx.delete("screens", liveScreenKey(expired));
        await tx.delete("screens", liveScreenKey(`${expired}-thumb`));
      }
      await tx.put("screens", "meta/live-index", ids.slice(-400));
    }),
    readScreen: (id) => db.get<Blob>("screens", liveScreenKey(id)),
  });
  let starting: Promise<void> | undefined;
  function initialize() {
    starting ??= Promise.all([
      location && history ? providers.activate(location, history).catch((error: unknown) => onInviteError?.(errorBody(error).error)) : undefined,
      assetWorker?.().catch(() => {}),
    ]).then(() => {});
    return starting;
  }

  async function local(request: Request, path: string): Promise<Response | undefined> {
    const method = request.method;
    if (method === "GET" && isBrowserAsset(path)) return browserAsset(db, path);
    if (path === "/api/session" && method === "GET") return json((await db.get("session", "active")) ?? null);
    const opening = path === "/api/session/open" && method === "POST";
    if (opening || (path === "/api/session" && method === "PUT") || (path === "/api/session/flush" && method === "POST")) {
      const body = await request.json();
      return db.update(opening ? ["session"] : ["session", "meetings", "documents", "screens", "glossary", "settings"], async (tx) => {
        const previous = await tx.get("session", "active");
        const { session, active, overflow } = opening
          ? { session: openSession(previous, body.meetingId), active: true }
          : writeSession(previous, body);
        if (previous !== session) {
          const archive = session._archive;
          if (!opening && ((overflow && hasArchiveContent(overflow)) || (archive && hasArchiveContent(session) && (archive.waiting || await tx.get("meetings", session.meetingId))))) {
            const config = archive ?? await tx.get<{ saveScreens?: boolean }>("settings", "config");
            await meetings.archiveInTransaction(tx, {
              id: session.meetingId, session: { ...archive, ...(overflow ?? session) },
              checkpointOnly: true, saveScreens: !!config?.saveScreens,
            }, archive?.ui ?? (request.headers.get("X-Gloss-Lang") === "en" ? "en" : "zh"), false);
            if (archive?.waiting) delete archive.waiting;
          }
          await tx.put("session", "active", session);
        }
        return json(opening ? session : { ok: true, active });
      });
    }
    if (path === "/api/glossary/extract" && method === "POST") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const docId = typeof body?.docId === "string" ? body.docId.trim() : "";
      const preview = body?.preview === true;
      const presetId = typeof body?.presetId === "string" ? body.presetId.trim() : "";
      if (presetId && !normalizePresetId(presetId)) {
        throw apiError("无效的常用方案编号。 / Invalid preset ID.");
      }
      const sources = (await documents.list()).filter((d) => d.text?.trim() && (!docId || d.id === docId));
      if (!sources.length) throw apiError("没有可以提取术语的资料。 / No documents to extract terms from.");
      let added = 0;
      let updated = 0;
      let cost = 0;
      const seen = new Set<string>();
      const candidates: ReturnType<typeof cleanExtractedCandidates> = [];
      for (const doc of sources) {
        request.signal.throwIfAborted();
        const { terms, usage } = await ai.extractGlossary({ id: doc.id, name: doc.name, text: doc.text }, request.signal,
          request.headers.get("X-Gloss-Lang") === "en" ? "en" : "zh");
        const docCandidates = cleanExtractedCandidates(terms, doc);
        for (const candidate of docCandidates) {
          const key = termKey(candidate.term);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          candidates.push(candidate);
        }
        if (!preview) {
          const merged = await mergeGlossaryTerms(db, doc, docCandidates, presetId);
          added += merged.added;
          updated += merged.updated;
        }
        cost += usage?.cost ?? 0;
      }
      return json({ ...await readGlossary(db), added, updated, cost, candidates });
    }
    if (path === "/api/glossary/batch" && method === "POST") {
      return json(await batchUpsertGlossaryTerms(db, await request.json()));
    }
    const glossary = path.match(/^\/api\/glossary(?:\/([\w-]+))?$/);
    if (glossary) {
      const id = glossary[1];
      if (!id && method === "GET") return json(await readGlossary(db));
      if (method === "DELETE") {
        const presetId = new URL(request.url).searchParams.get("presetId") ?? undefined;
        return json(await deleteGlossaryTerms(db, id, presetId));
      }
      if ((!id && method === "POST") || (id && method === "PUT"))
        return json(await saveGlossaryTerm(db, await request.json(), id));
    }
    if (path === "/api/screens" && method === "DELETE") {
      await db.update(["screens"], async (tx) => {
        for (const key of await tx.keys("screens")) {
          if (key.startsWith("live/")) await tx.delete("screens", key);
        }
        await tx.delete("screens", "meta/live-index");
      });
      return json({ ok: true });
    }
    if (path === "/api/screens/sizes" && method === "POST") {
      const { screens } = await request.json();
      const cards = Array.isArray(screens) ? screens.slice(-400).filter((s) => typeof s?.id === "string") : [];
      const images = await Promise.all(screensToKeep(cards).keep.map((id) => db.get<Blob>("screens", liveScreenKey(id))));
      return json({ count: images.filter(Boolean).length, bytes: images.reduce((total, image) => total + (image?.size ?? 0), 0) });
    }
    if (path === "/api/library" && method === "GET") {
      const dir = request.headers.get("X-Gloss-Lang") === "en" ? "This browser" : "当前浏览器";
      return json({ dir, defaultDir: dir, fixed: true, custom: false, synced: false });
    }
    if (path.startsWith("/api/library/") || path === "/api/library")
      throw apiError("会议保存在当前浏览器，文件夹操作仅在桌面版可用。 / Meetings are stored in this browser. Folder controls are available in the desktop app.", 409, "config");
  }

  async function request(url: string, init?: RequestInit): Promise<Response> {
    try {
      const base = location?.href ?? "https://app.meetgloss.com/";
      const target = new URL(url, base);
      const { pathname: path } = target;
      if (target.origin !== new URL(base).origin || !path.startsWith("/api/"))
        throw apiError("无效的浏览器 API 地址。 / Invalid browser API address.", 404);
      const input = new Request(target, init);
      input.signal.throwIfAborted();
      if (path === "/api/config" && input.method === "GET") await initialize();
      input.signal.throwIfAborted();
      return await local(input, path) ??
        await providers.route(input, path) ??
        await documents.route(input, path) ??
        await meetings.route(input, path, ai) ??
        await ai.route(input, path) ??
        json({ error: "此浏览器 API 不可用。 / This browser API is unavailable.", kind: "input" }, 404);
    } catch (error) {
      if (init?.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
      if (error instanceof SyntaxError) return json({ error: "无效的 JSON。 / Invalid JSON.", kind: "input" }, 400);
      const { status, ...failure } = errorBody(error);
      return json(failure, status);
    }
  }

  return {
    request,
    initialize,
    speech: {
      bus: speechBus,
      registerEngine: registerSpeechEngine,
      createEngine: createSpeechEngine,
      hasEngine: hasSpeechEngine,
      listEngines: listSpeechEngines,
    },
  };
}

async function registerAssetWorker() {
  const serviceWorker = navigator.serviceWorker;
  if (!serviceWorker) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      serviceWorker.removeEventListener("controllerchange", finish);
      resolve();
    };
    const timer = setTimeout(finish, 2500);
    serviceWorker.addEventListener("controllerchange", finish, { once: true });
    void serviceWorker.register("/web-assets-worker.js", { type: "module" })
      .then(() => { if (serviceWorker.controller) finish(); }, finish);
  });
}

let webRuntime: ReturnType<typeof createWebRuntime> | undefined;
export async function reachWebRuntime(url: string, init: RequestInit) {
  webRuntime ??= createWebRuntime({
    gateway: import.meta.env?.VITE_INVITE_GATEWAY || "https://try.meetgloss.com/v1",
    location: window.location,
    history: window.history,
    assetWorker: registerAssetWorker,
    onInviteError: (message) => { void import("sonner").then(({ toast }) => toast.error(message)).catch(() => {}); },
  });
  return webRuntime.request(url, init);
}
