import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createCanvas } from "@napi-rs/canvas";
import { makePdf } from "./fixtures/pdf.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-test-refinement-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.GLOSS_DOC_OCR = "system";
const ignoreDeveloperEnv = test.mock.method(process, "loadEnvFile", () => {});
const requests = [], embeddings = [];
let failure = false;
const fixture = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (req.url === "/v1/embeddings") {
    embeddings.push(...body.input);
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) }));
  }
  requests.push(body);
  if (failure) { res.writeHead(503, { "Content-Type": "application/json" }); return res.end('{"error":{"message":"busy"}}'); }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end('data: {"choices":[{"delta":{"content":"Transcribed table row: 72 units"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
await new Promise(r => fixture.listen(0, "127.0.0.1", r));
const config = {
  version: 2, onboarded: true, providers: [{ id: "local", kind: "local", name: "Fixture Vision",
    baseUrl: `http://127.0.0.1:${fixture.address().port}/v1`, defaults: { vision: "fixture-vision", embed: "fixture-embed" } }], roles: {},
};
writeFileSync(path.join(dir, "settings.json"), JSON.stringify(config));
const { createApp } = await import("../server/app.mjs");
const { refineDocument, refinementOffer, restoreDocumentPages, restoreScanSource } = await import("../server/document-refinement.mjs");
const { addDocument, documents, deleteDocument, publicDocs, dropMeetingDocuments, attachScanSource } = await import("../server/knowledge.mjs");
const { keepScanFiles, dropScanFiles, scanText } = await import("../server/document-scans.mjs");
const { patchSettings } = await import("../server/config.mjs");
ignoreDeveloperEnv.mock.restore();
const app = createApp().listen(0, "127.0.0.1");
await new Promise(r => app.once("listening", r));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(async () => {
  for (const s of [app, fixture]) {
    s.closeAllConnections();
    await new Promise(resolve => s.close(resolve));
  }
  if (path.dirname(path.resolve(dir)) === path.resolve(tmpdir())) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const stream = async (id, body) => {
  const res = await fetch(`${base}/api/documents/${id}/refine`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return (await res.text()).split(/\r?\n/).filter(s => s.startsWith("data: ")).map(s => JSON.parse(s.slice(6)));
};
const find = id => publicDocs().find(d => d.id === id);
const noAbort = () => new AbortController().signal;
const folderOf = id => path.join(dir, "document-scans", documents().find(d => d.id === id).scanData.key);

async function seed(n, scope = "library") {
  const localPages = Array.from({ length: n }, (_, i) => ({ page: i + 1, text: "original local page " + (i + 1) }));
  const numbers = localPages.map(p => p.page);
  const buffer = makePdf(localPages.map(() => null));
  const scan = await keepScanFiles("fixture.pdf", buffer, { scannedPages: numbers, ocrPages: numbers, localPages });
  const doc = await addDocument("fixture.pdf", scanText(scan), false, scope, "meeting14", scan, true);
  return doc;
}

test("upload → explicit transcription through the screen model → indexed text → restore → remove page images", async () => {
  const file = makePdf([{ text: "The typeset part remains exactly as it was." }, { image: "HELLO WORLD" }]);
  const data = new FormData();
  data.append("file", new Blob([file], { type: "application/pdf" }), "table.pdf");
  requests.length = 0;
  const res = await fetch(base + "/api/documents/upload", { method: "POST", body: data });
  const doc = await res.json();
  assert.equal(res.status, 200, JSON.stringify(doc));
  assert.deepEqual(doc.scan.pages, [2]);
  assert.deepEqual(doc.scan.available, [2]);
  assert.equal(doc.scanData, undefined);
  assert.equal(doc.localPages, undefined);
  assert.equal(requests.length, 0, "upload performs no AI reading");
  const folder = folderOf(doc.id);
  assert.equal(existsSync(path.join(folder, "1.jpg")), false);
  assert.equal(existsSync(path.join(folder, "2.jpg")), true);
  const { offer } = await (await fetch(base + "/api/documents/scan-service")).json();
  assert.equal(offer.recipient, "Fixture Vision");
  assert.equal(offer.perPage, 0);
  const wrong = await stream(doc.id, { route: "stale-recipient" });
  assert.equal(wrong.at(-1).kind, "config");
  assert.equal(requests.length, 0);
  const packets = await stream(doc.id, { route: offer.route, pages: [2, 2, 1] });
  assert.deepEqual(packets.at(-1), { type: "done", processed: 1, total: 1, failed: [], saved: 1 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, offer.model);
  assert.match(requests[0].messages[0].content, /Transcribe only/);
  const images = requests[0].messages[1].content.filter(p => p.type === "image_url");
  assert.equal(images.length, 1);
  assert.match(images[0].image_url.url, /^data:image\/jpeg;base64,\/9j/);
  assert.ok(!JSON.stringify(requests).includes("The typeset part"));
  const after = find(doc.id);
  assert.deepEqual(after.scan.refined, [2]);
  assert.ok(after.text.startsWith(doc.text.split("[第 2 页]")[0]));
  assert.match(after.text, /72 units/);
  assert.match(embeddings.at(-1), /72 units/);
  assert.equal((await stream(doc.id, { route: offer.route })).at(-1).total, 0);
  assert.equal(requests.length, 1);
  const restored = await fetch(`${base}/api/documents/${doc.id}/restore-pages`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: '{"pages":[2]}',
  });
  assert.equal((await restored.json()).text, doc.text);
  assert.equal(embeddings.at(-1).trimEnd(), doc.text.trimEnd());
  await fetch(`${base}/api/documents/${doc.id}`, { method: "DELETE" });
  assert.equal(existsSync(folder), false);
});

test("failed pages get a single provider request; privacy rejects even a local model and sends no picture", async () => {
  const doc = await seed(1), route = refinementOffer().route;
  requests.length = 0;
  failure = true;
  try {
    assert.deepEqual((await stream(doc.id, { route })).at(-1).failed, [1]);
    assert.equal(requests.length, 1);
  } finally { failure = false; }
  patchSettings({ privacy: true });
  try {
    assert.equal(refinementOffer(), null);
    assert.equal((await stream(doc.id, { route })).at(-1).kind, "config");
    assert.equal(requests.length, 1);
    assert.deepEqual(find(doc.id).scan.refined, []);
  } finally { patchSettings({ privacy: false }); deleteDocument(doc.id); }
});

test("a picture missed by local OCR stays available for explicit transcription and can return to empty text", async () => {
  const image = createCanvas(120, 80);
  const ctx = image.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, image.width, image.height);
  const data = new FormData();
  data.append("file", new Blob([await image.encode("png")], { type: "image/png" }), "white.png");
  const doc = await (await fetch(base + "/api/documents/upload", { method: "POST", body: data })).json();
  assert.deepEqual(doc.scan, { pages: [1], local: [], available: [1], refined: [] });
  assert.equal(doc.text, "");
  const route = refinementOffer().route;
  assert.equal((await stream(doc.id, { route })).at(-1).saved, 1);
  assert.match(find(doc.id).text, /72 units/);
  assert.equal((await restoreDocumentPages(doc.id, [1])).text, "");
  deleteDocument(doc.id);
});

test("three pages at once across jobs; unfinished and failed pages can resume and a single page can roll back", async () => {
  const first = await seed(5), second = await seed(2);
  const route = refinementOffer().route, seen = [], packets = [];
  let live = 0, peak = 0;
  const read = async ({ page }) => {
    live++; peak = Math.max(peak, live); seen.push(page);
    try { await delay(12); if (page === 2) throw new Error("unreadable"); return "corrected " + page; }
    finally { live--; }
  };
  await Promise.all([refineDocument(first.id, route, undefined, e => packets.push(e), noAbort(), read),
    refineDocument(second.id, route, undefined, () => {}, noAbort(), read)]);
  assert.equal(peak, 3);
  assert.equal(seen.length, 7);
  assert.deepEqual(packets.at(-1), { type: "done", processed: 5, total: 5, failed: [2], saved: 4 });
  assert.deepEqual(find(first.id).scan.refined, [1, 3, 4, 5]);
  const retried = [];
  await refineDocument(first.id, route, undefined, () => {}, noAbort(), async ({ page }) => {
    retried.push(page); return "replacement for " + page;
  });
  assert.deepEqual(retried, [2]);
  await restoreDocumentPages(first.id, [4]);
  assert.deepEqual(find(first.id).scan.refined, [1, 2, 3, 5]);
  assert.match(find(first.id).text, /original local page 4/);
  deleteDocument(first.id);
  deleteDocument(second.id);
});

test("cancel and meeting cleanup stop queued work and preserve only committed pages", async () => {
  const doc = await seed(5, "meeting");
  const folder = folderOf(doc.id), route = refinementOffer().route, controller = new AbortController();
  const gate = Promise.withResolvers(), seen = [];
  const job = refineDocument(doc.id, route, undefined, () => {}, controller.signal, async ({ page, signal }) => {
    seen.push(page);
    if (page === 1) return "saved page one";
    if (page === 4) gate.resolve();
    await delay(5000, undefined, { signal });
    return "too late";
  });
  await gate.promise;
  await assert.rejects(refineDocument(doc.id, route, [2], () => {}, noAbort(), () => "duplicate"), /已经在精读/);
  controller.abort();
  await assert.rejects(job, { name: "AbortError" });
  assert.deepEqual(seen, [1, 2, 3, 4]);
  assert.deepEqual(find(doc.id).scan.refined, [1]);
  const started = Promise.withResolvers();
  const again = refineDocument(doc.id, route, undefined, () => {}, noAbort(), async ({ signal }) => {
    started.resolve(); await delay(5000, undefined, { signal }); return "late";
  });
  await started.promise;
  assert.deepEqual(dropMeetingDocuments("meeting14"), [doc.id]);
  await assert.rejects(again, { name: "AbortError" });
  assert.equal(existsSync(folder), false);
  assert.equal(find(doc.id), undefined);
});

test("a legacy row can recover matching original scan pages without silently replacing the saved transcription", async () => {
  const old = await addDocument("legacy.pdf", "[第 1 页]\noriginal locally read table");
  await assert.rejects(restoreScanSource(old.id, "different.pdf", Buffer.alloc(0)), /同名/);
  const make = text => keepScanFiles("legacy.pdf", makePdf([null]), { scannedPages: [1], ocrPages: [1], localPages: [{ page: 1, text }] });
  const different = await make("different local table");
  assert.throws(() => attachScanSource(old.id, old.name, different), /不同/);
  dropScanFiles(different.key);
  const correct = await make("original locally read table");
  assert.equal(attachScanSource(old.id, old.name, correct), true);
  assert.deepEqual(find(old.id).scan.available, [1]);
  assert.equal(find(old.id).text, old.text);
  deleteDocument(old.id);
});
