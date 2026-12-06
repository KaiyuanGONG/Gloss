import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import JSZip from "jszip";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";
import { sceneRules, SCENE_IDS } from "../src/lib/scenes.mjs";
import { langName } from "../src/lib/languages.mjs";
import { deckFromDocs } from "../src/lib/slide-cues.mjs";
import { readSSE } from "../src/lib/stream-events.mjs";

const gateway = "https://gateway.example/v1";
const upstream = "https://models.example/v1";
const inviteCode = "glinv_" + "a".repeat(32);
const apiKey = "mock-provider-key-last";
const current = 1796400000000;

const send = (runtime, url, body, options = {}) => runtime.request(url, {
  method: "POST",
  ...options,
  headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en", ...options.headers },
  body: JSON.stringify(body),
});
async function ok(response) {
  if (!response.ok) assert.fail(await response.text());
  return response.json();
}
async function packets(response) {
  if (!response.ok) assert.fail(await response.text());
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const result = [];
  for await (const event of readSSE(response.body)) result.push(JSON.parse(event));
  assert.equal(result.at(-1)?.type, "done", JSON.stringify(result));
  return result;
}
function openAiStream(text) {
  const at = Math.ceil(text.length / 2);
  const content = [text.slice(0, at), text.slice(at)].map((part) =>
    `data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
  content.push('data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n\n', "data: [DONE]\n\n");
  return new Response(content.join(""), { headers: { "Content-Type": "text/event-stream" } });
}
async function withModel(answer) {
  const db = createMemoryStorage();
  const runtime = createWebRuntime({
    db,
    fetch: async (url, init) => {
      assert.equal(String(url), upstream + "/chat/completions");
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${apiKey}`);
      return openAiStream(answer(JSON.parse(init.body)));
    },
  });
  const config = await ok(await send(runtime, "/api/providers", {
    name: "Test provider", kind: "openai", baseUrl: upstream, key: apiKey, defaults: { chat: "test-chat" },
  }));
  assert.equal(config.providers[0].key.slice(-4), "last");
  assert.equal(JSON.stringify(config).includes(apiKey), false);
  return { runtime, db };
}

test("the Web App answer route uses the applied preset's reply style and background", async () => {
  const requested = [];
  const background = "Focus on my documented results.";
  const { runtime } = await withModel(({ messages }) => {
    requested.push(messages);
    return "---REPLY---\nI shipped the dashboard.\n---NOTES---\n- dashboard\n- reviews\n- release";
  });
  const configure = (body) => send(runtime, "/api/config", body, { method: "PUT" }).then(ok);
  const preset = {
    id: "preset_interview", name: "Interview", scene: "interview", sceneNote: background,
    replyStyle: "detailed", source: "mic", screenOn: false, meetingLang: "en", targetLang: "en",
    translateMode: "off", autoAnswer: true, alertOn: true, askMode: "reply",
  };
  await configure({ presetAction: { type: "save", preset } });
  await configure({ scene: "general", sceneNote: "Unrelated background", replyStyle: "concise" });
  await configure({ presetAction: { type: "apply", id: preset.id } });
  await packets(await send(runtime, "/api/ask", { question: "What did you build?", mode: "reply" }));
  const [system, ...user] = requested[0];
  assert.match(system.content, /SPOKEN REPLY:/);
  assert.match(system.content, /Under 160 words in total/);
  assert.ok(!system.content.includes(background));
  assert.match(JSON.stringify(user), /MEETING CONTEXT.*Focus on my documented results/);
});

test("the asset worker decodes a same-origin WASM response when its gzip header was stripped", { timeout: 5000 }, async (t) => {
  const origin = "https://app.meetgloss.com";
  const listeners = new Map();
  for (const [key, value] of Object.entries({
    location: { origin },
    addEventListener: (type, handler) => listeners.set(type, handler),
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  await import("../src/web-runtime/asset-worker.ts");
  const path = "/assets/model.wasm?v=1";
  let upstream;
  t.mock.method(globalThis, "fetch", async (request) => {
    assert.equal(request.url, origin + path);
    return upstream;
  });
  function intercept(url, options) {
    let response;
    listeners.get("fetch")({ request: new Request(url, options), respondWith(task) { response = task; } });
    return response;
  }

  const wasm = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0);
  const gzip = gzipSync(wasm);
  let finishDownload;
  upstream = new Response(new ReadableStream({ start(controller) {
    // The gzip signature can cross a network chunk boundary.
    controller.enqueue(gzip.subarray(0, 1));
    controller.enqueue(gzip.subarray(1, 2));
    finishDownload = () => {
      controller.enqueue(gzip.subarray(2));
      controller.close();
    };
  } }), { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Length": String(gzip.length),
    "Cache-Control": "public, max-age=60",
  } });
  const pending = intercept(origin + path);
  assert.ok(pending, "the worker should intercept same-origin WASM GETs");
  const decoded = await pending;
  finishDownload();
  assert.equal(decoded.headers.get("Content-Type"), "application/wasm");
  assert.equal(decoded.headers.get("Content-Length"), null);
  assert.equal(decoded.headers.get("Cache-Control"), "public, max-age=60");
  assert.deepEqual(await decoded.bytes(), wasm);

  for (const headers of [{}, { "Content-Encoding": "gzip" }]) {
    // Fetch may already have decoded the bytes even when the response retains its header.
    upstream = new Response(wasm, { headers });
    assert.equal(await intercept(origin + path), upstream);
    assert.deepEqual(await upstream.bytes(), wasm);
  }
  upstream = new Response(gzip.subarray(0, 4), { status: 206 });
  assert.equal(await intercept(origin + path, { headers: { Range: "bytes=0-3" } }), upstream);
  assert.equal(intercept(origin + path, { method: "POST" }), undefined);
  assert.equal(intercept("https://other.invalid" + path), undefined);
});

test("active meeting state survives router recreation", async () => {
  const db = createMemoryStorage();
  const first = createWebRuntime({ db });
  const session = {
    meetingId: "mtg_session",
    utterances: [{ id: "line_1", at: 1, en: "A local draft." }],
    answers: [],
  };
  const saved = await first.request("/api/session", {
    method: "PUT",
    body: JSON.stringify(session),
  });
  assert.equal(saved.status, 200);
  const reloaded = await createWebRuntime({ db }).request("/api/session");
  assert.deepEqual((await reloaded.json()).utterances, session.utterances);
});

test("invite hash is exchanged once, replaced in history, and only its masked key appears in configuration", async () => {
  const db = createMemoryStorage();
  const location = { href: `https://app.meetgloss.com/?ui=en#invite=${inviteCode}` };
  let token;
  let requests = 0;
  const fetch = async (url, init) => {
    if (String(url) === gateway + "/invites/redeem") {
      requests++;
      assert.equal(init.method, "POST");
      const body = JSON.parse(init.body);
      assert.equal(body.code, inviteCode);
      assert.match(body.token, /^gls_[a-f0-9]{64}$/);
      token = body.token;
      return Response.json({
        expiresAt: new Date(Date.now() + 6 * 86400_000).toISOString(),
        defaults: { chat: "trial-chat", vision: "trial-vision", stt: "trial-stt", translate: "trial-translate", deep: "trial-deep" },
        profile: "default", sources: {}, deepChoices: [],
        remaining: { requests: 3, webSearches: 2 },
        webSearch: true, webSearchProvider: "tavily",
      });
    }
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${token}`);
    if (String(url) === gateway + "/invites/status")
      return Response.json({ remaining: { requests: 3, webSearches: 2 }, webSearch: true, webSearchProvider: "tavily" });
    if (String(url) === gateway + "/models")
      return Response.json({ data: [{ id: "trial-chat" }, { id: "trial-stt" }, { id: "trial-vision" }] });
    if (String(url) === gateway + "/audio/transcriptions") {
      assert.deepEqual(JSON.parse(init.body).input_audio, { data: "UklGRg==", format: "wav" });
      return Response.json({ text: "Audible." });
    }
    if (String(url) === gateway + "/chat/completions") {
      assert.equal(JSON.parse(init.body).model, "trial-translate");
      return openAiStream("会议开始了。");
    }
    throw new Error(`Unexpected upstream request ${url}`);
  };
  const runtime = createWebRuntime({ db, gateway, location, fetch, history: {
    replaceState(_value, _unused, href) { location.href = new URL(href, location.href).href; },
  } });
  const [config, concurrent] = await Promise.all([runtime.request("/api/config"), runtime.request("/api/config")]).then(
    (responses) => Promise.all(responses.map(ok)),
  );
  assert.equal(requests, 1);
  assert.equal(location.href, "https://app.meetgloss.com/?ui=en");
  assert.equal(config.onboarded, true);
  assert.equal(config.inviteService, concurrent.inviteService);
  assert.equal(config.providers[0].key.slice(-4), token.slice(-4));
  assert.equal(JSON.stringify(config).includes(token), false);
  const restarted = createWebRuntime({ db, gateway, fetch });
  assert.equal((await ok(await restarted.request("/api/config"))).inviteService, config.inviteService);
  assert.equal((await ok(await restarted.request("/api/invites/usage?service=" + config.inviteService))).requests, 3);
  assert.equal((await ok(await send(restarted, "/api/transcribe", { audioBase64: "UklGRg==" }))).text, "Audible.");
  await packets(await send(restarted, "/api/translate", { text: "The meeting has started." }));
});

test("PPTX, TXT, and HTML upload entirely locally and PPTX notes become slide cues", async () => {
  const runtime = createWebRuntime({ db: createMemoryStorage(), fetch: () => assert.fail("Uploads must stay local") });
  const zip = new JSZip();
  zip.file("ppt/presentation.xml", '<p:presentation><p:sldIdLst><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>');
  zip.file("ppt/_rels/presentation.xml.rels", '<Relationships><Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/></Relationships>');
  const shape = (text, type) => `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  zip.file("ppt/slides/slide1.xml", `<p:sld><p:spTree>${shape("Launch plan", "title")}</p:spTree></p:sld>`);
  zip.file("ppt/slides/_rels/slide1.xml.rels", '<Relationships><Relationship Id="n1" Type="relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>');
  zip.file("ppt/notesSlides/notesSlide1.xml", `<p:notes><p:spTree>${shape("Mention the Singapore office.", "body")}</p:spTree></p:notes>`);
  async function upload(name, contents) {
    const body = new FormData();
    body.append("file", new Blob([contents]), name);
    return ok(await runtime.request("/api/documents/upload", { method: "POST", body }));
  }
  const pptx = await upload("launch.pptx", await zip.generateAsync({ type: "uint8array" }));
  assert.match(pptx.text, /\[第 1 张幻灯片\]/);
  const txt = await upload("record.txt", "Projet de réunion à Évry.");
  assert.equal(txt.text, "Projet de réunion à Évry.");
  const html = await upload("plan.html", "<title>Release</title><p>Northline &amp; partners</p><script>hidden</script>");
  assert.equal(html.text, "Release\n\nNorthline & partners");
  const docs = await ok(await runtime.request("/api/documents"));
  const deck = deckFromDocs(docs);
  assert.equal(deck.source, "launch.pptx");
  assert.equal(deck.slides[0].title, "Launch plan");
  assert.match(deck.slides[0].points[0].text, /Mention the Singapore office/);
});

test("translation, Live Gloss annotations, and question answers are compatible SSE streams", async () => {
  const { runtime } = await withModel(({ messages }) => {
    const system = messages[0].content;
    if (system.includes('{"words":')) return JSON.stringify({ words: [{ w: "contingency", t: "应急方案" }, { w: "missing", t: "discard" }] });
    if (system.includes("Translate")) return "我们需要一份应急方案。";
    assert.match(JSON.stringify(messages), /EUR 1600/);
    return "The contingency budget is EUR 1600.";
  });
  await ok(await send(runtime, "/api/documents", { name: "Budget", text: "The contingency budget is EUR 1600." }));
  const events = await packets(await send(runtime, "/api/translate", { text: "We need a contingency plan.", source: "en", target: "zh" }));
  assert.equal(events.filter((p) => p.type === "delta").map((p) => p.delta).join(""), "我们需要一份应急方案。");
  const payload = { text: "We need a contingency plan.", lang: "en" };
  const words = [{ w: "contingency", t: "应急方案" }];
  const notes = await packets(await send(runtime, "/api/annotate", payload, { headers: { Accept: "text/event-stream" } }));
  assert.deepEqual(JSON.parse(notes.find((p) => p.type === "delta").delta).words, words);
  assert.deepEqual((await ok(await send(runtime, "/api/annotate", payload))).words, words);
  const answer = await packets(await send(runtime, "/api/ask", { question: "What is the contingency budget?", deep: true }));
  assert.equal(answer[0].sources[0].title, "Budget");
  assert.match(answer.filter((p) => p.type === "delta").map((p) => p.delta).join(""), /EUR 1600/);
});

test("minutes use all five scene templates and lecture email is drafted on demand", async () => {
  const seen = new Set();
  const mail = { subject: "Follow-up", body: "Could you share the source?" };
  const { runtime } = await withModel(({ messages }) => {
    const system = messages[0].content;
    if (system.startsWith("You draft one email")) return JSON.stringify({ email: mail, emailTranslation: mail });
    const scene = SCENE_IDS.find((id) => system.includes(sceneRules(id).minutes(langName("zh")).summary));
    assert.ok(scene, system);
    seen.add(scene);
    return JSON.stringify({ title: "Test meeting", summary: ["The team reviewed the plan."], email: mail, emailTranslation: mail });
  });
  const memory = [
    { kind: "speech", at: current, text: "The team reviewed the plan.", who: "me" },
    { kind: "speech", at: current + 3000, text: "We will ask for the source.", who: "them" },
  ];
  for (const template of SCENE_IDS) {
    const minutes = await ok(await send(runtime, "/api/minutes", { template, memory }));
    assert.equal(minutes.data.title, "Test meeting");
    assert.equal(minutes.data.email.body, template === "lecture" ? "" : mail.body);
    if (template === "lecture") {
      const email = await ok(await send(runtime, "/api/minutes/email", { template, minutes: minutes.data }));
      assert.equal(email.email.body, mail.body);
    }
  }
  assert.deepEqual(seen, new Set(SCENE_IDS));
});

test("history merges checkpoint saves, searches across meetings, asks with sources, and keeps screenshot bytes", async () => {
  const { runtime, db } = await withModel(({ messages }) => {
    assert.match(JSON.stringify(messages), /orion/);
    return "Both meetings discussed Orion.";
  });
  const session = (title, utterances, screens = []) => ({ title, utterances, answers: [], screens });
  const line = (id, offset, en) => ({ id, at: current + offset, en, status: "ready" });
  const archive = async (id, snapshot, flags) => ok(await send(runtime, "/api/meetings", { id, session: snapshot, ...flags }));
  await archive("mtg_orion", session("First", [line("a", 0, "orion timeline approved")]), { checkpointOnly: true });
  const image = new Blob([Uint8Array.of(255, 216, 255, 217)], { type: "image/jpeg" });
  await db.put("screens", "live/sc_replay", image);
  await archive("mtg_orion", session("First", [line("b", 100, "Budget was approved")], [
    { id: "sc_replay", n: 1, at: current + 100, status: "ready", title: "orion diagram", points: [] },
  ]), { saveScreens: true });
  await archive("mtg_second", session("Second", [line("c", 200, "orion deadline in July")]));
  const titles = (await ok(await runtime.request("/api/meetings"))).map((m) => m.title);
  assert.deepEqual(titles, ["Second", "First"]);
  const hits = await ok(await runtime.request("/api/meetings/search?q=orion"));
  assert.deepEqual(new Set(hits.map((p) => p.meetingId)), new Set(["mtg_orion", "mtg_second"]));
  const meeting = await ok(await runtime.request("/api/meetings/mtg_orion"));
  assert.equal(meeting.utterances.length, 2);
  const events = await packets(await send(runtime, "/api/meetings/ask", { question: "orion" }));
  assert.deepEqual(new Set(events[0].sources.map((p) => p.meetingId)), new Set(["mtg_orion", "mtg_second"]));
  await ok(await runtime.request("/api/screens", { method: "DELETE" }));
  const imageUrl = "/api/meetings/mtg_orion/" + meeting.screens[0].image;
  const served = await runtime.request(imageUrl);
  assert.equal(served.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(await served.bytes(), await image.bytes());
  await ok(await runtime.request("/api/meetings/mtg_orion", { method: "DELETE" }));
  assert.equal((await runtime.request(imageUrl)).status, 404);
});
