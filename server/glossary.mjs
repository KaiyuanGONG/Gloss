// The meeting glossary: terms extracted from the reference documents or added
// by the user, used to translate terms consistently, to correct terms speech
// recognition gets wrong, and for definitions in the transcript.
import { sanitizeKeywords } from "../src/lib/speech/transcription-hints.mjs";
import { randomUUID } from "node:crypto";
import { readJson, saveJson, settings } from "./config.mjs";
import { glossarySystem } from "./prompts.mjs";
import { completeJson } from "./tasks.mjs";
import {
  activeGlossaryEntries,
  cleanEntry,
  cleanExtractedCandidates,
  MAX_GLOSSARY_TERMS,
  mergeBatchEntries,
  parseGlossaryText,
  termKey,
} from "../src/lib/glossary.mjs";
import { normalizePresetId } from "../src/lib/meeting-presets.mjs";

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

function validatedPresetId(raw) {
  if (raw === undefined || raw === null || raw === "") return "";
  const id = normalizePresetId(raw);
  if (!id) throw new Error("无效的常用方案编号。");
  return id;
}

/** Adds a term, or edits one (`id`). Edited terms are the user's and win over extraction. */
export function saveTerm(body, id) {
  const clean = cleanEntry(body);
  if (!clean) throw new Error("请填写术语（至少 2 个字）。");
  const entries = [...glossary().entries];
  const at = id ? entries.findIndex((e) => e.id === id) : -1;
  if (id && at < 0) throw new Error("这个术语已不存在。");
  const targetScope =
    body?.presetId === undefined && at >= 0
      ? normalizePresetId(entries[at].presetId)
      : validatedPresetId(body?.presetId);
  const key = termKey(clean.term);
  const clash = entries.find(
    (e, i) => i !== at && termKey(e.term) === key && normalizePresetId(e.presetId) === targetScope,
  );
  if (clash) throw new Error(`术语表里已经有「${clash.term}」。`);
  if (at < 0 && entries.length >= MAX_GLOSSARY_TERMS)
    throw new Error(`术语表最多 ${MAX_GLOSSARY_TERMS} 条，请先删除一些。`);
  const entry = {
    ...(at >= 0 ? entries[at] : { id: randomUUID(), at: Date.now() }),
    ...clean,
    source: "user",
    ...(targetScope ? { presetId: targetScope } : {}),
  };
  if (!targetScope) delete entry.presetId;
  if (at >= 0) entries[at] = entry;
  else entries.unshift(entry);
  store(entries);
  return entry;
}

/** Batch upserts parsed text lines and/or structured entries, preserving existing definitions. */
export function batchUpsertTerms(body = {}) {
  const presetId = validatedPresetId(body?.presetId);
  const fromText = typeof body?.text === "string" ? parseGlossaryText(body.text) : [];
  const fromEntries = Array.isArray(body?.entries) ? body.entries : [];
  const items = [...fromText, ...fromEntries];
  if (!items.some((item) => cleanEntry(item))) {
    throw new Error("没有可导入的有效术语（每条至少 2 个字）。");
  }
  const current = glossary().entries;
  const source = body?.source === "doc" ? "doc" : "user";
  const merged = mergeBatchEntries(current, items, {
    presetId,
    source,
    makeId: () => randomUUID(),
  });
  if (merged.added === 0 && merged.updated === 0 && current.length >= MAX_GLOSSARY_TERMS) {
    throw new Error(`术语表最多 ${MAX_GLOSSARY_TERMS} 条，请先删除一些。`);
  }
  if (merged.added > 0 || merged.updated > 0) store(merged.entries);
  return {
    added: merged.added,
    updated: merged.updated,
    skipped: merged.skipped,
    ...glossary(),
  };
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

/** Removes terms bound to a deleted preset while keeping global terms intact. */
export function forgetPreset(presetId) {
  const id = normalizePresetId(presetId);
  if (!id) return;
  const entries = glossary().entries;
  const kept = entries.filter((e) => normalizePresetId(e.presetId) !== id);
  if (kept.length !== entries.length) store(kept);
}

/** Extracted terms of every document (or one scope), kept: the user's own terms. */
export function clearExtracted(presetId) {
  const scope = presetId === "global" ? "global" : normalizePresetId(presetId);
  store(
    glossary().entries.filter((e) => {
      if (e.source === "user") return true;
      if (scope === "global") return Boolean(normalizePresetId(e.presetId));
      if (scope) return normalizePresetId(e.presetId) !== scope;
      return false;
    }),
  );
}

/**
 * Asks the notes model for the key terms of one document and optionally merges them in.
 * @param {{ id: string, name: string, text: string }} doc
 * @param {AbortSignal} [signal]
 * @param {{ preview?: boolean, presetId?: string }} [options]
 */
export async function extractTerms(doc, signal, { preview = false, presetId = "" } = {}) {
  const scope = validatedPresetId(presetId);
  const config = settings();
  const result = await completeJson({
    model: config.notesModel,
    system: glossarySystem(config.targetLang),
    user: `DOCUMENT "${doc.name}":\n${doc.text.slice(0, 60_000)}`,
    maxTokens: 4000,
    timeoutMs: 120_000,
    signal,
  });
  const candidates = cleanExtractedCandidates(result.data?.terms, doc);
  if (preview) {
    return {
      candidates,
      added: 0,
      updated: 0,
      usage: result.usage,
      model: result.model,
      totalMs: result.totalMs,
    };
  }
  // Merged after the request, so imports running side by side all land.
  const merged = mergeBatchEntries(glossary().entries, candidates, {
    presetId: scope,
    source: "doc",
    docId: doc.id,
    docName: doc.name,
    preserveUser: true,
    makeId: () => randomUUID(),
  });
  if (merged.added > 0 || merged.updated > 0) store(merged.entries);
  return {
    added: merged.added,
    updated: merged.updated,
    candidates,
    usage: result.usage,
    model: result.model,
    totalMs: result.totalMs,
  };
}

/**
 * Vocabulary hint for speech recognition: only Groq's Whisper reads one on
 * OpenRouter (other providers ignore options keyed for another provider).
 */
export function sttHint(names = [], activePresetId = settings().activePresetId, v2 = false) {
  const active = activeGlossaryEntries(glossary().entries, activePresetId);
  const terms = active.map((e) => e.term);
  const words = v2 ? sanitizeKeywords(terms, { myNames: names }) : [...names, ...terms].slice(0, 40);
  return words.length ? `Vocabulary: ${words.join(", ")}.` : "";
}
