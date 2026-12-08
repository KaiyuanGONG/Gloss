import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readSSE } from "../src/lib/stream-events.mjs";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";

const directory = mkdtempSync(path.join(tmpdir(), "gloss-glossary-api-"));
process.env.GLOSS_DATA_DIR = directory;
process.env.GLOSS_LIBRARY_DIR = path.join(directory, "library");
writeFileSync(path.join(directory, "settings.json"), JSON.stringify({ version: 2, providers: [] }));
writeFileSync(path.join(directory, "secrets.json"), JSON.stringify({ providers: {} }));

const { createApp } = await import("../server/app.mjs");
const app = createApp();
const server = await new Promise((resolve) => {
  const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
});
const localBase = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;

test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(directory, { recursive: true, force: true });
});

function openAiStream(text) {
  const at = Math.ceil(text.length / 2);
  const parts = [text.slice(0, at), text.slice(at)].map(
    (part) => `data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`,
  );
  parts.push('data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n\n', "data: [DONE]\n\n");
  return new Response(parts.join(""), { headers: { "Content-Type": "text/event-stream" } });
}

function makeMockUpstream(captured) {
  return async (url, init) => {
    const target = String(url);
    if (target.startsWith(localBase)) return nativeFetch(url, init);
    if (target.endsWith("/models")) {
      return Response.json({
        data: [
          { id: "gpt-test", owned_by: "mock" },
          { id: "whisper-test", owned_by: "mock" },
        ],
      });
    }
    if (target.endsWith("/audio/transcriptions")) {
      const body = init?.body;
      const prompt =
        body instanceof FormData
          ? String(body.get("prompt") ?? "")
          : typeof body === "string"
            ? String(JSON.parse(body)?.provider?.options?.groq?.prompt ?? "")
            : "";
      captured.transcribe.push({ url: target, prompt });
      return Response.json({ text: "Hello AlphaTerm and GlobalTerm." });
    }
    if (target.endsWith("/chat/completions")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      captured.chat.push(body);
      const system = String(body.messages?.[0]?.content ?? "");
      if (/build the glossary/.test(system)) {
        const reply = JSON.stringify({
          terms: [
            { term: "Eigenvalue", translation: "特征值", definition: "Linear operator scalar" },
            { term: "FalseHit", translation: "误提词", definition: "Should be unchecked" },
          ],
        });
        return body.stream ? openAiStream(reply) : Response.json({ choices: [{ message: { content: reply } }] });
      }
      if (body.stream) return openAiStream("已翻译。");
      return Response.json({ choices: [{ message: { content: "已翻译。" } }] });
    }
    throw new Error(`Unexpected upstream request: ${target}`);
  };
}

async function readStream(response) {
  assert.equal(response.status, 200);
  const events = [];
  for await (const raw of readSSE(response.body)) events.push(JSON.parse(raw));
  assert.equal(events.at(-1)?.type, "done");
  return events;
}

async function setupRuntime(name, captured) {
  const fetcher = makeMockUpstream(captured);
  if (name === "local") {
    const req = (url, init = {}) =>
      nativeFetch(localBase + url, {
        ...init,
        headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en", ...init.headers },
      });
    await req("/api/providers", {
      method: "POST",
      body: JSON.stringify({
        preset: "groq",
        kind: "openai",
        name: "Mock Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        key: "sk-mock-0000000000000000",
        defaults: { chat: "gpt-test", stt: "whisper-test" },
        caps: { text: true, stt: true },
      }),
    });
    return req;
  }
  const db = createMemoryStorage();
  const web = createWebRuntime({ db, fetch: fetcher });
  const req = (url, init = {}) =>
    web.request(url, {
      ...init,
      headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en", ...init.headers },
    });
  await req("/api/providers", {
    method: "POST",
    body: JSON.stringify({
      preset: "groq",
      kind: "openai",
      name: "Mock Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      key: "sk-mock-0000000000000000",
      defaults: { chat: "gpt-test", stt: "whisper-test" },
      caps: { text: true, stt: true },
    }),
  });
  return req;
}

const json = async (response) => {
  const data = await response.json();
  assert.equal(response.status, 200, data.error);
  return data;
};

for (const name of ["local", "web"]) {
  test(`${name}: batch glossary, extraction preview, preset isolation, cleanup, and 800-char sceneNote parity`, async (t) => {
    const captured = { chat: [], transcribe: [] };
    if (name === "local") {
      t.mock.method(globalThis, "fetch", makeMockUpstream(captured));
    }
    const req = await setupRuntime(name, captured);

    // 1. Batch upsert with =, :, and tab, preserving existing definitions on merge
    const firstBatch = await json(
      await req("/api/glossary/batch", {
        method: "POST",
        body: JSON.stringify({
          text: [
            "GlobalTerm = 全局旧译法",
            "SharedTerm：全局共享词",
            "SLA\t服务等级协议\t99.9% uptime guarantee",
          ].join("\n"),
        }),
      }),
    );
    assert.equal(firstBatch.added, 3);
    assert.equal(firstBatch.entries.find((e) => e.term === "SLA")?.definition, "99.9% uptime guarantee");

    const mergedBatch = await json(
      await req("/api/glossary/batch", {
        method: "POST",
        body: JSON.stringify({
          text: "GlobalTerm = 全局新译法\nSLA = 新SLA译法",
        }),
      }),
    );
    assert.equal(mergedBatch.added, 0);
    assert.equal(mergedBatch.updated, 2);
    assert.equal(mergedBatch.entries.find((e) => e.term === "GlobalTerm")?.translation, "全局新译法");
    assert.equal(mergedBatch.entries.find((e) => e.term === "SLA")?.translation, "新SLA译法");
    assert.equal(mergedBatch.entries.find((e) => e.term === "SLA")?.definition, "99.9% uptime guarantee");

    const badBatch = await req("/api/glossary/batch", {
      method: "POST",
      body: JSON.stringify({ text: "ValidTerm = ok", presetId: "bad id!" }),
    });
    assert.equal(badBatch.status, 400);

    // 2. Document extraction preview returns candidates without persisting until confirmed
    await json(
      await req("/api/documents", {
        method: "POST",
        body: JSON.stringify({ name: "lecture.txt", text: "Eigenvalue decomposition and FalseHit examples." }),
      }),
    );
    const preview = await json(
      await req("/api/glossary/extract", {
        method: "POST",
        body: JSON.stringify({ preview: true }),
      }),
    );
    assert.equal(preview.added, 0);
    assert.equal(preview.candidates.length, 2);
    assert.equal((await json(await req("/api/glossary"))).entries.length, 3);

    // Confirm only Eigenvalue with edited translation into preset_a
    const presetA = {
      id: "preset_a",
      name: "Course A",
      scene: "lecture",
      sceneNote: "A".repeat(780) + "MARKER_IN_800" + "Z".repeat(120),
      replyStyle: "balanced",
      source: "mic",
      screenOn: false,
      meetingLang: "en",
      targetLang: "zh",
      translateMode: "full",
      autoAnswer: false,
      alertOn: true,
      askMode: "explain",
    };
    const presetB = {
      ...presetA,
      id: "preset_b",
      name: "Course B",
      sceneNote: "Course B note",
    };
    await json(await req("/api/config", { method: "PUT", body: JSON.stringify({ presetAction: { type: "save", preset: presetA } }) }));
    await json(await req("/api/config", { method: "PUT", body: JSON.stringify({ presetAction: { type: "save", preset: presetB } }) }));
    await json(await req("/api/config", { method: "PUT", body: JSON.stringify({ presetAction: { type: "apply", id: "preset_a" } }) }));

    const confirmed = await json(
      await req("/api/glossary/batch", {
        method: "POST",
        body: JSON.stringify({
          entries: [{ ...preview.candidates[0], translation: "本征值" }],
          presetId: "preset_a",
          source: "doc",
        }),
      }),
    );
    assert.equal(confirmed.added, 1);
    assert.equal(confirmed.entries.find((e) => e.term === "Eigenvalue")?.translation, "本征值");
    assert.equal(confirmed.entries.find((e) => e.term === "FalseHit"), undefined);

    // 3. Preset-scoped + global isolation in translate and transcribe, plus 800-char sceneNote limit
    await json(
      await req("/api/glossary/batch", {
        method: "POST",
        body: JSON.stringify({
          text: "AlphaTerm = 阿尔法\nSharedTerm = 方案A共享词",
          presetId: "preset_a",
        }),
      }),
    );
    await json(
      await req("/api/glossary/batch", {
        method: "POST",
        body: JSON.stringify({
          text: "BetaTerm = 贝塔",
          presetId: "preset_b",
        }),
      }),
    );

    const chatBefore = captured.chat.length;
    await readStream(
      await req("/api/translate", {
        method: "POST",
        body: JSON.stringify({
          text: "Compare GlobalTerm, AlphaTerm, SharedTerm, BetaTerm, and Eigenvalue.",
          source: "en",
          target: "zh",
        }),
      }),
    );
    const reqA = captured.chat[chatBefore];
    const sysA = String(reqA.messages[0].content);
    const userA = JSON.parse(String(reqA.messages[1].content));
    assert.match(sysA, /"GlobalTerm" → "全局新译法"/);
    assert.match(sysA, /"AlphaTerm" → "阿尔法"/);
    assert.match(sysA, /"SharedTerm" → "方案A共享词"/);
    assert.match(sysA, /"Eigenvalue" → "本征值"/);
    assert.doesNotMatch(sysA, /全局共享词/);
    assert.doesNotMatch(sysA, /BetaTerm/);
    assert.match(userA.meeting_context, /MARKER_IN_800/);
    assert.doesNotMatch(userA.meeting_context, /ZZZZZZZZZZZZZZZZZZZZ/);

    const sttBefore = captured.transcribe.length;
    await json(await req("/api/transcribe", { method: "POST", body: JSON.stringify({ audioBase64: "UklGRg==" }) }));
    const promptA = captured.transcribe[sttBefore].prompt;
    assert.match(promptA, /GlobalTerm/);
    assert.match(promptA, /AlphaTerm/);
    assert.doesNotMatch(promptA, /BetaTerm/);

    // Switch to preset_b: BetaTerm active, AlphaTerm excluded, SharedTerm falls back to global
    await json(await req("/api/config", { method: "PUT", body: JSON.stringify({ presetAction: { type: "apply", id: "preset_b" } }) }));
    const chatB = captured.chat.length;
    await readStream(
      await req("/api/translate", {
        method: "POST",
        body: JSON.stringify({
          text: "Compare GlobalTerm, AlphaTerm, SharedTerm, and BetaTerm.",
          source: "en",
          target: "zh",
        }),
      }),
    );
    const sysB = String(captured.chat[chatB].messages[0].content);
    assert.match(sysB, /"BetaTerm" → "贝塔"/);
    assert.match(sysB, /"SharedTerm" → "全局共享词"/);
    assert.doesNotMatch(sysB, /AlphaTerm/);

    // 4. Deleting preset_a removes preset_a glossary terms while keeping global and preset_b
    await json(await req("/api/config", { method: "PUT", body: JSON.stringify({ presetAction: { type: "delete", id: "preset_a" } }) }));
    const afterDelete = (await json(await req("/api/glossary"))).entries;
    assert.equal(afterDelete.some((e) => e.presetId === "preset_a"), false);
    assert.equal(afterDelete.some((e) => e.term === "GlobalTerm" && !e.presetId), true);
    assert.equal(afterDelete.some((e) => e.term === "BetaTerm" && e.presetId === "preset_b"), true);
  });
}
