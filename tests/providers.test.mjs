// AI services: the shapes shared by the server and the browser. References,
// which service does each job, how speech is recognized, and settings from
// before services could be added one by one.
import test from "node:test";
import assert from "node:assert/strict";
import {
  OPENROUTER_MODELS,
  PRESETS,
  capsOf,
  isLocalUrl,
  isRef,
  makeRef,
  parseRef,
  pickSttEngine,
  resolveRoles,
} from "../src/lib/providers.mjs";
import { convertModelId, migrateV1 } from "../server/migrate.mjs";

const openrouter = { ...PRESETS.find((p) => p.id === "openrouter"), usable: true };
const deepseek = { id: "deepseek", name: "DeepSeek", kind: "openai", baseUrl: "https://api.deepseek.com", defaults: { chat: "deepseek-chat" }, usable: true };
const silicon = {
  id: "siliconflow",
  name: "硅基流动",
  kind: "openai",
  baseUrl: "https://api.siliconflow.cn/v1",
  defaults: { chat: "Qwen/Qwen3-32B", vision: "Qwen/Qwen3-VL-32B", stt: "FunAudioLLM/SenseVoiceSmall", embed: "BAAI/bge-m3" },
  usable: true,
};
const ollama = { id: "local", name: "Ollama", kind: "local", baseUrl: "http://127.0.0.1:11434/v1", defaults: { chat: "qwen3:8b" }, usable: true };
const used = (resolved) => Object.fromEntries(Object.entries(resolved).map(([role, r]) => [role, r?.ref ?? null]));

test("A model reference is the service id, two colons, and the model id as the service writes it", () => {
  assert.deepEqual(parseRef("deepseek::deepseek-chat"), { id: "deepseek", model: "deepseek-chat" });
  assert.deepEqual(parseRef("local::qwen3:8b"), { id: "local", model: "qwen3:8b" });
  assert.deepEqual(parseRef("siliconflow::FunAudioLLM/SenseVoiceSmall"), { id: "siliconflow", model: "FunAudioLLM/SenseVoiceSmall" });
  assert.equal(makeRef("openrouter", "google/gemini-2.5-flash-lite"), "openrouter::google/gemini-2.5-flash-lite");
  for (const bad of ["auto", "google/gemini-2.5-flash-lite", "x::model", "Bad Id::model", "deepseek::", undefined, 3]) assert.equal(parseRef(bad), null, String(bad));
  assert.equal(isRef("deepseek::deepseek-chat"), true);
  assert.equal(isRef("deepseek::not a model"), false);
});

test("One service does every job it has a model for", () => {
  assert.deepEqual(used(resolveRoles({ providers: [deepseek] })), {
    stt: null,
    translate: "deepseek::deepseek-chat",
    answer: "deepseek::deepseek-chat",
    deep: "deepseek::deepseek-chat",
    screen: null,
    notes: "deepseek::deepseek-chat",
    embed: null,
  });
  // OpenRouter keeps the model benchmarked for translation.
  assert.deepEqual(used(resolveRoles({ providers: [openrouter] })), {
    stt: `openrouter::${OPENROUTER_MODELS.stt}`,
    translate: `openrouter::${OPENROUTER_MODELS.translate}`,
    answer: `openrouter::${OPENROUTER_MODELS.answer}`,
    deep: `openrouter::${OPENROUTER_MODELS.answer}`,
    screen: `openrouter::${OPENROUTER_MODELS.screen}`,
    notes: `openrouter::${OPENROUTER_MODELS.answer}`,
    embed: `openrouter::${OPENROUTER_MODELS.embed}`,
  });
  // Once the user picks another text model for OpenRouter, translation follows it.
  const chosen = { ...openrouter, defaults: { ...openrouter.defaults, chat: "openai/gpt-4.1-mini" } };
  assert.equal(resolveRoles({ providers: [chosen] }).translate.ref, "openrouter::openai/gpt-4.1-mini");
});

test("Automatic takes the first service, in order, that can do the job", () => {
  const resolved = resolveRoles({ providers: [deepseek, silicon] });
  assert.equal(resolved.answer.ref, "deepseek::deepseek-chat");
  assert.equal(resolved.stt.ref, "siliconflow::FunAudioLLM/SenseVoiceSmall", "the first one that transcribes");
  assert.equal(resolved.screen.ref, "siliconflow::Qwen/Qwen3-VL-32B");
  assert.equal(resolved.embed.ref, "siliconflow::BAAI/bge-m3");
  assert.equal(resolved.answer.auto, true);
  // A service without its key is passed over.
  assert.equal(resolveRoles({ providers: [{ ...deepseek, usable: false }, silicon] }).answer.ref, "siliconflow::Qwen/Qwen3-32B");
});

test("A chosen model wins; deep answers and notes follow the answer model unless they have their own", () => {
  const roles = { answer: "siliconflow::deepseek-ai/DeepSeek-V3", translate: "auto" };
  const resolved = resolveRoles({ providers: [deepseek, silicon], roles });
  assert.equal(resolved.answer.ref, "siliconflow::deepseek-ai/DeepSeek-V3");
  assert.equal(resolved.answer.auto, false);
  assert.equal(resolved.deep.ref, resolved.answer.ref);
  assert.equal(resolved.notes.ref, resolved.answer.ref);
  assert.equal(resolved.translate.ref, "deepseek::deepseek-chat");
  const own = resolveRoles({ providers: [deepseek, silicon], roles: { ...roles, deep: "deepseek::deepseek-reasoner" } });
  assert.equal(own.deep.ref, "deepseek::deepseek-reasoner");
  // A choice whose service is gone falls back to automatic.
  assert.equal(resolveRoles({ providers: [deepseek], roles }).answer.ref, "deepseek::deepseek-chat");
});

test("Privacy mode only uses local services, and no service hears the speech", () => {
  const resolved = resolveRoles({ providers: [openrouter, ollama], roles: { answer: "openrouter::openai/gpt-4.1-mini" }, privacy: true });
  assert.deepEqual(used(resolved), {
    stt: null,
    translate: "local::qwen3:8b",
    answer: "local::qwen3:8b",
    deep: "local::qwen3:8b",
    // The local text model gets the text local OCR read.
    screen: "local::qwen3:8b",
    notes: "local::qwen3:8b",
    embed: null,
  });
  assert.equal(resolveRoles({ providers: [openrouter], privacy: true }).answer, null);
});

test("A service's capabilities: set by hand or by its preset, else what it has a model for", () => {
  assert.deepEqual(capsOf(silicon), { text: true, vision: true, stt: true, embed: true });
  assert.deepEqual(capsOf(deepseek), { text: true, vision: false, stt: false, embed: false });
  assert.deepEqual(capsOf({ ...deepseek, caps: { vision: true } }), { text: true, vision: true, stt: false, embed: false });
});

test("Presets: unique ids, an address each, no model IDs except OpenRouter's", () => {
  assert.equal(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length);
  for (const preset of PRESETS) {
    assert.match(preset.id, /^[a-z0-9-]{2,32}$/);
    if (preset.kind !== "anthropic") assert.match(preset.baseUrl, /^https?:\/\/[^\s/]+/, preset.id);
    assert.equal(preset.baseUrl.endsWith("/"), false, preset.id);
    if (preset.id !== "openrouter") assert.equal(preset.defaults, undefined, `${preset.id} has no built-in model`);
    assert.ok(preset.name && preset.nameEn);
  }
  const address = (id) => PRESETS.find((p) => p.id === id).baseUrl;
  assert.equal(address("deepseek"), "https://api.deepseek.com");
  assert.equal(address("siliconflow"), "https://api.siliconflow.cn/v1");
  assert.equal(address("bailian"), "https://dashscope.aliyuncs.com/compatible-mode/v1");
  assert.equal(address("ark"), "https://ark.cn-beijing.volces.com/api/v3");
});

test("Speech: automatic prefers a service, then the browser for the microphone alone, then Whisper", () => {
  const pick = (input) => pickSttEngine({ browser: true, ...input });
  assert.deepEqual(pick({ cloud: true, source: "both" }), { mic: "cloud", system: "cloud" });
  assert.deepEqual(pick({ cloud: false, source: "mic" }), { mic: "browser", system: null });
  assert.deepEqual(pick({ cloud: false, source: "mic", browser: false }), { mic: "local", system: null });
  assert.deepEqual(pick({ cloud: false, source: "mic", desktop: true }), { mic: "local", system: null }, "the desktop app has no browser recognizer");
  assert.deepEqual(pick({ cloud: false, source: "mic", lang: "auto" }), { mic: "local", system: null }, "the browser hears one known language");
  // Computer audio is never heard by the browser's recognizer.
  assert.deepEqual(pick({ cloud: false, source: "tab" }), { mic: null, system: "local" });
  assert.deepEqual(pick({ cloud: false, source: "both" }), { mic: "local", system: "local" });
  assert.deepEqual(pick({ cloud: true, privacy: true, source: "both" }), { mic: "local", system: "local" });
});

test("Speech: a chosen way is kept where it can work", () => {
  const pick = (input) => pickSttEngine({ browser: true, cloud: true, ...input });
  assert.deepEqual(pick({ setting: "local", source: "both" }), { mic: "local", system: "local" });
  assert.deepEqual(pick({ setting: "cloud", source: "mic" }), { mic: "cloud", system: null });
  assert.deepEqual(pick({ setting: "browser", source: "both" }), { mic: "browser", system: "cloud" });
  assert.deepEqual(pick({ setting: "browser", source: "both", cloud: false }), { mic: "browser", system: "local" });
  assert.deepEqual(pick({ setting: "browser", source: "mic", browser: false, cloud: false }), { mic: "local", system: null });
  assert.deepEqual(pick({ setting: "browser", privacy: true, source: "mic" }), { mic: "local", system: null });
});

test("Version 1 model IDs say where they went by their prefix", () => {
  assert.deepEqual(convertModelId("claude-sonnet-5-5"), { id: "anthropic", model: "claude-sonnet-5-5" });
  assert.deepEqual(convertModelId("custom/deepseek-chat"), { id: "custom", model: "deepseek-chat" });
  assert.deepEqual(convertModelId("custom/Qwen/Qwen3-32B"), { id: "custom", model: "Qwen/Qwen3-32B" });
  assert.deepEqual(convertModelId("local/qwen3:8b"), { id: "local", model: "qwen3:8b" });
  assert.deepEqual(convertModelId("google/gemini-2.5-flash-lite"), { id: "openrouter", model: "google/gemini-2.5-flash-lite" });
  assert.deepEqual(convertModelId("anthropic/claude-sonnet-5.5"), { id: "openrouter", model: "anthropic/claude-sonnet-5.5" });
  assert.equal(convertModelId(""), null);
});

test("Version 1 settings: every service that was set up becomes one, the others are not created", () => {
  const { settings, secrets } = migrateV1(
    {
      translateModel: "custom/deepseek-chat",
      qaModel: "claude-haiku-5-5",
      deepModel: "claude-sonnet-5-5",
      screenModel: "google/gemini-3.1-flash-lite",
      notesModel: "claude-haiku-5-5",
      sttModel: "custom/FunAudioLLM/SenseVoiceSmall",
      micEngine: "cloud",
      openrouterBaseUrl: "https://relay.example/api/v1/",
      customBaseUrl: "https://api.siliconflow.cn/v1/",
      customEmbedModel: "BAAI/bge-m3",
      localBaseUrl: "http://127.0.0.1:1234/v1",
      localModel: "local/gemma3:12b",
      localEmbedModel: "nomic-embed-text",
      meetingLang: "fr",
      myNames: ["Kai"],
    },
    { openrouter: " sk-or-v1-aaaaaaaaaaaaaaaaaaaa ", anthropic: "sk-ant-bbbbbbbbbbbbbbbbbbbb", custom: "sk-cccccccccccccccccccc" },
  );
  assert.equal(settings.version, 2);
  assert.deepEqual(settings.providers.map((p) => [p.id, p.kind, p.name, p.baseUrl]), [
    ["openrouter", "openrouter", "OpenRouter", "https://relay.example/api/v1"],
    ["anthropic", "anthropic", "Anthropic", ""],
    ["custom", "openai", "硅基流动", "https://api.siliconflow.cn/v1"],
    ["local", "local", "LM Studio", "http://127.0.0.1:1234/v1"],
  ]);
  const defaults = Object.fromEntries(settings.providers.map((p) => [p.id, p.defaults]));
  assert.deepEqual(defaults.anthropic, { chat: "claude-haiku-5-5", vision: "claude-haiku-5-5" });
  assert.deepEqual(defaults.custom, { chat: "deepseek-chat", stt: "FunAudioLLM/SenseVoiceSmall", embed: "BAAI/bge-m3" });
  assert.deepEqual(defaults.local, { chat: "gemma3:12b", vision: "gemma3:12b", embed: "nomic-embed-text" });
  assert.deepEqual(settings.roles, {
    stt: "custom::FunAudioLLM/SenseVoiceSmall",
    translate: "custom::deepseek-chat",
    answer: "anthropic::claude-haiku-5-5",
    screen: "openrouter::google/gemini-3.1-flash-lite",
    deep: "anthropic::claude-sonnet-5-5",
  });
  assert.equal(settings.sttEngine, "cloud");
  // What is not about services is kept, and nothing of version 1 is left behind.
  assert.equal(settings.meetingLang, "fr");
  assert.deepEqual(settings.myNames, ["Kai"]);
  for (const key of ["translateModel", "qaModel", "sttModel", "micEngine", "customBaseUrl", "localModel", "openrouterBaseUrl"]) assert.equal(key in settings, false, key);
  assert.deepEqual(secrets, { providers: { openrouter: "sk-or-v1-aaaaaaaaaaaaaaaaaaaa", anthropic: "sk-ant-bbbbbbbbbbbbbbbbbbbb", custom: "sk-cccccccccccccccccccc" } });
});

test("Version 1 settings: a key in the environment counts, the browser microphone becomes automatic", () => {
  const untouched = migrateV1({}, {}, { OPENROUTER_API_KEY: "sk-or-v1-env0000000000000000" });
  assert.deepEqual(untouched.settings.providers.map((p) => p.id), ["openrouter"]);
  assert.deepEqual(untouched.settings.roles, {
    stt: "auto",
    translate: "auto",
    answer: "auto",
    screen: "auto",
    // Version 1 answered deep questions with its own model when nothing was chosen.
    deep: `openrouter::${OPENROUTER_MODELS.deep}`,
  });
  assert.equal(untouched.settings.sttEngine, "auto");
  assert.deepEqual(untouched.secrets, { providers: {} }, "the key stays in the environment");

  // Models of a service that was never set up go back to automatic.
  const onlyClaude = migrateV1({ translateModel: "google/gemini-2.5-flash-lite", qaModel: "claude-haiku-5-5", micEngine: "browser" }, { anthropic: "sk-ant-bbbbbbbbbbbbbbbbbbbb" });
  assert.deepEqual(onlyClaude.settings.providers.map((p) => p.id), ["anthropic"]);
  assert.equal(onlyClaude.settings.roles.translate, "auto");
  assert.equal(onlyClaude.settings.roles.answer, "anthropic::claude-haiku-5-5");
  assert.equal(onlyClaude.settings.sttEngine, "auto");

  // Nothing set up at all: no services.
  assert.deepEqual(migrateV1({ meetingLang: "en" }, {}).settings.providers, []);
  // Privacy mode was on: the local server is a service, even without a model.
  assert.deepEqual(migrateV1({ privacy: true }, {}).settings.providers.map((p) => [p.id, p.name, p.baseUrl]), [["local", "Ollama", "http://127.0.0.1:11434/v1"]]);
  // An OpenAI key in the environment alone says nothing about where to send it.
  assert.deepEqual(migrateV1({}, {}, { OPENAI_API_KEY: "sk-env-000000000000" }).settings.providers, []);
});

test("Only this computer and private IPv4 addresses count as local; look-alike names do not", () => {
  for (const url of [
    "http://127.0.0.1:11434/v1",
    "http://192.168.1.20:1234/v1",
    "http://localhost:1234/v1",
    "http://[::1]:8080/v1",
    "http://10.0.0.5/v1",
    "http://172.16.0.1/v1",
    "http://172.31.255.254:9000",
  ])
    assert.equal(isLocalUrl(url), true, url);
  for (const url of [
    "https://127.evil.com/v1",
    "https://10.evil.com/v1",
    "https://192.168.evil.com/v1",
    "https://127.0.0.1.nip.io/v1",
    "http://172.32.0.1/v1",
    "http://172.15.0.1/v1",
    "http://192.169.0.1/v1",
    "http://localhost.evil.com/v1",
    "https://api.openai.com/v1",
    "ftp://127.0.0.1/v1",
    "not a url",
    "",
  ])
    assert.equal(isLocalUrl(url), false, url);
});

test("Version 1 settings: deep and notes models are kept on their own, whatever became of the answer model", () => {
  // No answer model was ever written: the default one answered.
  const noAnswer = migrateV1({ deepModel: "claude-sonnet-5-5", notesModel: "custom/deepseek-chat", customBaseUrl: "https://api.deepseek.com" }, { anthropic: "sk-ant-0000000000", custom: "sk-ds-000000000000" });
  assert.equal(noAnswer.settings.roles.answer, "auto");
  assert.equal(noAnswer.settings.roles.deep, "anthropic::claude-sonnet-5-5");
  assert.equal(noAnswer.settings.roles.notes, "custom::deepseek-chat");
  // The answer model's service had no key, so it was not created; the others were.
  const keyless = migrateV1(
    { qaModel: "google/gemini-3.5-flash-lite", deepModel: "claude-sonnet-5-5", notesModel: "custom/deepseek-chat", customBaseUrl: "https://api.deepseek.com" },
    { anthropic: "sk-ant-0000000000", custom: "sk-ds-000000000000" },
  );
  assert.equal(keyless.settings.providers.some((p) => p.id === "openrouter"), false);
  assert.equal(keyless.settings.roles.answer, "auto");
  assert.equal(keyless.settings.roles.deep, "anthropic::claude-sonnet-5-5");
  assert.equal(keyless.settings.roles.notes, "custom::deepseek-chat");
  // The same model as the answer needs no role of its own.
  const same = migrateV1({ qaModel: "claude-sonnet-5-5", deepModel: "claude-sonnet-5-5" }, { anthropic: "sk-ant-0000000000" });
  assert.equal(same.settings.roles.deep, undefined);
});
