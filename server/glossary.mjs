// The meeting glossary: terms extracted from the reference documents or added
// by the user, used to translate terms consistently, to correct terms speech
// recognition gets wrong, and for definitions in the transcript.
import { randomUUID } from "node:crypto";
import { readJson, saveJson, settings } from "./config.mjs";
import { glossarySystem } from "./prompts.mjs";
import { completeJson } from "./tasks.mjs";
import { cleanEntry, termKey } from "../src/lib/glossary.mjs";

const MAX_TERMS = 400;
let state = null;

/** @returns {{ entries: import("../src/lib/glossary.mjs").GlossaryEntry[], version: number }} */
export function glossary() {
  state ??= {
    entries: readJson("glossary.json", { entries: [] }).entries ?? [],
    version: 1,
  };
  return state;
}
function store(entries) {
  saveJson("glossary.json", { entries });
  state = { entries, version: (state?.version ?? 0) + 1 };
}

const sameTerm = (entry, key) =>
  termKey(entry.term) === key ||
  (entry.aliases ?? []).some((a) => termKey(a) === key);

/** Adds a term, or edits one (`id`). Edited terms are the user's and win over extraction. */
export function saveTerm(body, id) {
  const clean = cleanEntry(body);
  if (!clean) throw new Error("请填写术语（至少 2 个字）。");
  const entries = [...glossary().entries];
  const at = id ? entries.findIndex((e) => e.id === id) : -1;
  if (id && at < 0) throw new Error("这个术语已不存在。");
  const key = termKey(clean.term);
  const clash = entries.find((e, i) => i !== at && termKey(e.term) === key);
  if (clash) throw new Error(`术语表里已经有「${clash.term}」。`);
  if (at < 0 && entries.length >= MAX_TERMS)
    throw new Error(`术语表最多 ${MAX_TERMS} 条，请先删除一些。`);
  const entry = {
    ...(at >= 0 ? entries[at] : { id: randomUUID(), at: Date.now() }),
    ...clean,
    source: "user",
  };
  if (at >= 0) entries[at] = entry;
  else entries.unshift(entry);
  store(entries);
  return entry;
}

export function deleteTerm(id) {
  store(glossary().entries.filter((e) => e.id !== id));
}

/** A deleted document takes its extracted terms along; edited ones stay. */
export function forgetDocument(docId) {
  const entries = glossary().entries;
  const kept = entries.filter((e) => !(e.source === "doc" && e.docId === docId));
  if (kept.length !== entries.length) store(kept);
}

/** Extracted terms of every document, kept: the user's own terms. */
export function clearExtracted() {
  store(glossary().entries.filter((e) => e.source === "user"));
}

/**
 * Asks the notes model for the key terms of one document and merges them in.
 * @param {{ id: string, name: string, text: string }} doc
 */
export async function extractTerms(doc, signal) {
  const config = settings();
  const result = await completeJson({
    model: config.notesModel,
    system: glossarySystem(config.targetLang),
    user: `DOCUMENT "${doc.name}":\n${doc.text.slice(0, 60_000)}`,
    maxTokens: 4000,
    timeoutMs: 120_000,
    signal,
  });
  const terms = (Array.isArray(result.data?.terms) ? result.data.terms : [])
    .map(cleanEntry)
    .filter(Boolean)
    .slice(0, 60);
  // Merged after the request, so imports running side by side all land.
  const entries = [...glossary().entries];
  let added = 0,
    updated = 0;
  for (const term of terms) {
    const key = termKey(term.term);
    const at = entries.findIndex((e) => sameTerm(e, key));
    if (at >= 0) {
      if (entries[at].source === "user") continue;
      entries[at] = {
        ...entries[at],
        ...term,
        aliases: [...new Set([...(entries[at].aliases ?? []), ...term.aliases])].slice(0, 4),
      };
      updated++;
    } else if (entries.length < MAX_TERMS) {
      entries.push({
        id: randomUUID(),
        ...term,
        source: "doc",
        docId: doc.id,
        docName: doc.name,
        at: Date.now(),
      });
      added++;
    }
  }
  store(entries);
  return {
    added,
    updated,
    usage: result.usage,
    model: result.model,
    totalMs: result.totalMs,
  };
}

/**
 * Vocabulary hint for speech recognition: only Groq's Whisper reads one on
 * OpenRouter (other providers ignore options keyed for another provider).
 */
export function sttHint(names = []) {
  const words = [...names, ...glossary().entries.map((e) => e.term)].slice(0, 40);
  return words.length ? `Vocabulary: ${words.join(", ")}.` : "";
}
