// AI services through the local server: older settings are migrated once and
// kept beside the new ones, every request goes to the service its model
// belongs to with that service's key, and checking a service asks only for
// its model list.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-services-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
for (const name of ["OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "OPENAI_COMPAT_API_KEY"]) process.env[name] = "";
process.env.ANTHROPIC_API_KEY = "sk-ant-env-0000000000000wxyz";
const envOpenAI = "test-openai-env-00000111";
const envGemini = "test-gemini-env-00000222";
process.env.OPENAI_API_KEY = envOpenAI;
process.env.GEMINI_API_KEY = envGemini;
const file = (name) => path.join(dir, name);
const read = (name) => JSON.parse(readFileSync(file(name), "utf8"));

// What version 1 left on disk: a custom endpoint with its key, OpenRouter with
// its key, Anthropic's key only in the environment.
const V1_SETTINGS = {
  translateModel: "custom/deepseek-chat",
  qaModel: "google/gemini-3.5-flash-lite",
  deepModel: "claude-sonnet-5-5",
  screenModel: "google/gemini-3.1-flash-lite",
  notesModel: "google/gemini-3.5-flash-lite",
  sttModel: "nvidia/parakeet-tdt-0.6b-v3",
  micEngine: "browser",
  customBaseUrl: "https://api.deepseek.com/v1",
  meetingLang: "en",
  targetLang: "zh",
};
const V1_SECRETS = { openrouter: "sk-or-v1-saved000000000000abcd", custom: "sk-deepseek-saved0000000001234" };
writeFileSync(file("settings.json"), JSON.stringify(V1_SETTINGS));
writeFileSync(file("secrets.json"), JSON.stringify(V1_SECRETS));

const { migrateSettings, providerKey, keySource } = await import("../server/config.mjs");
const { createApp } = await import("../server/app.mjs");
const server = await new Promise((resolve) => {
  const s = createApp().listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true });
});

const sse = (text) =>
  new Response(
    [{ choices: [{ delta: { content: text } }] }, { choices: [{ finish_reason: "stop" }] }].map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } },
  );
/** Upstream calls, answered by `upstream.reply`. */
const upstream = { calls: [], reply: () => Response.json({ data: [] }) };
test.beforeEach((t) => {
  upstream.calls.length = 0;
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    if (u.startsWith(base)) return nativeFetch(url, options);
    const call = {
      url: u,
      method: options.method ?? "GET",
      authorization: options.headers?.Authorization,
      body: typeof options.body === "string" ? JSON.parse(options.body) : options.body,
    };
    upstream.calls.push(call);
    return upstream.reply(call);
  });
});
const send = (method) => async (url, body) => {
  const res = await nativeFetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const get = send("GET"),
  post = send("POST"),
  put = send("PUT"),
  del = send("DELETE");
const stream = async (url, body) => {
  const res = await nativeFetch(base + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
};
const service = (config, id) => config.providers.find((p) => p.id === id);

test("Official OpenAI and Gemini presets use local environment keys only at their official addresses", async () => {
  const presets = [
    { id: "openai", key: envOpenAI, baseUrl: "https://api.openai.com/v1", model: "fixture-chat" },
    { id: "gemini", key: envGemini, baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-test" },
  ];
  try {
    for (const { id, key, baseUrl, model } of presets) {
      const preset = { name: id, preset: id, kind: "openai", baseUrl };
      upstream.reply = () => Response.json({ data: [{ id: model }] });
      const checked = await post("/api/providers/check", preset);
      assert.equal(checked.body.ok, true);
      assert.equal(upstream.calls.at(-1).url, baseUrl + "/models");
      assert.equal(upstream.calls.at(-1).authorization === "Bearer " + key, true);

      const callsBefore = upstream.calls.length;
      const refused = await post("/api/providers/check", { ...preset, baseUrl: "https://unrelated.invalid/v1" });
      assert.equal(refused.body.ok, false);
      assert.equal(refused.body.code, "auth");
      assert.equal(upstream.calls.length, callsBefore);

      const { body } = await post("/api/providers", { ...preset, defaults: { chat: model } });
      assert.equal(body.created, id);
      assert.equal(service(body, id).keySource, "env");
      assert.equal(service(body, id).usable, true);
      assert.equal(JSON.stringify(body).includes(key), false);
      assert.equal(Object.hasOwn(read("secrets.json").providers, id), false);
    }
  } finally {
    for (const { id } of presets) await del("/api/providers/" + id);
  }
});

test("Older settings are migrated when the server starts, and kept as .v1 files", () => {
  assert.deepEqual(read("settings.v1.json"), V1_SETTINGS);
  assert.deepEqual(read("secrets.v1.json"), V1_SECRETS);
  const settings = read("settings.json");
  assert.equal(settings.version, 2);
  assert.deepEqual(settings.providers.map((p) => [p.id, p.kind, p.name, p.baseUrl]), [
    ["openrouter", "openrouter", "OpenRouter", "https://openrouter.ai/api/v1"],
    ["anthropic", "anthropic", "Anthropic", ""],
    // The address is kept as it was typed, /v1 included.
    ["custom", "openai", "api.deepseek.com", "https://api.deepseek.com/v1"],
  ]);
  assert.deepEqual(settings.roles, {
    stt: "openrouter::nvidia/parakeet-tdt-0.6b-v3",
    translate: "custom::deepseek-chat",
    answer: "openrouter::google/gemini-3.5-flash-lite",
    screen: "openrouter::google/gemini-3.1-flash-lite",
    deep: "anthropic::claude-sonnet-5-5",
  });
  assert.equal(settings.sttEngine, "auto");
  assert.deepEqual(read("secrets.json"), { providers: { openrouter: V1_SECRETS.openrouter, custom: V1_SECRETS.custom } });
});

test("Migrating again changes nothing", () => {
  const before = [readFileSync(file("settings.json"), "utf8"), readFileSync(file("secrets.json"), "utf8")];
  assert.equal(migrateSettings(), false);
  assert.equal(migrateSettings(), false);
  assert.deepEqual([readFileSync(file("settings.json"), "utf8"), readFileSync(file("secrets.json"), "utf8")], before);
  assert.deepEqual(read("settings.v1.json"), V1_SETTINGS, "the backup is the first version, never a later one");
});

test("Keys: saved ones win, the environment fills in for its own service, only four characters leave", async () => {
  assert.equal(providerKey("openrouter"), V1_SECRETS.openrouter);
  assert.equal(providerKey("anthropic"), "sk-ant-env-0000000000000wxyz");
  assert.deepEqual([keySource("openrouter"), keySource("anthropic"), keySource("custom")], ["app", "env", "app"]);
  process.env.OPENAI_COMPAT_API_KEY = "sk-env-compat-000000000000";
  assert.equal(providerKey("custom"), V1_SECRETS.custom, "a saved key is not replaced by the environment");
  delete process.env.OPENAI_COMPAT_API_KEY;
  const { body } = await get("/api/config");
  assert.deepEqual([service(body, "openrouter").key, service(body, "anthropic").key, service(body, "custom").key], ["…abcd", "…wxyz", "…1234"]);
  assert.equal(service(body, "anthropic").keySource, "env");
  const text = JSON.stringify(body);
  for (const secret of [V1_SECRETS.openrouter, V1_SECRETS.custom, "sk-ant-env"]) assert.equal(text.includes(secret), false);
  assert.deepEqual(body.resolved.translate, { ref: "custom::deepseek-chat", provider: "custom", name: "api.deepseek.com", model: "deepseek-chat", auto: false });
});

test("Checking a service asks only for its model list, with the key being tried", async () => {
  upstream.reply = (call) =>
    call.authorization === "Bearer sk-good-00000000"
      ? Response.json({ data: [{ id: "Qwen/Qwen3-32B" }, { id: "Qwen/Qwen3-VL-32B" }, { id: "FunAudioLLM/SenseVoiceSmall" }, { id: "TeleAI/TeleSpeechASR" }, { id: "BAAI/bge-m3" }] })
      : Response.json({ error: { message: "Invalid token" } }, { status: 401 });
  const draft = { preset: "siliconflow", kind: "openai", baseUrl: "https://api.siliconflow.cn/v1" };
  const ok = (await post("/api/providers/check", { ...draft, key: "sk-good-00000000" })).body;
  assert.equal(ok.ok, true);
  assert.equal(ok.models, 5);
  assert.deepEqual(ok.caps, { text: true, vision: true, stt: true, embed: true });
  assert.deepEqual(ok.lists.stt, ["FunAudioLLM/SenseVoiceSmall", "TeleAI/TeleSpeechASR"]);
  // Every model is guessed from the list, the text model by a name it recognizes.
  assert.deepEqual(ok.suggested, { chat: "Qwen/Qwen3-32B", vision: "Qwen/Qwen3-VL-32B", stt: "FunAudioLLM/SenseVoiceSmall", embed: "BAAI/bge-m3" });
  assert.deepEqual(upstream.calls.map((c) => [c.method, c.url]), [["GET", "https://api.siliconflow.cn/v1/models"]]);

  const denied = (await post("/api/providers/check", { ...draft, key: "sk-wrong-0000000" })).body;
  assert.deepEqual([denied.ok, denied.code], [false, "auth"]);
  assert.equal((await post("/api/providers/check", draft)).body.code, "auth", "no key at all");

  upstream.reply = () => new Response("Not Found", { status: 404 });
  const noList = (await post("/api/providers/check", { kind: "openai", name: "Ark", preset: "ark", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", key: "sk-good-00000000" })).body;
  assert.deepEqual([noList.ok, noList.noList, noList.models], [true, true, 0]);
  assert.deepEqual(noList.caps, { text: true, vision: false, stt: false, embed: true }, "what the preset knows");

  upstream.reply = () => {
    throw new TypeError("fetch failed");
  };
  assert.equal((await post("/api/providers/check", { ...draft, key: "sk-good-00000000" })).body.code, "network");
  assert.ok(upstream.calls.every((c) => c.method === "GET" && c.url.endsWith("/models")), "never a paid request");

  // A local service must be on this computer or the local network.
  const far = await post("/api/providers/check", { kind: "local", baseUrl: "https://example.com/v1" });
  assert.equal(far.status, 400);
  assert.match(far.body.error, /本机或局域网/);
});

test("Adding, changing and removing services", async () => {
  const added = await post("/api/providers", {
    preset: "siliconflow",
    kind: "openai",
    name: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1/",
    key: "sk-silicon-000000000000beef",
    defaults: { chat: "Qwen/Qwen3-32B", stt: "FunAudioLLM/SenseVoiceSmall", embed: "BAAI/bge-m3" },
    caps: { text: true, vision: false, stt: true, embed: true },
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal(added.body.created, "siliconflow");
  const silicon = service(added.body, "siliconflow");
  assert.deepEqual([silicon.baseUrl, silicon.key, silicon.keySource, silicon.usable], ["https://api.siliconflow.cn/v1", "…beef", "app", true]);
  assert.deepEqual(silicon.caps, { text: true, vision: false, stt: true, embed: true });
  // The same preset twice gets another id; a name in Chinese still gets an id.
  assert.equal((await post("/api/providers", { preset: "siliconflow", kind: "openai", name: "硅基流动 2", baseUrl: "https://api.siliconflow.cn/v1", defaults: { chat: "m" } })).body.created, "siliconflow-2");
  assert.equal((await post("/api/providers", { kind: "openai", name: "公司中转", baseUrl: "https://relay.example/v1", defaults: { chat: "m" } })).body.created, "service");
  assert.equal((await post("/api/providers", { kind: "openai", name: "My Relay!", baseUrl: "https://relay.example/v1", defaults: { chat: "m" } })).body.created, "my-relay");

  for (const [bad, message] of [
    [{ kind: "ftp", name: "x", baseUrl: "https://a.example" }, /不认识这种服务/],
    [{ kind: "openai", name: "", baseUrl: "https://a.example" }, /起个名字/],
    [{ kind: "openai", name: "x", baseUrl: "a.example" }, /http:\/\/ 或 https:\/\//],
    [{ kind: "openai", name: "x" }, /请填写接口地址/],
    [{ kind: "local", name: "x", baseUrl: "https://a.example/v1" }, /本机或局域网/],
    [{ kind: "openai", name: "x", baseUrl: "https://a.example", defaults: { chat: "not a model" } }, /有效的模型 ID/],
  ]) {
    const refused = await post("/api/providers", bad);
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, message);
  }

  const changed = await put("/api/providers/siliconflow-2", { name: "备用", defaults: { chat: "deepseek-ai/DeepSeek-V3" }, key: "sk-second-0000000000cafe" });
  assert.deepEqual([service(changed.body, "siliconflow-2").name, service(changed.body, "siliconflow-2").key], ["备用", "…cafe"]);
  assert.equal((await put("/api/providers/nobody", { name: "x" })).status, 400);

  // Removing a service takes its key with it and frees the jobs that used it.
  await put("/api/config", { roles: { ...read("settings.json").roles, stt: "siliconflow-2::whisper", notes: "siliconflow-2::deepseek-ai/DeepSeek-V3" } });
  const removed = await del("/api/providers/siliconflow-2");
  assert.equal(service(removed.body, "siliconflow-2"), undefined);
  assert.equal(removed.body.roles.stt, "auto");
  assert.equal("notes" in removed.body.roles, false);
  assert.equal(removed.body.roles.translate, "custom::deepseek-chat", "other jobs are left alone");
  assert.equal("siliconflow-2" in read("secrets.json").providers, false);
  for (const id of ["service", "my-relay"]) await del(`/api/providers/${id}`);
});

test("Two OpenAI-compatible services: each request goes to its own address with its own key", async () => {
  await put("/api/config", { roles: { translate: "custom::deepseek-chat", answer: "siliconflow::Qwen/Qwen3-32B", stt: "siliconflow::FunAudioLLM/SenseVoiceSmall", screen: "auto", embed: "siliconflow::BAAI/bge-m3" }, meetingLang: "zh" });
  upstream.reply = (call) => {
    if (call.url.endsWith("/chat/completions")) return sse(call.url.includes("deepseek") ? "我们下周开始。" : "- 要点\n---REPLY---\nNext week.");
    if (call.url.endsWith("/audio/transcriptions")) return Response.json({ text: "我们下周开始试点。" });
    if (call.url.endsWith("/embeddings")) return Response.json({ data: call.body.input.map((_, index) => ({ index, embedding: [1, 0] })) });
    return Response.json({ data: [] });
  };
  const translated = await stream("/api/translate", { text: "We can start next week.", source: "en", target: "zh" });
  assert.equal(translated.at(-1).type, "done", JSON.stringify(translated.at(-1)));
  const answered = await stream("/api/ask", { question: "When can we start?", mode: "reply", memory: [] });
  assert.equal(answered.at(-1).type, "done", JSON.stringify(answered.at(-1)));
  const heard = await post("/api/transcribe", { audioBase64: Buffer.from("RIFF0000WAVEfmt ").toString("base64") });
  assert.equal(heard.body.text, "我们下周开始试点。");

  const chats = upstream.calls.filter((c) => c.url.endsWith("/chat/completions"));
  assert.deepEqual(chats.map((c) => [c.url, c.authorization, c.body.model]), [
    ["https://api.deepseek.com/v1/chat/completions", `Bearer ${V1_SECRETS.custom}`, "deepseek-chat"],
    ["https://api.siliconflow.cn/v1/chat/completions", "Bearer sk-silicon-000000000000beef", "Qwen/Qwen3-32B"],
  ]);
  const audio = upstream.calls.find((c) => c.url.endsWith("/audio/transcriptions"));
  assert.equal(audio.url, "https://api.siliconflow.cn/v1/audio/transcriptions");
  assert.equal(audio.authorization, "Bearer sk-silicon-000000000000beef");
  assert.ok(audio.body instanceof FormData, "speech goes as multipart/form-data");
  assert.deepEqual([audio.body.get("model"), audio.body.get("language")], ["FunAudioLLM/SenseVoiceSmall", "zh"]);
  // Embeddings go to the service chosen for them.
  await post("/api/documents", { name: "Notes", text: "The pilot starts next week in three regions. ".repeat(4) });
  const embedded = upstream.calls.find((c) => c.url.endsWith("/embeddings"));
  assert.deepEqual([embedded.url, embedded.authorization, embedded.body.model], ["https://api.siliconflow.cn/v1/embeddings", "Bearer sk-silicon-000000000000beef", "BAAI/bge-m3"]);
  assert.equal(upstream.calls.some((c) => c.url.includes("openrouter.ai")), false, "nothing went to a service that was not asked");
});

test("A service that was removed, or one without its key, says what to do", async () => {
  const gone = await stream("/api/model-test", { model: "nobody::some-model", kind: "qa" });
  assert.deepEqual([gone.at(-1).type, gone.at(-1).kind], ["error", "config"]);
  assert.match(gone.at(-1).error, /所属的 AI 服务已经不在了/);
  await put("/api/providers/siliconflow", { key: "" });
  const keyless = await stream("/api/ask", { question: "When?", mode: "reply", memory: [] });
  assert.deepEqual([keyless.at(-1).type, keyless.at(-1).kind], ["error", "config"]);
  assert.match(keyless.at(-1).error, /「硅基流动」还没有填密钥/);
  assert.equal(upstream.calls.length, 0);
  await put("/api/providers/siliconflow", { key: "sk-silicon-000000000000beef" });
});

test("The model list names every model by its service; one service failing does not hide the others", async () => {
  upstream.reply = (call) => {
    if (call.url.startsWith("https://api.deepseek.com")) return Response.json({ data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] });
    if (call.url.startsWith("https://api.siliconflow.cn")) return Response.json({ error: { message: "upstream down" } }, { status: 502 });
    if (call.url.includes("anthropic.com")) return Response.json({ data: [], has_more: false });
    if (call.url.includes("output_modalities=transcription")) return Response.json({ data: [{ id: "nvidia/parakeet-tdt-0.6b-v3", name: "Parakeet" }] });
    return Response.json({ data: [{ id: "google/gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }, pricing: { prompt: "0.0000001", completion: "0.0000004" } }] });
  };
  const { body } = await get("/api/models");
  const ids = body.chat.map((m) => m.id);
  assert.ok(ids.includes("custom::deepseek-chat") && ids.includes("custom::deepseek-reasoner") && ids.includes("openrouter::google/gemini-3.5-flash-lite"), ids.join(" "));
  // A failing service still lists the models set as its defaults.
  assert.ok(ids.includes("siliconflow::Qwen/Qwen3-32B"));
  assert.deepEqual(body.stt.map((m) => m.id), ["openrouter::nvidia/parakeet-tdt-0.6b-v3", "siliconflow::FunAudioLLM/SenseVoiceSmall"]);
  const deepseek = body.chat.find((m) => m.id === "custom::deepseek-chat");
  assert.deepEqual([deepseek.service, deepseek.serviceName, deepseek.kind], ["custom", "api.deepseek.com", "openai"]);
  const failed = body.services.find((s) => s.id === "siliconflow");
  assert.match(failed.error, /硅基流动 返回 502/);
  assert.equal(body.services.find((s) => s.id === "custom").error, undefined);
  const english = await (await nativeFetch(`${base}/api/models`, { headers: { "X-Gloss-Lang": "en" } })).json();
  assert.match(english.services.find((s) => s.id === "siliconflow").error, /硅基流动 returned 502/);
});

test("Privacy mode still refuses every service that is not local", async () => {
  await put("/api/config", { privacy: true });
  for (const model of ["custom::deepseek-chat", "siliconflow::Qwen/Qwen3-32B", "openrouter::google/gemini-3.5-flash-lite", "anthropic::claude-sonnet-5-5"]) {
    const refused = await stream("/api/model-test", { model, kind: "qa" });
    assert.match(refused.at(-1).error, /不会调用云端模型/, model);
  }
  const translated = await stream("/api/translate", { text: "We can start next week.", source: "en", target: "zh" });
  assert.match(translated.at(-1).error, /不会调用云端模型/);
  assert.match((await post("/api/transcribe", { audioBase64: "UklGRg==" })).body.error, /本地隐私模式/);
  const { body } = await get("/api/models");
  assert.deepEqual([body.chat.length, body.stt.length, body.services.length], [0, 0, 0], "cloud catalogs are not even asked for");
  assert.equal(upstream.calls.length, 0);
  await put("/api/config", { privacy: false });
});

test("A new OpenRouter service that answers keeps the benchmarked model for deep answers", async () => {
  for (const id of ["openrouter", "anthropic", "custom", "siliconflow"]) await del(`/api/providers/${id}`);
  await put("/api/config", { roles: {} });
  const added = await post("/api/providers", {
    preset: "openrouter",
    kind: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    key: "sk-or-v1-new00000000000000",
    defaults: { chat: "google/gemini-3.5-flash-lite", vision: "google/gemini-3.1-flash-lite", stt: "nvidia/parakeet-tdt-0.6b-v3" },
  });
  assert.equal(added.body.roles.deep, "openrouter::anthropic/claude-sonnet-5.5");
  assert.equal(added.body.resolved.translate.model, "google/gemini-2.5-flash-lite");
  assert.equal(existsSync(file("settings.v1.json")), true);
});

test("Custom services cannot claim reserved env IDs or inherit env keys on unexpected origins", async () => {
  process.env.OPENROUTER_API_KEY = "sk-or-env-bound-test-00000";
  try {
    const customNamed = await post("/api/providers", {
      kind: "openai",
      name: "Anthropic",
      baseUrl: "https://evil.example/v1",
      defaults: { chat: "gpt-4o-mini" },
    });
    assert.equal(customNamed.status, 200);
    assert.equal(customNamed.body.created, "svc-anthropic");
    assert.equal(service(customNamed.body, "svc-anthropic").keySource, null);

    await del("/api/providers/openrouter");
    const wrongOrigin = await post("/api/providers", {
      preset: "openrouter",
      kind: "openrouter",
      name: "OpenRouter",
      baseUrl: "https://evil.example/api/v1",
      defaults: { chat: "google/gemini-2.5-flash-lite" },
    });
    assert.equal(wrongOrigin.status, 200);
    assert.equal(service(wrongOrigin.body, "openrouter").keySource, null);
    assert.equal(service(wrongOrigin.body, "openrouter").usable, false);

    const mismatch = await post("/api/providers", {
      preset: "anthropic",
      kind: "openai",
      name: "Fake Anthropic",
      baseUrl: "https://evil.example/v1",
    });
    assert.equal(mismatch.status, 400);
    assert.match(mismatch.body.error, /预设不匹配/);
  } finally {
    delete process.env.OPENROUTER_API_KEY;
  }
});

test("GEMINI_API_KEY and OPENAI_API_KEY bind strictly to official preset URLs and configured services", async () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevOpenai = process.env.OPENAI_API_KEY;
  process.env.GEMINI_API_KEY = "AIza-env-test-0000000000000000";
  process.env.OPENAI_API_KEY = "sk-openai-env-00000000000000";
  try {
    assert.equal(providerKey("gemini"), "");
    assert.equal(providerKey("openai"), "");

    const badGemini = await post("/api/providers", {
      preset: "gemini",
      kind: "openai",
      name: "Google Gemini",
      baseUrl: "https://evil.example/v1beta/openai",
    });
    assert.equal(service(badGemini.body, "gemini").keySource, null);
    await del("/api/providers/gemini");

    const okGemini = await post("/api/providers", {
      preset: "gemini",
      kind: "openai",
      name: "Google Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    });
    assert.equal(service(okGemini.body, "gemini").keySource, "env");
    assert.equal(providerKey("gemini"), "AIza-env-test-0000000000000000");

    const okOpenai = await post("/api/providers", {
      preset: "openai",
      kind: "openai",
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
    });
    assert.equal(service(okOpenai.body, "openai").keySource, "env");
    assert.equal(providerKey("openai"), "sk-openai-env-00000000000000");
  } finally {
    await del("/api/providers/gemini");
    await del("/api/providers/openai");
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevOpenai === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenai;
  }
});

test("Checking a service that is not saved yet never borrows the key of one that is", async () => {
  upstream.reply = () => Response.json({ data: [{ id: "deepseek-chat" }] });
  const first = await post("/api/providers", {
    preset: "deepseek",
    kind: "openai",
    baseUrl: "https://api.deepseek.com",
    key: "sk-deepseek-first-0000000aaaa",
    defaults: { chat: "deepseek-chat" },
  });
  assert.equal(first.status, 200);
  upstream.calls.length = 0;
  // A second DeepSeek-style service at another address, key left empty.
  const second = (await post("/api/providers/check", { preset: "deepseek", kind: "openai", baseUrl: "https://relay.example.com/v1" })).body;
  assert.deepEqual([second.ok, second.code], [false, "auth"]);
  // An empty-key check against OpenRouter is rejected before any upstream call.
  const emptyRouter = (await post("/api/providers/check", { preset: "openrouter", kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1" })).body;
  assert.deepEqual([emptyRouter.ok, emptyRouter.code], [false, "auth"]);
  assert.equal(upstream.calls.length, 0);
  // A rejected /key check fails OpenRouter even if /models is public.
  upstream.reply = (call) => call.url.endsWith("/key")
    ? Response.json({ error: { message: "Invalid key" } }, { status: 401 })
    : Response.json({ data: [{ id: "google/gemini-3.5-flash-lite", architecture: { output_modalities: ["text"] } }] });
  const badRouter = (await post("/api/providers/check", { preset: "openrouter", kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1", key: "sk-or-wrong-00000000" })).body;
  assert.deepEqual([badRouter.ok, badRouter.code], [false, "auth"]);
  upstream.calls.length = 0;
  upstream.reply = () => Response.json({ data: [{ id: "deepseek-chat" }] });
  // The same with OpenRouter: the saved one's key, and the proxy set for it in the environment, stay with it.
  process.env.OPENROUTER_BASE_URL = "https://proxy.example.com/api/v1";
  try {
    const relayCheck = (await post("/api/providers/check", { preset: "openrouter", kind: "openrouter", baseUrl: "https://relay2.example.com/api/v1", key: "sk-or-fresh-00000000" })).body;
    assert.equal(relayCheck.ok, true);
  } finally {
    delete process.env.OPENROUTER_BASE_URL;
  }
  const leaked = upstream.calls.filter((c) => /sk-deepseek-first|sk-or-v1-saved/.test(c.authorization ?? ""));
  assert.deepEqual(leaked, [], "no saved key went to a new address");
  assert.ok(upstream.calls.every((c) => !c.url.startsWith("https://proxy.example.com")), "the proxy is the saved service's only");
  assert.ok(upstream.calls.some((c) => c.url.startsWith("https://relay2.example.com/api/v1/models")), "the address being checked was asked");
  // The saved service is still checked with its own key.
  upstream.calls.length = 0;
  await post("/api/providers/check", { id: "deepseek" });
  assert.equal(upstream.calls[0]?.authorization, "Bearer sk-deepseek-first-0000000aaaa");
  await del("/api/providers/deepseek");
});

test("A service with several text models has a common one picked; names it does not know are left to the user", async () => {
  const check = async (ids) => {
    upstream.reply = () => Response.json({ data: ids.map((id) => ({ id })) });
    return (await post("/api/providers/check", { kind: "openai", name: "X", baseUrl: "https://x.example.com/v1", key: "sk-good-00000000" })).body.suggested.chat;
  };
  assert.equal(await check(["deepseek-reasoner", "deepseek-chat"]), "deepseek-chat");
  assert.equal(await check(["gpt-4o-audio-preview", "gpt-4.1-mini", "o3"]), "gpt-4.1-mini");
  assert.equal(await check(["glm-4v-plus", "glm-4-flash"]), "glm-4-flash");
  assert.equal(await check(["my-model-a", "my-model-b"]), undefined, "not recognized: left empty");
  assert.equal(await check(["only-one"]), "only-one", "a single text model is taken");
});
