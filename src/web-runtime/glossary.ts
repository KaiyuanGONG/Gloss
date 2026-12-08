import {
  cleanEntry,
  MAX_GLOSSARY_TERMS,
  mergeBatchEntries,
  parseGlossaryText,
  termKey,
  type GlossaryEntry,
} from "../lib/glossary.mjs";
import { normalizePresetId } from "../lib/meeting-presets.mjs";
import type { WebStorage } from "./storage.ts";
import { apiError } from "./http.ts";

type Glossary = { entries: GlossaryEntry[]; version: number };
type GlossaryDoc = { id: string; name: string };

function validatedPresetId(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return "";
  const id = normalizePresetId(raw);
  if (!id) throw apiError("无效的常用方案编号。 / Invalid preset ID.");
  return id;
}

export async function readGlossary(db: WebStorage): Promise<Glossary> {
  return (await db.get<Glossary>("glossary", "state")) ?? { entries: [], version: 1 };
}

async function update(db: WebStorage, fn: (entries: GlossaryEntry[]) => void): Promise<Glossary> {
  const state = await readGlossary(db);
  fn(state.entries);
  state.version += 1;
  await db.put("glossary", "state", state);
  return state;
}

export function saveGlossaryTerm(db: WebStorage, body: unknown, id?: string) {
  const fields = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const cleaned = cleanEntry(body);
  if (!cleaned) throw apiError("请填写术语（至少 2 个字）。 / Enter a term with at least two characters.");
  const explicitScope = fields.presetId === undefined ? undefined : validatedPresetId(fields.presetId);
  return db.update(["glossary"], (tx) => update(tx, (entries) => {
    const at = id ? entries.findIndex((entry) => entry.id === id) : -1;
    if (id && at < 0) throw apiError("这个术语已不存在。 / Term not found.", 404);
    const targetScope = explicitScope === undefined && at >= 0 ? normalizePresetId(entries[at].presetId) : (explicitScope ?? "");
    if (entries.some((entry, i) => i !== at && termKey(entry.term) === termKey(cleaned.term) && normalizePresetId(entry.presetId) === targetScope))
      throw apiError("术语表里已有这个术语。 / This term is already in the glossary.", 409);
    if (at < 0 && entries.length >= MAX_GLOSSARY_TERMS)
      throw apiError("术语表最多 400 条。 / The glossary supports up to 400 terms.");
    const entry: GlossaryEntry = {
      ...(entries[at] ?? { id: crypto.randomUUID(), at: Date.now() }),
      ...cleaned,
      source: "user" as const,
      ...(targetScope ? { presetId: targetScope } : {}),
    };
    if (!targetScope) delete entry.presetId;
    if (at < 0) entries.unshift(entry);
    else entries[at] = entry;
  }));
}

export function batchUpsertGlossaryTerms(db: WebStorage, body: unknown) {
  const raw = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const presetId = validatedPresetId(raw.presetId);
  const fromText = typeof raw.text === "string" ? parseGlossaryText(raw.text) : [];
  const fromEntries = Array.isArray(raw.entries) ? raw.entries : [];
  const items = [...fromText, ...fromEntries];
  if (!items.some((item) => cleanEntry(item)))
    throw apiError("没有可导入的有效术语（每条至少 2 个字）。 / No valid terms to import (each term needs at least 2 characters).");
  const source = raw.source === "doc" ? "doc" : "user";
  return db.update(["glossary"], async (tx) => {
    const state = await readGlossary(tx);
    const merged = mergeBatchEntries(state.entries, items, {
      presetId,
      source,
      makeId: () => crypto.randomUUID(),
    });
    if (merged.added === 0 && merged.updated === 0 && state.entries.length >= MAX_GLOSSARY_TERMS)
      throw apiError("术语表最多 400 条。 / The glossary supports up to 400 terms.");
    const nextState = merged.added > 0 || merged.updated > 0
      ? { entries: merged.entries, version: state.version + 1 }
      : state;
    if (nextState !== state) await tx.put("glossary", "state", nextState);
    return { ...nextState, added: merged.added, updated: merged.updated, skipped: merged.skipped };
  });
}

export function deleteGlossaryTerms(db: WebStorage, id?: string, presetId?: string) {
  const scope = presetId === "global" ? "global" : normalizePresetId(presetId);
  return db.update(["glossary"], (tx) => update(tx, (entries) => {
    const kept = entries.filter((entry) => {
      if (id) return entry.id !== id;
      if (entry.source === "user") return true;
      if (scope === "global") return Boolean(normalizePresetId(entry.presetId));
      if (scope) return normalizePresetId(entry.presetId) !== scope;
      return false;
    });
    entries.splice(0, entries.length, ...kept);
  }));
}

/** Call inside the same transaction that deletes the document. */
export async function forgetGlossaryDocument(tx: WebStorage, docId: string) {
  const state = await readGlossary(tx);
  const entries = state.entries.filter((entry) => entry.source !== "doc" || entry.docId !== docId);
  if (entries.length !== state.entries.length)
    await tx.put("glossary", "state", { entries, version: state.version + 1 });
}

/** Call inside the same transaction that deletes a preset. */
export async function forgetGlossaryPreset(tx: WebStorage, presetId: string) {
  const id = normalizePresetId(presetId);
  if (!id) return;
  const state = await readGlossary(tx);
  const entries = state.entries.filter((entry) => normalizePresetId(entry.presetId) !== id);
  if (entries.length !== state.entries.length)
    await tx.put("glossary", "state", { entries, version: state.version + 1 });
}

export function mergeGlossaryTerms(db: WebStorage, doc: GlossaryDoc, terms: unknown[], presetId = "") {
  const scope = validatedPresetId(presetId);
  return db.update(["documents", "glossary"], async (tx) => {
    let added = 0;
    let updated = 0;
    if (!await tx.get("documents", doc.id)) return { added, updated };
    await update(tx, (entries) => {
      const merged = mergeBatchEntries(entries, terms.slice(0, 60), {
        presetId: scope,
        source: "doc",
        docId: doc.id,
        docName: doc.name,
        preserveUser: true,
        makeId: () => crypto.randomUUID(),
      });
      added = merged.added;
      updated = merged.updated;
      if (added > 0 || updated > 0) entries.splice(0, entries.length, ...merged.entries);
    });
    return { added, updated };
  });
}
