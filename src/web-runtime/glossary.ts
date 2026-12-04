import { cleanEntry, termKey, type GlossaryEntry } from "../lib/glossary.mjs";
import type { WebStorage } from "./storage.ts";
import { apiError } from "./http.ts";

type Glossary = { entries: GlossaryEntry[]; version: number };
type GlossaryDoc = { id: string; name: string };
const maxTerms = 400;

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
  const cleaned = cleanEntry(body);
  if (!cleaned) throw apiError("请填写术语（至少 2 个字）。 / Enter a term with at least two characters.");
  return db.update(["glossary"], (tx) => update(tx, (entries) => {
    const at = id ? entries.findIndex((entry) => entry.id === id) : -1;
    if (id && at < 0) throw apiError("这个术语已不存在。 / Term not found.", 404);
    if (entries.some((entry, i) => i !== at && termKey(entry.term) === termKey(cleaned.term)))
      throw apiError("术语表里已有这个术语。 / This term is already in the glossary.", 409);
    if (at < 0 && entries.length >= maxTerms)
      throw apiError("术语表最多 400 条。 / The glossary supports up to 400 terms.");
    const entry = { ...(entries[at] ?? { id: crypto.randomUUID(), at: Date.now() }), ...cleaned, source: "user" as const };
    if (at < 0) entries.unshift(entry);
    else entries[at] = entry;
  }));
}

export function deleteGlossaryTerms(db: WebStorage, id?: string) {
  return db.update(["glossary"], (tx) => update(tx, (entries) => {
    const kept = entries.filter((entry) => id ? entry.id !== id : entry.source === "user");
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

export function mergeGlossaryTerms(db: WebStorage, doc: GlossaryDoc, terms: unknown[]) {
  return db.update(["documents", "glossary"], async (tx) => {
    let added = 0;
    let updated = 0;
    if (!await tx.get("documents", doc.id)) return { added, updated };
    await update(tx, (entries) => {
      for (const candidate of terms.slice(0, 60)) {
        const term = cleanEntry(candidate);
        if (!term) continue;
        const key = termKey(term.term);
        const found = entries.find((entry) => termKey(entry.term) === key || (entry.aliases ?? []).some((alias) => termKey(alias) === key));
        if (found) {
          if (found.source !== "doc") continue;
          const aliases = [...new Set([...(found.aliases ?? []), ...term.aliases])].slice(0, 4);
          Object.assign(found, term, { aliases });
          updated++;
        } else if (entries.length < maxTerms) {
          entries.push({ ...term, id: crypto.randomUUID(), source: "doc", docId: doc.id, docName: doc.name });
          added++;
        }
      }
    });
    return { added, updated };
  });
}
