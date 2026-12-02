import { randomUUID } from "node:crypto";
import { readJson, saveJson, providerKey, settings } from "./config.mjs";
import { isLocalUrl } from "./local.mjs";
import { registerCloudAbort } from "./llm.mjs";
import { compatEmbed } from "./openai-compat.mjs";
import { openrouterBase } from "./openrouter.mjs";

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
export function publicDocs() {
  return documents().map(({ vectors, ...doc }) => doc);
}

// The service and model that turn text into vectors, if any: the one set
// for it, else the first service that has an embedding model.
function embedConfig() {
  const found = settings().resolved.embed;
  if (!found || found.provider.kind === "anthropic") return null;
  const { provider, model } = found;
  if (provider.kind === "local" && !isLocalUrl(provider.baseUrl)) return null;
  const baseUrl = provider.kind === "openrouter" ? openrouterBase(provider) : provider.baseUrl;
  return { tag: `${provider.id}:${baseUrl}:${model}`, baseUrl, key: providerKey(provider.id, provider), model, isLocal: provider.kind === "local" };
}

async function embed(inputs, signal) {
  const cfg = embedConfig();
  if (!cfg) return null;
  if (!cfg.isLocal && settings({ raw: true }).privacy) return null;
  const cloud = cfg.isLocal ? null : registerCloudAbort(signal);
  try {
    return {
      tag: cfg.tag,
      vectors: await compatEmbed({ ...cfg, inputs, signal: cloud ? cloud.signal : signal }),
    };
  } finally {
    cloud?.release();
  }
}

/**
 * @param {"meeting" | "library"} [scope] "meeting": only for the meeting in
 *   progress, filed with it when it ends; "library" (the default, and every
 *   document from before scopes existed): used in every meeting.
 */
export async function addDocument(name, text, builtin = false, scope = "library") {
  if (text.length > MAX_DOC_CHARS)
    throw new Error(
      `文档超过 ${MAX_DOC_CHARS.toLocaleString()} 字，请拆成多个文件。`,
    );
  if (text.trim().length < 8)
    throw new Error("没有提取到足够的文字。扫描版 PDF 请先进行 OCR。");
  if (documents().length >= 32)
    throw new Error("已达到 32 份资料，请先删除不再使用的文档。");
  const chunks = chunkText(text);
  let vectors, indexWarning;
  // Pay the document embedding cost once, at import, not on every question.
  if (embedConfig()) {
    try {
      vectors = [];
      for (let i = 0; i < chunks.length; i += 10) {
        const batch = chunks.slice(i, i + 10);
        const res = await embed(batch.map((c) => c.excerpt));
        if (!res || res.vectors.length !== batch.length || res.vectors.some((v) => !Array.isArray(v) || !v.length)) {
          vectors = undefined;
          indexWarning = "语义索引暂不可用，已保存全文并启用关键词检索。";
          break;
        }
        vectors.push(...res.vectors);
      }
    } catch {
      vectors = undefined;
      indexWarning = "语义索引暂不可用，已保存全文并启用关键词检索。";
    }
  }
  const doc = {
    id: randomUUID(),
    name,
    text,
    builtin,
    ...(scope === "meeting" && !builtin ? { scope: "meeting" } : {}),
    addedAt: Date.now(),
    vectors,
    indexWarning,
  };
  // Re-read after embedding to preserve concurrent imports/deletions.
  const current = documents();
  if (current.length >= 32) throw new Error("已达到 32 份资料。");
  saveJson("documents.json", [...current, doc]);
  const { vectors: _, ...visible } = doc;
  return visible;
}
/** Keeps a document of this meeting for every later one. */
export function keepDocument(id) {
  const all = documents();
  const doc = all.find((d) => d.id === id);
  if (!doc) return null;
  delete doc.scope;
  saveJson("documents.json", all);
  const { vectors: _, ...visible } = doc;
  return visible;
}
/** The documents added for the meeting in progress only. */
export const meetingDocuments = () => documents().filter((d) => d.scope === "meeting");
/** Takes this meeting's documents out when a new meeting begins; returns their ids. */
export function dropMeetingDocuments() {
  const gone = meetingDocuments().map((d) => d.id);
  if (gone.length) saveJson("documents.json", documents().filter((d) => d.scope !== "meeting"));
  return gone;
}
export function deleteDocument(id) {
  saveJson(
    "documents.json",
    documents().filter((d) => d.id !== id),
  );
}

export function lexicalHits(docs, query) {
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
      vector: d.vectors?.[i],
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
  const hits = lexicalHits(docs, question + " " + transcript.slice(-300));
  let mode = "keyword";
  const cfg = embedConfig();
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
