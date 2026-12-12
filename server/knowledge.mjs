import { randomUUID } from "node:crypto";
import { readJson, saveJson, providerKey, settings } from "./config.mjs";
import { allowed, registerCloudAbort } from "./llm.mjs";
import { compatEmbed } from "./openai-compat.mjs";
import { openrouterBase } from "./openrouter.mjs";
import { dropScanFiles, extendScanFiles, scanSummary, scanText } from "./document-scans.mjs";

export const MAX_DOC_CHARS = 400_000;
const stop = new Set(
  "the and are was were for with from this that what which how when why does have has can could would will should about please tell me you your our they their into a an is of to in on it we be".split(
    " ",
  ),
);
const concepts = [
  ["price", "pricing", "cost", "fee", "费用", "价格", "报价", "收费"],
  ["uptime", "sla", "availability", "可用性", "可用率", "在线率"],
  ["refund", "credit", "赔偿", "补偿", "退款", "抵扣"],
  ["deploy", "deployment", "installation", "部署", "安装"],
  ["experience", "background", "经历", "经验", "背景"],
  ["timeline", "schedule", "delivery", "周期", "交付", "时间"],
  ["security", "encryption", "安全", "加密"],
];
export function tokenize(text) {
  const words = (
    text.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) || []
  ).flatMap((w) => {
    if (/^[\u4e00-\u9fff]/.test(w))
      return w.length === 1
        ? [w]
        : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2));
    return [w.replace(/(?:ing|ed|s)$/, "")];
  });
  return words.filter((w) => w.length > 1 && !stop.has(w));
}
export function chunkText(text, size = 1000, overlap = 150) {
  const out = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) {
      const boundary = Math.max(
        text.lastIndexOf("\n", end),
        text.lastIndexOf(". ", end),
        text.lastIndexOf("。", end),
      );
      if (boundary > start + size * 0.55) end = boundary + 1;
    }
    const excerpt = text.slice(start, end).trim();
    if (excerpt) out.push({ excerpt, offset: start });
    if (end === text.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return out;
}
export function documents() {
  return readJson("documents.json", []);
}
/**
 * Documents for the page, without their vectors. `indexStale`: indexed by
 * another embedding model than the one in use, so searched by keywords until
 * it is indexed again.
 */
export function publicDocs() {
  const tag = embedConfig()?.tag;
  return documents().map(({ vectors, index, scanData, indexPending, ...doc }) => ({
    ...doc, ...(scanData ? { scan: scanSummary(scanData) } : {}),
    ...(tag && indexPending ? { indexStale: true } : {}),
    ...(tag && vectors?.length && index !== tag ? { indexStale: true } : {}),
  }));
}

// The service and model that turn text into vectors, if any: the one set
// for it, else the first service that has an embedding model.
function embedConfig() {
  const config = settings();
  const found = config.resolved.embed;
  if (!found || found.provider.kind === "anthropic") return null;
  const { provider, model } = found;
  if (!allowed(provider, config.privacy)) return null;
  const baseUrl = provider.kind === "openrouter" ? openrouterBase(provider) : provider.baseUrl;
  return { tag: `${provider.id}:${baseUrl}:${model}`, baseUrl, key: providerKey(provider.id, provider), model, local: provider.kind === "local" };
}

async function embed(inputs, signal) {
  const cfg = embedConfig();
  if (!cfg) return null;
  if (!cfg.local && settings({ raw: true }).privacy) return null;
  const cloud = cfg.local ? null : registerCloudAbort(signal);
  try {
    return {
      tag: cfg.tag,
      vectors: await compatEmbed({ ...cfg, inputs, signal: cloud ? cloud.signal : signal }),
    };
  } finally {
    cloud?.release();
  }
}

const MEETING_ID = /^[a-z0-9_]{6,64}$/i;

/** The vectors of a text's chunks by the embedding model in use, and which model that was. */
async function indexOf(text) {
  const cfg = embedConfig();
  if (!cfg) return {};
  const chunks = chunkText(text);
  try {
    const vectors = [];
    for (let i = 0; i < chunks.length; i += 64) {
      const res = await embed(chunks.slice(i, i + 64).map((c) => c.excerpt));
      if (!res) return {};
      vectors.push(...res.vectors);
    }
    return { vectors, index: cfg.tag };
  } catch {
    return { indexWarning: "语义索引暂不可用，已保存全文并启用关键词检索。" };
  }
}

/** Builds a document's index again with the embedding model in use; returns it as the page sees it. */
export async function reindexDocument(id) {
  const doc = documents().find((d) => d.id === id);
  if (!doc) return null;
  const { vectors, index, indexWarning } = await indexOf(doc.text);
  // Read again after the (slow) embedding, so changes made meanwhile stay.
  const all = documents();
  const current = all.find((d) => d.id === id);
  if (!current || current.text !== doc.text) return null;
  delete current.vectors;
  delete current.index;
  delete current.indexWarning;
  delete current.indexPending;
  Object.assign(current, vectors ? { vectors, index } : {}, indexWarning ? { indexWarning } : {});
  saveJson("documents.json", all);
  return publicDocs().find((d) => d.id === id);
}
/**
 * @param {"meeting" | "library"} [scope] "meeting": only for the meeting in
 *   progress, filed with it when it ends; "library" (the default, and every
 *   document from before scopes existed): used in every meeting.
 * @param {string} [meetingId] the meeting a "meeting" document belongs to
 */
export async function addDocument(name, text, builtin = false, scope = "library", meetingId = "", scanData = undefined, scanChecked = false) {
  if (text.length > MAX_DOC_CHARS)
    throw new Error(
      `文档超过 ${MAX_DOC_CHARS.toLocaleString()} 字，请拆成多个文件。`,
    );
  if (text.trim().length < 8 && !scanData)
    throw new Error("没有提取到足够的文字。扫描版 PDF 请先进行 OCR。");
  if (documents().length >= 32)
    throw new Error("已达到 32 份资料，请先删除不再使用的文档。");
  // Pay the document embedding cost once, at import, not on every question.
  const { vectors, index, indexWarning } = text.trim() ? await indexOf(text) : {};
  const doc = {
    id: randomUUID(),
    name,
    text,
    builtin,
    ...(scanData ? { scanData } : {}),
    ...(scanChecked ? { scanChecked: true } : {}),
    ...(scope === "meeting" && !builtin ? { scope: "meeting", ...(MEETING_ID.test(meetingId) ? { meetingId } : {}) } : {}),
    addedAt: Date.now(),
    vectors,
    // Which service and model made the vectors: only they can be compared.
    ...(index ? { index } : {}),
    indexWarning,
  };
  // Re-read after embedding to preserve concurrent imports/deletions.
  const current = documents();
  if (current.length >= 32) throw new Error("已达到 32 份资料。");
  saveJson("documents.json", [...current, doc]);
  return publicDocs().find(d => d.id === doc.id);
}
/** Keeps a document of this meeting for every later one. */
export function keepDocument(id) {
  const all = documents();
  const doc = all.find((d) => d.id === id);
  if (!doc) return null;
  delete doc.scope;
  saveJson("documents.json", all);
  return publicDocs().find(d => d.id === doc.id);
}
// A document of one meeting carries that meeting's id, so one left behind
// (its meeting ended, the clean-up did not get through) is never used in the
// next. Documents from before ids were kept count for whichever meeting is on.
const ofMeeting = (doc, meetingId) => doc.scope === "meeting" && (!doc.meetingId || !meetingId || doc.meetingId === meetingId);
/** The documents added for one meeting (without an id: every meeting's). */
export const meetingDocuments = (meetingId) => documents().filter((d) => ofMeeting(d, meetingId));
/** What a meeting may draw on: the documents kept for every meeting, and its own. */
export const documentsFor = (meetingId) => documents().filter((d) => d.scope !== "meeting" || ofMeeting(d, meetingId));
/** Takes a meeting's documents out (without an id: every meeting's); returns their ids. */
export function dropMeetingDocuments(meetingId) {
  const removed = meetingDocuments(meetingId);
  const gone = new Set(removed.map((d) => d.id));
  if (gone.size) saveJson("documents.json", documents().filter((d) => !gone.has(d.id)));
  for (const d of removed) dropScanFiles(d.scanData?.key);
  return [...gone];
}
export function deleteDocument(id) {
  const all = documents();
  saveJson("documents.json", all.filter(d => d.id !== id));
  dropScanFiles(all.find(d => d.id === id)?.scanData?.key);
}

function invalidateDocumentIndex(doc) {
  delete doc.vectors;
  delete doc.index;
  delete doc.indexWarning;
  doc.indexPending = true;
}

function saveScanText(all, doc) {
  const text = scanText(doc.scanData);
  if (text.length > MAX_DOC_CHARS) throw new Error("精读后的全文超过资料字数上限。");
  doc.text = text;
  invalidateDocumentIndex(doc);
  saveJson("documents.json", all);
}

/** Re-read synchronously for each page so three responses can finish in any order. */
export function updateScanPage(id, key, page, transcription) {
  const all = documents(), doc = all.find(d => d.id === id);
  if (!doc || doc.scanData?.key !== key) throw new Error("资料已更改或删除。");
  const row = doc.scanData.pages.find(p => p.page === page && p.scan);
  if (!row) throw new Error("无效的扫描页。");
  row.ai = transcription;
  saveScanText(all, doc);
}

/** Restore a selection in one write. Intermediate page lengths can exceed
 * the document limit even when restoring the full original is valid. */
export function restoreScanPages(id, selected) {
  const all = documents(), doc = all.find(d => d.id === id);
  if (!doc?.scanData) throw new Error("这份资料没有可退回的扫描页。");
  const pages = selected === undefined ? null : new Set(selected);
  const changed = doc.scanData.pages.filter(p => p.ai !== undefined && (!pages || pages.has(p.page)));
  if (!changed.length) return false;
  for (const p of changed) delete p.ai;
  saveScanText(all, doc);
  return true;
}

export function attachScanSource(id, name, candidate) {
  const all = documents(), doc = all.find(d => d.id === id);
  if (!doc || doc.name !== name) throw new Error("请选择该资料原来使用的文件。");
  if (doc.scanData) extendScanFiles(doc.scanData, candidate);
  else {
    const normalize = s => s.replace(/\s+/gu, "").normalize("NFKC");
    if (normalize(scanText(candidate)) !== normalize(doc.text))
      throw new Error("本机识别结果与已保存资料不同。请作为新资料上传，保留原资料。");
    doc.scanData = candidate;
  }
  doc.scanChecked = true;
  saveJson("documents.json", all);
  return doc.scanData.key === candidate.key;
}

/** `tag`: the embedding model in use; vectors made by another are left out. */
export function lexicalHits(docs, query, tag) {
  const lower = query.toLowerCase();
  const expanded =
    query +
    " " +
    concepts
      .filter((group) => group.some((w) => lower.includes(w)))
      .flat()
      .join(" ");
  const tokens = [...new Set(tokenize(expanded))];
  const chunks = docs.flatMap((d) =>
    chunkText(d.text).map((c, i) => ({
      ...c,
      title: d.name,
      docId: d.id,
      vector: tag && d.index === tag ? d.vectors?.[i] : undefined,
    })),
  );
  const sets = chunks.map((c) => new Set(tokenize(`${c.title} ${c.excerpt}`)));
  const documentFrequency = new Map(
    tokens.map((word) => [
      word,
      sets.reduce((n, set) => n + Number(set.has(word)), 0),
    ]),
  );
  return chunks
    .map((c, i) => ({
      ...c,
      score: tokens.reduce((sum, word) => {
        if (!sets[i].has(word)) return sum;
        const df = documentFrequency.get(word);
        return sum + Math.log(1 + chunks.length / (1 + df));
      }, 0),
    }))
    .sort((a, b) => b.score - a.score);
}
function similarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] ** 2;
    bb += b[i] ** 2;
  }
  return dot / Math.sqrt(aa * bb || 1);
}
const queryCache = new Map();
export async function retrieve(docs, question, transcript = "", signal, embeddingBudgetMs) {
  if (!docs.length) return { hits: [], mode: "empty" };
  if (docs.reduce((n, d) => n + d.text.length, 0) <= 14_000) {
    return {
      hits: docs.map((d) => ({
        title: d.name,
        excerpt: d.text,
        docId: d.id,
        offset: 0,
      })),
      mode: "full",
    };
  }
  const cfg = embedConfig();
  const hits = lexicalHits(docs, question + " " + transcript.slice(-300), cfg?.tag);
  let mode = "keyword";
  if (hits.some((h) => h.vector) && cfg) {
    try {
      const cacheKey = `${cfg.tag}:${question}`;
      let vector = queryCache.get(cacheKey);
      if (!vector) {
        const deadline = embeddingBudgetMs ? AbortSignal.timeout(embeddingBudgetMs) : null;
        const lookupSignal = deadline && signal ? AbortSignal.any([deadline, signal]) : deadline ?? signal;
        const res = await embed([question], lookupSignal);
        vector = res?.vectors?.[0];
        if (vector) {
          if (queryCache.size >= 100) queryCache.clear();
          queryCache.set(cacheKey, vector);
        }
      }
      if (vector) {
        const maxLex = Math.max(...hits.map((h) => h.score), 1);
        for (const hit of hits)
          hit.score =
            (hit.vector ? similarity(hit.vector, vector) : 0) +
            (0.15 * hit.score) / maxLex;
        hits.sort((a, b) => b.score - a.score);
        mode = "semantic";
      }
    } catch {
      if (signal?.aborted) throw signal.reason;
    }
  }
  const chosen = [];
  for (const hit of hits) {
    if (mode === "keyword" && hit.score <= 0) break;
    if (
      chosen.some(
        (h) => h.docId === hit.docId && Math.abs(h.offset - hit.offset) < 500,
      )
    )
      continue;
    const { vector, ...visible } = hit;
    chosen.push(visible);
    if (chosen.length >= 8) break;
  }
  return { hits: chosen, mode };
}
