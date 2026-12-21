import assert from "node:assert/strict";
import test from "node:test";
import { alwaysLocal, dataMode, dataRoutes, describeMode, describeRoute, recordingNote, shortWhere } from "../src/lib/data-routes.mjs";

const openrouter = { id: "openrouter", name: "OpenRouter", kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1" };
const ollama = { id: "local", name: "Ollama", kind: "local", baseUrl: "http://127.0.0.1:11434/v1" };
const lanOllama = { id: "local", name: "Ollama", kind: "local", baseUrl: "http://192.168.1.20:11434/v1" };
const invite = {
  id: "invite-1",
  name: "Gloss 试用",
  kind: "openai",
  baseUrl: "https://try.example.org/v1",
  inviteExpiresAt: "2026-12-09T00:00:00Z",
  invite: { profile: "direct", sources: { stt: "openai", chat: "gemini", translate: "gemini", vision: "gemini", deep: "anthropic" }, deepChoices: [] },
};
const role = (provider, model) => ({ provider: provider.id, name: provider.name, model });

/** Settings with every job on one service; `over` replaces parts. */
function config(over = {}) {
  return {
    providers: [openrouter],
    resolved: {
      stt: role(openrouter, "nvidia/parakeet-tdt-0.6b-v3"),
      translate: role(openrouter, "google/gemini-2.5-flash-lite"),
      answer: role(openrouter, "google/gemini-3.5-flash-lite"),
      deep: role(openrouter, "anthropic/claude-sonnet-5.5"),
      screen: role(openrouter, "google/gemini-3.1-flash-lite"),
      notes: role(openrouter, "google/gemini-3.5-flash-lite"),
      embed: null,
    },
    privacy: false,
    inviteService: null,
    sttEngine: "auto",
    meetingLang: "en",
    targetLang: "zh",
    translateMode: "full",
    localTranslate: false,
    screenMode: "smart",
    checkpoints: true,
    localStt: "onnx-community/whisper-base",
    ...over,
  };
}
const byJob = (routes) => Object.fromEntries(routes.map((r) => [r.job, r]));

test("Own services: every job goes to the service, screens are read here first on Windows", () => {
  const { mode, routes } = dataRoutes(config(), { ocr: true });
  assert.equal(mode, "service");
  const r = byJob(routes);
  assert.deepEqual([r.stt.place, r.stt.how, r.stt.service], ["service", "cloud", "OpenRouter"]);
  assert.deepEqual([r.translate.place, r.translate.how], ["service", "model"]);
  assert.deepEqual([r.screen.place, r.screen.how], ["service", "ocrText"]);
  // No embedding model: keywords, here.
  assert.deepEqual([r.search.place, r.search.how], ["device", "keyword"]);
  assert.equal(shortWhere(r.screen, "zh"), "本机 → OpenRouter");
  assert.match(describeRoute(r.stt, "zh"), /声音片段发给 OpenRouter（nvidia\/parakeet-tdt-0.6b-v3）/);
  assert.match(describeMode("service", "en"), /not through any Gloss server/);
});

test("Without the system's text recognition, screenshots go to the model", () => {
  const r = byJob(dataRoutes(config(), { ocr: false }).routes);
  assert.equal(r.screen.how, "vision");
  assert.match(describeRoute(r.screen, "en"), /no built-in text recognition, so screenshots are sent to OpenRouter/);
  const always = byJob(dataRoutes(config({ screenMode: "image" }), { ocr: true }).routes);
  assert.equal(always.screen.how, "image");
});

test("Privacy mode: Whisper in the browser, a model on this computer, nothing outward", () => {
  const privacy = config({
    privacy: true,
    providers: [openrouter, ollama],
    resolved: {
      stt: null,
      translate: role(ollama, "qwen3:8b"),
      answer: role(ollama, "qwen3:8b"),
      deep: role(ollama, "qwen3:8b"),
      screen: null,
      notes: role(ollama, "qwen3:8b"),
      embed: null,
    },
  });
  const { mode, routes } = dataRoutes(privacy, { ocr: true, browserSpeech: true });
  assert.equal(mode, "device");
  for (const route of routes) assert.ok(["device", "off"].includes(route.place), `${route.job} is ${route.place}`);
  const r = byJob(routes);
  assert.deepEqual([r.stt.how, r.stt.model], ["whisper", "onnx-community/whisper-base"]);
  assert.equal(r.screen.how, "ocrOnly");
  assert.match(describeRoute(r.answer, "zh"), /交给本机的 Ollama（qwen3:8b）/);
  // Elsewhere than Windows nothing can read the screen without a local model that sees images.
  assert.equal(byJob(dataRoutes(privacy, { ocr: false }).routes).screen.how, "noReader");
  // The local text model also reads screens, but only as text: never a screenshot.
  const textOnly = { ...privacy, resolved: { ...privacy.resolved, screen: role(ollama, "qwen3:8b") } };
  assert.deepEqual([byJob(dataRoutes(textOnly, { ocr: true }).routes).screen.how, byJob(dataRoutes(textOnly, { ocr: true }).routes).screen.place], ["ocrTextOnly", "device"]);
  assert.equal(byJob(dataRoutes(textOnly, { ocr: false }).routes).screen.how, "noReader");
  // A local model that sees images gets the screenshots, still on this computer.
  const seeing = { ...privacy, resolved: { ...privacy.resolved, screen: role(ollama, "qwen3-vl:8b") } };
  assert.deepEqual([byJob(dataRoutes(seeing, { ocr: false }).routes).screen.how, byJob(dataRoutes(seeing, { ocr: false }).routes).screen.place], ["vision", "device"]);
});

test("A model server on the local network is named as such", () => {
  const lan = config({ privacy: true, providers: [lanOllama], resolved: { ...config().resolved, stt: null, answer: role(lanOllama, "qwen3:8b") } });
  const r = byJob(dataRoutes(lan).routes);
  assert.equal(r.answer.place, "lan");
  assert.match(describeRoute(r.answer, "en"), /on your local network/);
});

test("An invitation: the trial gateway, and the provider behind each job", () => {
  const trial = config({
    providers: [openrouter, invite],
    inviteService: invite.id,
    resolved: {
      stt: role(invite, "gpt-transcribe"),
      translate: role(invite, "gemini-3.5-flash-lite"),
      answer: role(invite, "gemini-3.5-flash-lite"),
      deep: role(invite, "claude-sonnet-5-5"),
      screen: role(invite, "gemini-3.5-flash-lite"),
      notes: role(invite, "gemini-3.5-flash-lite"),
      embed: null,
    },
  });
  const { mode, routes } = dataRoutes(trial, { ocr: true });
  assert.equal(mode, "trial");
  const r = byJob(routes);
  assert.deepEqual([r.stt.place, r.stt.upstream], ["trial", "OpenAI"]);
  assert.equal(r.deep.upstream, "Anthropic");
  assert.equal(shortWhere(r.translate, "en"), "Google Gemini");
  assert.match(describeRoute(r.stt, "zh"), /经 try\.example\.org 发给 OpenAI（gpt-transcribe）/);
  const summary = describeMode("trial", "zh", invite);
  for (const name of ["OpenAI", "Google Gemini", "Anthropic"]) assert.ok(summary.includes(name), name);
  assert.match(summary, /try\.example\.org/);
  assert.match(summary, /留存策略由该网关运营方决定/);
  assert.match(describeMode("trial", "zh", { ...invite, baseUrl: "https://try.meetgloss.com/v1" }), /不保存音频、文字和截图/);
  // Privacy mode wins over an invitation.
  assert.equal(dataMode({ ...trial, privacy: true }), "device");
});

test("The browser's recognizer is named as the browser's service, and each stream is told apart", () => {
  const noCloud = config({ resolved: { ...config().resolved, stt: null } });
  const mic = byJob(dataRoutes(noCloud, { browserSpeech: true, source: "mic" }).routes).stt;
  assert.deepEqual([mic.place, mic.how], ["browser", "browser"]);
  assert.match(describeRoute(mic, "en"), /Chrome sends the audio to Google, Edge to Microsoft/);
  const both = byJob(dataRoutes(config({ sttEngine: "browser" }), { browserSpeech: true, source: "both" }).routes).stt;
  assert.equal(both.place, "browser");
  assert.deepEqual(both.parts.map((p) => [p.channel, p.how]), [["mic", "browser"], ["system", "cloud"]]);
  assert.match(describeRoute(both, "zh"), /^麦克风：浏览器自带的识别.*电脑声音：声音片段发给 OpenRouter/);
});

test("Translation: off, the same language, or the browser's translator first", () => {
  assert.equal(byJob(dataRoutes(config({ translateMode: "off" })).routes).translate.how, "off");
  assert.equal(byJob(dataRoutes(config({ meetingLang: "zh" })).routes).translate.how, "same");
  const first = byJob(dataRoutes(config({ localTranslate: true }), { browserTranslator: true }).routes).translate;
  assert.deepEqual([first.place, first.how], ["service", "browserFirst"]);
  const only = byJob(dataRoutes(config({ localTranslate: true, resolved: { ...config().resolved, translate: null } }), { browserTranslator: true }).routes).translate;
  assert.deepEqual([only.place, only.how], ["device", "browserTranslator"]);
  assert.equal(byJob(dataRoutes(config({ translateMode: "gloss" })).routes).translate.how, "gloss");
});

test("English computer audio in the Windows app gets a local draft; notes can be off", () => {
  const env = { desktop: true, windows: true, source: "tab" };
  assert.equal(byJob(dataRoutes(config(), env).routes).stt.draft, true);
  assert.equal(byJob(dataRoutes(config({ meetingLang: "fr" }), env).routes).stt.draft, undefined);
  assert.equal(byJob(dataRoutes(config(), { ...env, windows: false }).routes).stt.draft, undefined);
  assert.equal(byJob(dataRoutes(config({ checkpoints: false })).routes).notes.place, "off");
});

test("Mac v1 reports local Vosk drafts only for eligible cloud English computer audio", () => {
  const env = { desktop: true, mac: true, source: "both" };
  const speech = (settings, surface = {}) => byJob(dataRoutes(config(settings), { ...env, ...surface }).routes).stt;
  assert.equal(speech({ speechPipeline: "v1" }).draft, true);
  for (const lang of ["zh", "en"]) assert.match(describeRoute(speech({}), lang, { mac: true }), /Vosk/);
  for (const settings of [{ privacy: true }, { meetingLang: "zh" }, { sttEngine: "local" }, { speechPipeline: "v2" }])
    assert.equal(speech(settings).draft, undefined);
  assert.equal(speech({}, { source: "mic" }).draft, undefined);
  assert.equal(speech({}, { desktop: false }).draft, undefined);
});

test("Web search: off in privacy mode and when not set up, otherwise straight to the search service", () => {
  const tavily = { kind: "tavily", name: "Tavily", key: "…wxyz", usable: true };
  const on = byJob(dataRoutes(config({ search: tavily })).routes).web;
  assert.deepEqual([on.place, on.service, on.how], ["service", "Tavily", "query"]);
  assert.match(describeRoute(on, "zh"), /一句搜索词发给 Tavily/);
  assert.equal(byJob(dataRoutes(config()).routes).web.how, "unset");
  assert.equal(byJob(dataRoutes(config({ search: tavily, privacy: true })).routes).web.how, "privacy");
  for (const [provider, name] of [["tavily", "Tavily"], ["deepseek", "DeepSeek"]]) {
    const search = { kind: "trial", provider, name, key: null, usable: true };
    const trial = byJob(dataRoutes(config({ search })).routes).web;
    assert.deepEqual([trial.place, trial.how, shortWhere(trial, "zh")], ["trial", "trialQuery", name]);
    for (const lang of ["zh", "en"]) assert.ok(describeRoute(trial, lang).includes(name));
    const exhausted = byJob(dataRoutes(config({ search: { ...search, usable: false, status: "exhausted" } })).routes).web;
    assert.equal(exhausted.place, "off");
  }
});

test("A job no service can do says so", () => {
  const r = byJob(dataRoutes(config({ resolved: { ...config().resolved, answer: null } })).routes);
  assert.deepEqual([r.answer.place, r.answer.how], ["none", "none"]);
  assert.match(describeRoute(r.answer, "zh"), /到「AI 服务」添加一个/);
  assert.ok(alwaysLocal("zh", { windows: true }).some((line) => line.includes("Windows 自带的文字识别")));
});

test("Where data goes: the meeting recording stays on the device, is off by default, and is said in both languages", () => {
  const zh = recordingNote("zh");
  assert.match(zh, /本机临时保留/);
  assert.match(zh, /默认不保存/);
  assert.match(zh, /这场会议的文件夹/);
  assert.match(zh, /不会额外发往任何云端/);
  assert.doesNotMatch(zh, /本地/);
  const web = recordingNote("en", { web: true });
  assert.match(web, /in this browser/);
  assert.match(web, /IndexedDB/);
  assert.match(web, /never sent to any cloud service/);
  assert.match(web, /privacy mode/);
  assert.match(recordingNote("en", { saveAudio: true }), /ticked by default/);
  assert.match(recordingNote("zh", { saveAudio: true }), /默认勾选保存/);
});
