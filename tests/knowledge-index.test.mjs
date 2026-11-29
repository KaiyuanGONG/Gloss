// The semantic index of a document belongs to the model that built it: after
// the embedding model changes, that document is searched by keywords (vectors
// of two models cannot be compared), the library says so, and it can be
// indexed again.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-index-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
for (const name of ["OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"]) delete process.env[name];

const embedded = [];
const fake = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/embeddings") {
      embedded.push(body.model);
      // Each model has its own space: the vectors are not comparable.
      const axis = body.model === "embed-a" ? [1, 0, 0] : [0, 1, 0];
      return res.end(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: axis })) }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
});
await new Promise((resolve) => fake.listen(0, "127.0.0.1", resolve));
const local = `http://127.0.0.1:${fake.address().port}/v1`;
writeFileSync(
  path.join(dir, "settings.json"),
  JSON.stringify({ version: 2, onboarded: true, providers: [{ id: "local", name: "Ollama", kind: "local", baseUrl: local, defaults: { embed: "embed-a" } }], roles: {} }),
);

const { createApp } = await import("../server/app.mjs");
const app = createApp().listen(0, "127.0.0.1");
await new Promise((resolve) => app.once("listening", resolve));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(async () => {
  for (const s of [app, fake]) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true, force: true });
});
const send = (method) => async (route, body) => {
  const res = await fetch(base + route, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return res.headers.get("content-type")?.includes("event-stream")
    ? (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)))
    : res.json();
};
const post = send("POST"),
  get = send("GET"),
  put = send("PUT");
const mode = async () => (await post("/api/ask", { question: "pilot budget", memory: [] })).find((e) => e.type === "sources")?.retrievalMode;

test("A document indexed by another embedding model is searched by keywords until it is indexed again", async () => {
  const long = Array.from({ length: 500 }, (_, i) => `Line ${i}: the pilot budget and the rollout timeline.`).join("\n");
  const doc = await post("/api/documents", { name: "Plan", text: long });
  assert.equal(await mode(), "semantic", "indexed by the model in use");
  assert.equal((await get("/api/documents"))[0].indexStale, undefined);

  // The embedding model changes.
  await put(`/api/providers/local`, { defaults: { embed: "embed-b" } });
  assert.equal(await mode(), "keyword", "vectors of another model are not compared with this one's");
  assert.equal((await get("/api/documents"))[0].indexStale, true, "the library says so");

  embedded.length = 0;
  const again = await post(`/api/documents/${doc.id}/index`, {});
  assert.equal(again.indexStale, undefined);
  assert.ok(embedded.length >= 1 && embedded.every((m) => m === "embed-b"));
  assert.equal(await mode(), "semantic");
});
