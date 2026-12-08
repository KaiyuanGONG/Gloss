import test from "node:test";
import assert from "node:assert/strict";
import {
  activeGlossaryEntries,
  cleanEntry,
  findTerms,
  fuzzySyllable,
  mergeBatchEntries,
  parseGlossaryText,
  pinyinOf,
  glossaryInstructions,
  soundKey,
  splitByTerms,
  termKey,
} from "../src/lib/glossary.mjs";

const entries = [
  { id: "k", term: "Kubernetes", aliases: ["K8s"], translation: "Kubernetes", definition: "容器编排平台" },
  { id: "s", term: "Salesforce", translation: "Salesforce" },
  { id: "c", term: "service credit", translation: "服务费抵扣额" },
  { id: "e", term: "Enterprise plan", aliases: ["Enterprise"], translation: "企业版套餐" },
  { id: "z", term: "可用性承诺", translation: "uptime commitment" },
  { id: "h", term: "Hélios", translation: "Hélios" },
];
const terms = (text) =>
  findTerms(text, entries).map((m) => [text.slice(m.start, m.end), m.entry.id, m.exact]);

test("exact mentions ignore case, accents and spacing", () => {
  assert.deepEqual(terms("We run kubernetes and SALES FORCE."), [
    ["kubernetes", "k", true],
    ["SALES FORCE", "s", true],
  ]);
  assert.deepEqual(terms("Two service-credits? No, one service credit."), [
    ["service-credits", "c", true],
    ["service credit", "c", true],
  ]);
  assert.deepEqual(terms("Le projet Helios avance"), [["Helios", "h", true]]);
  assert.deepEqual(terms("我们的可用性承诺是 99.9%"), [["可用性承诺", "z", true]]);
  assert.deepEqual(terms("on the Enterprise plan"), [["Enterprise plan", "e", true]]);
});

test("misrecognized terms are found by sound", () => {
  assert.equal(soundKey("Kubernetes"), soundKey("cuber netties"));
  assert.deepEqual(terms("we deploy on cuber netties clusters"), [
    ["cuber netties", "k", false],
  ]);
  assert.deepEqual(terms("sync it with sails force"), [["sails force", "s", false]]);
});

test("ordinary words are left alone", () => {
  assert.deepEqual(terms("We need a credit card and some service."), []);
  assert.deepEqual(terms("The case is closed."), []);
  assert.deepEqual(findTerms("anything", []), []);
});

test("text splits around matches for highlighting", () => {
  const text = "Use Salesforce now";
  const parts = splitByTerms(text, findTerms(text, entries));
  assert.deepEqual(
    parts.map((p) => [p.text, "match" in p]),
    [
      ["Use ", false],
      ["Salesforce", true],
      [" now", false],
    ],
  );
});

test("translation instructions list only the terms heard, and the user's names", () => {
  const extra = glossaryInstructions(
    "Kaiyuan, are service credits covered on cuber netties?",
    entries,
    ["Kaiyuan"],
  );
  assert.match(extra, /"service credit" → "服务费抵扣额"/);
  assert.match(extra, /\(heard as "cuber netties"\) "Kubernetes"/);
  assert.match(extra, /"Kaiyuan": copy these names exactly as written/);
  assert.doesNotMatch(extra, /Salesforce/);
  assert.equal(glossaryInstructions("Nothing here.", entries, ["Kaiyuan"]), "");
});

test("entries are cleaned and keyed", () => {
  assert.deepEqual(
    cleanEntry({ term: "  Service  credit ", aliases: ["SC", "SC", "x", 1], translation: "服务费抵扣额" }),
    { term: "Service credit", aliases: ["SC"], translation: "服务费抵扣额", definition: "" },
  );
  assert.equal(cleanEntry({ term: "x" }), null);
  assert.equal(termKey("Sales-Force"), termKey("salesforce"));
});

// --- Chinese terms by pinyin ---

const zh = [
  { id: "hm", term: "鸿蒙", translation: "HarmonyOS" },
  { id: "fs", term: "飞书", translation: "Lark" },
  { id: "kb", term: "知识库", translation: "knowledge base" },
  { id: "ib", term: "银行间市场", translation: "interbank market" },
];
const zhTerms = (text) => findTerms(text, zh).map((m) => [text.slice(m.start, m.end), m.entry.id, m.exact]);

test("Chinese terms written with same-sounding characters are found", () => {
  assert.deepEqual(zhTerms("我们的应用已经适配了红蒙系统"), [["红蒙", "hm", false]]);
  assert.deepEqual(zhTerms("鸿蒙生态"), [["鸿蒙", "hm", true]], "the exact term is exact");
  assert.deepEqual(zhTerms("用非书沟通"), [["非书", "fs", false]]);
  // Any reading of a character counts: 行 is also háng.
  assert.deepEqual(zhTerms("银航间市场的利率"), [["银航间市场", "ib", false]]);
});

test("Longer Chinese terms tolerate zh/z, ch/c, sh/s, n/l and -ng/-n", () => {
  assert.equal(fuzzySyllable("zhi"), "zi");
  assert.equal(fuzzySyllable("shang"), "san");
  assert.equal(fuzzySyllable("nong"), "long");
  assert.equal(fuzzySyllable("qing"), "qin");
  assert.equal(fuzzySyllable("ng"), "ng");
  assert.deepEqual(zhTerms("在姿势库里查一下"), [["姿势库", "kb", false]]);
  assert.deepEqual(zhTerms("知识酷"), [["知识酷", "kb", false]]);
});

test("Ordinary Chinese words are left alone", () => {
  // Two-character terms need the same syllables: shu is not su.
  assert.deepEqual(zhTerms("行业飞速发展"), []);
  // At least one character must be right.
  assert.deepEqual(zhTerms("宏盟和支持库"), []);
  assert.deepEqual(zhTerms("hello 世界"), []);
});

test("Every character of the general standard table has a reading", () => {
  assert.deepEqual(pinyinOf("行").exact.sort(), ["hang", "heng", "xing"]);
  assert.deepEqual(pinyinOf("绿").exact.sort(), ["lu", "lv"]);
  assert.equal(pinyinOf("a"), undefined);
  assert.equal(pinyinOf("鸿").exact[0], "hong");
});

test("cleanEntry supports optional presetId without altering global entry shape", () => {
  assert.deepEqual(
    cleanEntry({ term: "Gradient Descent", translation: "梯度下降", presetId: "course_ml" }),
    { term: "Gradient Descent", aliases: [], translation: "梯度下降", definition: "", presetId: "course_ml" },
  );
  assert.deepEqual(
    cleanEntry({ term: "Gradient Descent", translation: "梯度下降", presetId: "invalid id!" }),
    { term: "Gradient Descent", aliases: [], translation: "梯度下降", definition: "" },
  );
});

test("activeGlossaryEntries merges global and active preset terms while excluding other presets", () => {
  const scoped = [
    { id: "g1", term: "API Gateway", translation: "网关" },
    { id: "g2", term: "Latency", translation: "全局延迟" },
    { id: "p1", term: "Backprop", translation: "反向传播", presetId: "ml_101" },
    { id: "p2", term: "latency", translation: "课程延迟", presetId: "ml_101" },
    { id: "p3", term: "Term Sheet", translation: "投资意向书", presetId: "biz_1" },
  ];
  assert.deepEqual(activeGlossaryEntries(scoped, null).map((e) => e.id), ["g1", "g2"]);
  assert.deepEqual(activeGlossaryEntries(scoped, "ml_101").map((e) => [e.id, e.translation]), [
    ["p1", "反向传播"],
    ["p2", "课程延迟"],
    ["g1", "网关"],
  ]);
  assert.deepEqual(activeGlossaryEntries(scoped, "biz_1").map((e) => e.id), ["p3", "g1", "g2"]);
});

test("parseGlossaryText parses =, :, tab, arrow and plain lines with deduplication", () => {
  const parsed = parseGlossaryText(`
    Kubernetes = K8s 编排
    service credit：服务费抵扣额
    SLA\t服务等级协议\t99.9% uptime commitment
    Transformer -> 变换器
    Backpropagation
    kubernetes = Kubernetes 平台
    service-credit
    x
  `);
  assert.deepEqual(parsed, [
    { term: "Kubernetes", aliases: [], translation: "Kubernetes 平台", definition: "" },
    { term: "service credit", aliases: [], translation: "服务费抵扣额", definition: "" },
    { term: "SLA", aliases: [], translation: "服务等级协议", definition: "99.9% uptime commitment" },
    { term: "Transformer", aliases: [], translation: "变换器", definition: "" },
    { term: "Backpropagation", aliases: [], translation: "", definition: "" },
  ]);
});

test("mergeBatchEntries isolates scopes, deduplicates and preserves existing definitions", () => {
  let seq = 0;
  const makeId = () => `id_${++seq}`;
  const initial = [
    { id: "u1", term: "SLA", aliases: [], translation: "旧译法", definition: "协议可用性标准", source: "user" },
    { id: "d1", term: "RAG", aliases: [], translation: "检索增强", definition: "文档检索生成", source: "doc", docId: "doc1", docName: "notes.txt" },
  ];
  const first = mergeBatchEntries(
    initial,
    [
      { term: "sla", translation: "服务等级协议" },
      { term: "SLA", translation: "方案专用SLA", presetId: "preset_1" },
    ],
    { source: "user", makeId },
  );
  assert.equal(first.added, 1);
  assert.equal(first.updated, 1);
  assert.equal(first.entries.find((e) => e.id === "u1")?.translation, "服务等级协议");
  assert.equal(first.entries.find((e) => e.id === "u1")?.definition, "协议可用性标准");
  assert.equal(first.entries.find((e) => e.presetId === "preset_1")?.translation, "方案专用SLA");

  const docMerge = mergeBatchEntries(
    first.entries,
    [
      { term: "SLA", translation: "Ignored user term", definition: "Ignored" },
      { term: "RAG", translation: "", definition: "" },
    ],
    { source: "doc", docId: "doc2", docName: "new.txt", preserveUser: true, makeId },
  );
  assert.equal(docMerge.added, 0);
  assert.equal(docMerge.updated, 0);
  assert.equal(docMerge.entries.find((e) => e.id === "u1")?.translation, "服务等级协议");
  assert.equal(docMerge.entries.find((e) => e.id === "d1")?.translation, "检索增强");
  assert.equal(docMerge.entries.find((e) => e.id === "d1")?.definition, "文档检索生成");
});
