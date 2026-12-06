// AI services in the browser: adding one (a wrong key, a right one, a service
// without a model list), what the page says when no service can transcribe,
// and a second service that hears Chinese through multipart uploads.
import test from "node:test";
import assert from "node:assert/strict";
import { cleanup, fakeOpenAI, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const skip = browser ? false : "no browser could be started";
test.after(cleanup);

/** An OpenAI-compatible service as settings.json holds it. */
const compat = (id, name, fake, defaults) => ({ id, name, kind: "openai", baseUrl: fake.url, defaults });

async function withApp(settings, options, run) {
  const gloss = await startGloss(await fakeProvider(), settings, options);
  const app = await openApp(browser, gloss.url);
  try {
    await run({ gloss, page: app.page, dialog: app.page.getByRole("dialog") });
  } finally {
    await app.close();
    await gloss.stop();
  }
}

test("Adding a service: a wrong key is refused, the right one connects, and its models are chosen", { skip, timeout: 90_000 }, async () => {
  const fake = await fakeOpenAI({ models: ["deepseek-chat", "deepseek-reasoner", "qwen-vl-max", "FunAudioLLM/SenseVoiceSmall"] });
  await withApp({ providers: [] }, { key: false }, async ({ gloss, page, dialog }) => {
    // With nothing connected, the banner leads straight to the first step.
    await page.locator('[data-action="add-first-service"]').click();
    const flow = dialog.locator("[data-add-service]");
    await flow.locator('[data-preset="deepseek"]').waitFor();
    assert.equal(await flow.getAttribute("data-add-service"), "1");
    await flow.locator('[data-preset="other"]').click();
    await flow.locator('[data-field="name"]').fill("My Relay");
    await flow.locator('[data-field="baseUrl"]').fill(fake.url);
    const next = flow.locator('[data-action="next"]');

    await flow.locator('[data-field="key"]').fill("sk-wrong-key-000000000000");
    await flow.locator('[data-action="check"]').click();
    await flow.locator('[data-check-result="auth"]').waitFor();
    assert.equal(await flow.locator("[data-check-result]").innerText(), "密钥无效");
    assert.ok(await next.isDisabled(), "a failed check does not let you go on");

    await flow.locator('[data-field="key"]').fill(fake.key);
    await flow.locator('[data-action="check"]').click();
    await flow.locator('[data-check-result="ok"]').waitFor();
    assert.match(await flow.locator("[data-check-result]").innerText(), /连接成功 · 4 个模型 · 能做：文字、看图、听写/);
    // Checking only ever asked for the model list.
    assert.deepEqual([...new Set(fake.requests.map((r) => `${r.method} ${r.route}`))], ["GET /models"]);

    await next.click();
    assert.equal(await flow.getAttribute("data-add-service"), "3");
    // Every model was guessed from the list; the text model by a name Gloss knows.
    assert.equal(await flow.locator('[data-slot="chat"]').inputValue(), "deepseek-chat");
    assert.equal(await flow.locator('[data-slot="vision"]').inputValue(), "qwen-vl-max");
    assert.equal(await flow.locator('[data-slot="stt"]').inputValue(), "FunAudioLLM/SenseVoiceSmall");
    const save = flow.locator('[data-action="save-service"]');
    await flow.locator('[data-slot="chat"]').fill("");
    assert.ok(await save.isDisabled(), "a text model is required");
    await flow.locator('[data-slot="chat"]').fill("deepseek-chat");
    await save.click();

    const row = dialog.locator('[data-service="my-relay"]');
    await row.waitFor();
    assert.deepEqual(await row.locator("[data-cap]").allInnerTexts(), ["文字", "看图", "听写"]);
    for (const job of ["stt", "translate", "answer", "screen"]) await dialog.locator(`[data-job="${job}"][data-ready="true"]`).waitFor();
    assert.match(await dialog.locator('[data-job="answer"] [data-job-model]').innerText(), /^My Relay · deepseek-chat/);
    const config = await gloss.api("/api/config");
    assert.deepEqual(config.providers.map((p) => [p.id, p.kind, p.baseUrl, p.usable]), [["my-relay", "openai", fake.url, true]]);
    assert.equal(config.resolved.stt.ref, "my-relay::FunAudioLLM/SenseVoiceSmall");
    assert.equal(JSON.stringify(config).includes(fake.key), false, "the key never comes back to the page");
    assert.equal(await page.locator('[data-action="add-first-service"]').count(), 0, "the banner is gone");
  });
});

test("Model recommendations are first, match the job, and identify the connected service", { skip, timeout: 60_000 }, async () => {
  const fake = await fakeOpenAI({ models: ["aaa-chat", "gpt-5.4-mini", "gpt-transcribe", "text-embedding-3-small"] });
  const provider = compat("openai", "OpenAI", fake, { chat: "aaa-chat", vision: "gpt-5.4-mini", stt: "gpt-transcribe" });
  await withApp({ providers: [provider], roles: {} }, { key: false, keys: { openai: fake.key } }, async ({ gloss, page, dialog }) => {
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    await dialog.locator("aside").getByRole("button", { name: "AI 服务" }).click();
    await dialog.getByText("正在加载模型列表…", { exact: true }).waitFor({ state: "hidden" });
    const answers = dialog.locator('[data-job="answer"]');
    await answers.getByRole("button", { name: "更改回答用的模型" }).click();
    const entries = answers.getByRole("listbox").getByRole("option");
    assert.deepEqual(await entries.evaluateAll(options => options.map(option => option.dataset.modelId)),
      ["auto", "openai::gpt-5.4-mini", "openai::aaa-chat"]);
    assert.match(await entries.nth(1).innerText(), /OpenAI.*推荐/s);
    await entries.nth(1).click();
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    assert.equal((await gloss.api("/api/config")).resolved.answer.ref, "openai::gpt-5.4-mini");
  });
});

test("A service without a model list can still be added, with model IDs typed in", { skip, timeout: 60_000 }, async () => {
  const fake = await fakeOpenAI({ models: null });
  await withApp({ providers: [] }, { key: false }, async ({ gloss, page, dialog }) => {
    await page.locator('[data-action="add-first-service"]').click();
    const flow = dialog.locator("[data-add-service]");
    await flow.locator('[data-preset="other"]').click();
    await flow.locator('[data-field="name"]').fill("Ark");
    await flow.locator('[data-field="baseUrl"]').fill(fake.url);
    await flow.locator('[data-field="key"]').fill(fake.key);
    await flow.locator('[data-action="check"]').click();
    await flow.locator('[data-check-result="nolist"]').waitFor();
    assert.equal(await flow.locator("[data-check-result]").innerText(), "这个服务不提供模型列表，请手动填写模型 ID");
    await flow.locator('[data-action="next"]').click();
    await flow.locator('[data-slot="chat"]').fill("doubao-seed-1-6");
    await flow.locator('[data-cap-toggle="embed"]').check();
    await flow.locator('[data-slot="embed"]').fill("doubao-embedding");
    await flow.locator('[data-action="save-service"]').click();
    await dialog.locator('[data-service="ark"]').waitFor();
    const config = await gloss.api("/api/config");
    assert.deepEqual(config.providers[0].defaults, { chat: "doubao-seed-1-6", embed: "doubao-embedding" });
    assert.equal(config.resolved.embed.ref, "ark::doubao-embedding");
  });
});

test("Only a service that cannot transcribe: Listening is not ready and says the way out", { skip, timeout: 60_000 }, async () => {
  const fake = await fakeOpenAI();
  await withApp({ providers: [compat("deepseek", "DeepSeek", fake, { chat: "deepseek-chat" })], roles: {} }, { key: false, keys: { deepseek: fake.key } }, async ({ page, dialog }) => {
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    await dialog.locator("aside").getByRole("button", { name: "AI 服务" }).click();
    const listening = dialog.locator('[data-job="stt"]');
    await listening.waitFor();
    assert.equal(await listening.getAttribute("data-ready"), "false");
    const text = await listening.innerText();
    assert.match(text, /未就绪/);
    assert.match(text, /已连接的服务都不能听写，现在用(浏览器自带|本机 Whisper)/);
    assert.match(text, /添加一个能听写的服务，或在服务的「编辑」里填上听写模型/);
    // The other jobs it can do are ready; reading screens is not, and says so too.
    for (const job of ["translate", "answer"]) assert.equal(await dialog.locator(`[data-job="${job}"]`).getAttribute("data-ready"), "true");
    assert.match(await dialog.locator('[data-job="screen"]').innerText(), /未就绪.*都不能看图/s);
    assert.deepEqual(await dialog.locator('[data-service="deepseek"] [data-cap]').allInnerTexts(), ["文字"]);
  });
});

test("In English, a service added from the list keeps its English name", { skip, timeout: 60_000 }, async () => {
  const fake = await fakeOpenAI({ models: ["Qwen/Qwen3-32B"] });
  const gloss = await startGloss(await fakeProvider(), { providers: [], roles: {} }, { key: false });
  const app = await openApp(browser, gloss.url, { uiLang: "en" });
  const dialog = app.page.getByRole("dialog");
  try {
    await app.page.locator('[data-action="add-first-service"]').click();
    const flow = dialog.locator("[data-add-service]");
    await flow.locator('[data-preset="siliconflow"]').click();
    await flow.getByRole("button", { name: "Advanced" }).click();
    await flow.locator('[data-field="baseUrl"]').fill(fake.url);
    await flow.locator('[data-field="key"]').fill(fake.key);
    await flow.locator('[data-action="check"]').click();
    await flow.locator('[data-check-result="ok"]').waitFor();
    await flow.locator('[data-action="next"]').click();
    await flow.locator('[data-slot="chat"]').fill("Qwen/Qwen3-32B");
    await flow.locator('[data-action="save-service"]').click();
    await dialog.locator('[data-service="siliconflow"]').waitFor();
    assert.equal((await gloss.api("/api/config")).providers[0].name, "SiliconFlow");
  } finally {
    await app.close();
    await gloss.stop();
  }
});

test("Adding OpenRouter and then saving the settings keeps the deep model it set", { skip, timeout: 90_000 }, async () => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, { providers: [], roles: {} }, { key: false });
  const app = await openApp(browser, gloss.url);
  const { page } = app;
  const dialog = page.getByRole("dialog");
  try {
    await page.locator('[data-action="add-first-service"]').click();
    const flow = dialog.locator("[data-add-service]");
    await flow.locator('[data-preset="invite"]').click();
    assert.equal(await dialog.locator('a[href="https://meetgloss.com/#trial"]').isVisible(), true);
    await dialog.getByRole("button", { name: "返回", exact: true }).click();
    await flow.locator('[data-preset="openrouter"]').click();
    await flow.locator('[data-action="check"]').click();
    await flow.locator('[data-check-result="auth"]').waitFor();
    assert.ok(await flow.locator('[data-action="next"]').isDisabled(), "an empty OpenRouter key cannot continue");
    await flow.getByRole("button", { name: "高级" }).click();
    await flow.locator('[data-field="baseUrl"]').fill(provider.url);
    await flow.locator('[data-field="key"]').fill(`sk-or-v1-${"1".repeat(64)}`);
    await flow.locator('[data-action="check"]').click();
    await flow.locator('[data-check-result="ok"]').waitFor();
    await flow.locator('[data-action="next"]').click();
    await flow.locator('[data-action="save-service"]').click();
    await dialog.locator('[data-service="openrouter"]').waitFor();
    assert.equal((await gloss.api("/api/config")).roles.deep, "openrouter::anthropic/claude-sonnet-5.5", "set when the service was added");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal((await gloss.api("/api/config")).roles.deep, "openrouter::anthropic/claude-sonnet-5.5", "still there after Save");
  } finally {
    await app.close();
    await gloss.stop();
  }
});

test("Privacy mode with two local services: the one that has a model translates, and nothing says none is chosen", { skip, timeout: 60_000 }, async () => {
  const lmstudio = await fakeOpenAI({ key: "sk-local-lmstudio-000000", models: ["qwen3:8b"] });
  const at = Date.now() - 60_000;
  const session = { utterances: [{ id: "utt_priv_01", at, en: "Good morning.", status: "final", speaker: "them", lang: "en", tl: "zh" }], answers: [], screens: [], checkpoints: [], minutes: null, speakers: {}, meetingId: "mtg_two_locals1" };
  await withApp(
    {
      privacy: true,
      meetingLang: "en",
      checkpoints: false,
      providers: [
        // The first local service has no model chosen yet.
        { id: "ollama", name: "Ollama", kind: "local", baseUrl: "http://127.0.0.1:9/v1", defaults: {} },
        { id: "lmstudio", name: "LM Studio", kind: "local", baseUrl: lmstudio.url, defaults: { chat: "qwen3:8b" } },
      ],
      roles: {},
    },
    { key: false, keys: { lmstudio: lmstudio.key }, extraFiles: { "session.json": session } },
    async ({ gloss, page }) => {
      const config = await gloss.api("/api/config");
      assert.equal(config.resolved.translate.ref, "lmstudio::qwen3:8b");
      await page.locator("[data-utterance]").first().waitFor();
      assert.equal(await page.getByText(/还没有选本机模型/).count(), 0, "no banner saying no local model is chosen");
      const box = page.getByPlaceholder("补一句会上的原话…");
      await box.fill("We can start the pilot next week.");
      await page.keyboard.press("Enter");
      await page.locator("[data-utterance]").filter({ hasText: "我们可以下周开始试点" }).waitFor({ timeout: 20_000 });
      assert.ok(lmstudio.to("/chat/completions").length >= 1);
    },
  );
});

test("Privacy mode: a cloud service is never checked, and its Check button says why", { skip, timeout: 60_000 }, async () => {
  const fake = await fakeOpenAI();
  await withApp(
    { providers: [compat("deepseek", "DeepSeek", fake, { chat: "deepseek-chat" })], roles: {}, privacy: true },
    { key: false, keys: { deepseek: fake.key } },
    async ({ page, dialog }) => {
      await page.locator("header").getByRole("button", { name: "设置" }).click();
      await dialog.locator("aside").getByRole("button", { name: "AI 服务" }).click();
      const row = dialog.locator('[data-service="deepseek"]');
      await row.waitFor();
      const rowCheck = row.getByRole("button", { name: "检测 DeepSeek" });
      assert.ok(await rowCheck.isDisabled(), "the list's Check is off in privacy mode");
      assert.match(await row.innerText(), /隐私模式开启，不使用/);
      // Opening the form used to ask the service for its model list on its own.
      await row.getByRole("button", { name: "「DeepSeek」的更多操作" }).click();
      await page.getByRole("menuitem", { name: "编辑" }).click();
      const form = dialog.locator('[data-edit-service="deepseek"]');
      await form.waitFor();
      const formCheck = form.getByRole("button", { name: "检测", exact: true });
      assert.ok(await formCheck.isDisabled());
      await form.locator("[data-check-blocked]").waitFor();
      assert.match(await form.locator("[data-check-blocked]").innerText(), /隐私模式/);
      await page.waitForTimeout(800);
      assert.deepEqual(fake.requests, [], "nothing was sent to the cloud service");
    },
  );
});

test("A second service hears a Chinese meeting through multipart uploads", { skip, timeout: 90_000 }, async () => {
  const textOnly = await fakeOpenAI({ key: "sk-fake-deepseek-0000000000" });
  const speech = await fakeOpenAI({ key: "sk-fake-silicon-00000000000", models: ["Qwen/Qwen3-32B", "FunAudioLLM/SenseVoiceSmall"], text: "我们下周开始试点。" });
  const providers = [
    compat("deepseek", "DeepSeek", textOnly, { chat: "deepseek-chat" }),
    compat("siliconflow", "硅基流动", speech, { chat: "Qwen/Qwen3-32B", stt: "FunAudioLLM/SenseVoiceSmall" }),
  ];
  await withApp(
    { providers, roles: {}, meetingLang: "zh", targetLang: "zh", checkpoints: false },
    { key: false, keys: { deepseek: textOnly.key, siliconflow: speech.key } },
    async ({ page }) => {
      await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
      const lines = page.locator("[data-utterance]");
      await lines.first().waitFor({ timeout: 40_000 });
      assert.match(await lines.first().innerText(), /我们下周开始试点/);
      await page.locator("header").getByRole("button", { name: "暂停聆听" }).click();
      const heard = speech.to("/audio/transcriptions");
      assert.ok(heard.length >= 1);
      assert.match(heard[0].type, /^multipart\/form-data; boundary=/);
      assert.deepEqual([heard[0].model, heard[0].language, heard[0].hasFile], ["FunAudioLLM/SenseVoiceSmall", "zh", true]);
      assert.equal(heard[0].authorization, `Bearer ${speech.key}`);
      assert.equal(textOnly.to("/audio/transcriptions").length, 0, "the service that cannot transcribe was not asked");
    },
  );
});
