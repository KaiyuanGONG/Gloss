import test from "node:test";
import assert from "node:assert/strict";
import { createAiRoutes } from "../src/web-runtime/ai-routes.ts";
import { createDocuments } from "../src/web-runtime/documents.ts";
import { createMeetings } from "../src/web-runtime/meetings.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";

const config = () => ({
  meetingLang: "en", targetLang: "zh", resolved: {}, providers: [], scene: "general", myNames: [], privacy: false,
});
const request = (path, method, data) => new Request("https://app.invalid" + path, {
  method, headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en" }, body: JSON.stringify(data),
});
const post = async (runtime, path, data) => {
  const res = await runtime.route(request(path, "POST", data), path);
  return (await res.text()).trim().split("\n\n").map(row => JSON.parse(row.slice(6)));
};

test("A continuation preserves references after six new turns and refuses deleted material", async () => {
  const db = createMemoryStorage();
  const documents = createDocuments(db);
  await documents.add({ name: "North", text: "solarflare ".repeat(1000) });
  await documents.add({ name: "South", text: "moonbeams ".repeat(1000) });
  const prompts = [];
  const providers = {
    config,
    async *chat(role, messages) {
      prompts.push(JSON.stringify(messages[1].content));
      yield "The plan [1]";
      if (prompts.length === 1) throw Object.assign(new Error("stop"), { code: "OUTPUT_LIMIT" });
    },
  };
  const ai = createAiRoutes({ providers, db, documents });
  const ask = (text, continuation) => post(ai, "/api/ask", {
    memory: Array.from({ length: 6 }, (_, i) => ({ at: 1000 + i, text, kind: "speech" })),
    question: "Please explain?", supportsContinuation: true, continuation,
  });
  const start = await ask("solarflare");
  assert.equal(start.at(-1).truncated, true);
  const { sources, retrievalMode } = start[0];
  assert.ok(sources.length && sources.every(s => s.title === "North"));
  const continuation = { text: "The plan [1]", sources, retrievalMode };
  const continued = await ask("moonbeams", continuation);
  assert.deepEqual(continued[0].sources, sources);
  assert.match(prompts.at(-1), /solarflare/);
  assert.match(prompts.at(-1), /The plan \[1\]/);
  assert.deepEqual((await ask("notfoundterm"))[0].sources, []);
  assert.ok((await ask("moonbeams"))[0].sources.every(s => s.title === "South"));
  const before = prompts.length;
  await db.delete("documents", sources[0].docId);
  const deleted = await ask("moonbeams", continuation);
  assert.match(JSON.stringify(deleted), /changed or removed/);
  assert.equal(prompts.length, before, "removed material was never passed to the model");
});

test("Archived minutes and mail exclude live meeting instructions without changing live prompts", async () => {
  const db = createMemoryStorage();
  const documents = createDocuments(db);
  const meetings = createMeetings(db, documents);
  const prompts = [];
  const providers = {
    config: async () => ({ ...config(), sceneNote: "UNRELATED_LIVE_NOTE" }),
    async *chat(role, messages) {
      prompts.push(JSON.stringify(messages));
      yield JSON.stringify({
        title: "ARCHIVE_A", summary: ["ARCHIVE_A"], actions: [], decisions: [], open: [],
        email: { subject: "Test", body: "Test" }, emailTranslation: { subject: "Test", body: "Test" },
      });
    },
  };
  const ai = createAiRoutes({ providers, db, documents });
  const meeting = {
    id: "archive_01", scene: "general", title: "Meeting A", archiveLang: "en", meetingLang: "en", targetLang: "zh",
    startedAt: 1000, endedAt: 3200, utterances: [{ en: "ARCHIVE_A", at: 1000 }, { en: "Meeting A end", at: 3200 }],
  };
  await db.put("meetings", meeting.id, meeting);
  const invoke = async (method, tail = "") => {
    const path = "/api/meetings/" + meeting.id + "/minutes" + tail;
    return (await meetings.route(request(path, method), path, ai)).json();
  };
  await invoke("POST");
  for (let n = 0; n < 100 && (await invoke("GET")).state === "pending"; n++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal((await invoke("GET")).state, "ready");
  await invoke("POST", "/email");
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    assert.match(prompt, /ARCHIVE_A/);
    assert.doesNotMatch(prompt, /UNRELATED_LIVE_NOTE/);
  }
  await ai.writeMinutes({ memory: meeting.utterances.map(row => ({ text: row.en, at: row.at, kind: "speech" })) });
  assert.match(prompts.at(-1), /UNRELATED_LIVE_NOTE/);
});

test("History answers and briefs pass the matching screen OCR passage to the model and citations", async () => {
  const db = createMemoryStorage();
  const documents = createDocuments(db);
  const meetings = createMeetings(db, documents);
  const m = {
    id: "archive_02", title: "Meeting A", archiveLang: "en", startedAt: 1000, endedAt: 3200,
    screens: [{ n: 1, at: 1001, title: "Status", summary: "Upcoming deadlines", points: [], ocr: "Kestrel delivery: August 17th." }],
  };
  await db.put("meetings", m.id, m);
  const prompts = [];
  const providers = { config, async *chat(role, messages) { prompts.push(messages[1].content); yield "answer"; } };
  const ai = createAiRoutes({ providers, db, documents, historyHits: meetings.historyHits });
  const ask = await post(ai, "/api/meetings/ask", { question: "When is Kestrel due?" });
  const brief = await post(ai, "/api/brief", { topic: "Kestrel" });
  for (const stream of [ask, brief]) assert.match(stream[0].sources[0].excerpt, /Kestrel delivery: August 17th/);
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) assert.match(prompt, /Kestrel delivery: August 17th/);
});
