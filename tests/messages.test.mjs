// Server messages in English for the English interface; Chinese stays the default.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { englishBody, toEnglish } from "../server/messages.mjs";

const CJK = /[㐀-鿿]/;
const serverDir = path.join(import.meta.dirname, "..", "server");

// Labels kept in stored meeting text and default names chosen per language, not messages.
const NOT_MESSAGES = new Set(["history.mjs: 会议", "history.mjs: 我", "history.mjs: 对方", "app.mjs: 粘贴资料", "document-formats.mjs: （隐藏）"]);

/** Every fixed message the server can show: errors, warnings, notices, routing reasons. */
function fixedMessages() {
  const found = new Set();
  for (const file of readdirSync(serverDir).filter((f) => f.endsWith(".mjs") && f !== "messages.mjs")) {
    const source = readFileSync(path.join(serverDir, file), "utf8");
    const patterns = [
      /new Error\(\s*"([^"]+)"/g,
      /\b(?:fail|kindError)\(\s*"\w+",\s*"([^"]+)"/g,
      /_MESSAGE\s*=\s*"([^"]+)"/g,
      /\b(?:error|warning|notice|indexWarning|reason|model)\s*[:=]\s*"([^"]*[㐀-鿿][^"]*)"/g,
      /\|\|\s*"([^"]*[㐀-鿿][^"]*)"/g,
      /\?\?\s*"([^"]*[㐀-鿿][^"]*)"/g,
      /return\s+"([^"]*[㐀-鿿][^"]*)"/g,
      /\?\s*"([^"]*[㐀-鿿][^"]*)"\s*:/g,
    ];
    for (const pattern of patterns)
      for (const match of source.matchAll(pattern)) if (CJK.test(match[1])) found.add(`${file}: ${match[1]}`);
  }
  return [...found].filter((entry) => !NOT_MESSAGES.has(entry));
}

test("Every fixed server message has an English version", () => {
  const messages = fixedMessages();
  assert.ok(messages.length > 80, `found ${messages.length}`);
  const missing = messages.filter((entry) => {
    const message = entry.slice(entry.indexOf(": ") + 2);
    return CJK.test(toEnglish(message));
  });
  assert.deepEqual(missing, []);
});

test("Messages with variable parts are translated, inner messages too", () => {
  const cases = [
    ["DeepSeek 返回 400：max_tokens is too large", "DeepSeek returned 400: max_tokens is too large"],
    ["硅基流动 返回 400：请求参数不被支持", "硅基流动 returned 400: unsupported request parameters"],
    ["「DeepSeek」的密钥无效，请在设置 → AI 服务中更新。", "The key of “DeepSeek” is not valid. Update it in Settings → AI services."],
    ["「公司中转」还没有填密钥，请在设置 → AI 服务中填写。", "“公司中转” has no key yet. Add it in Settings → AI services."],
    ["「Anthropic」不提供语音识别。请在 设置 → AI 服务 里给「听写」换一个服务。", "“Anthropic” has no speech recognition. Choose another service for Listening in Settings → AI services."],
    ["听写用的是「硅基流动」，但它的密钥或地址还没填。", "Listening uses “硅基流动”, but its key or address is missing."],
    ["模型 deepseek-chat 所属的 AI 服务已经不在了，请在 设置 → AI 服务 里重新选择。", "The AI service of model deepseek-chat is gone. Choose again in Settings → AI services."],
    ["模型服务返回 429：请求失败", "The model service returned 429: Request failed"],
    ["Anthropic 返回 错误：overloaded", "Anthropic returned error: overloaded"],
    ["连不上本机模型服务（http://127.0.0.1:11434/v1）。请先启动 Ollama 或 LM Studio。", "Cannot reach the local model server (http://127.0.0.1:11434/v1). Start Ollama or LM Studio first."],
    ["术语表里已经有「Kubernetes」。", "The glossary already has “Kubernetes”."],
    ["联网查询没成功（连不上联网查询服务（Gloss 试用）。），这次只按会议内容和资料回答。", "Web search did not work (Cannot reach the web search service (Gloss trial).); this answer uses only the meeting and the documents."],
    ["术语表最多 500 条，请先删除一些。", "The glossary holds at most 500 terms. Delete some first."],
    ["文档超过 400,000 字，请拆成多个文件。", "The document is over 400,000 characters. Split it into several files."],
    ["Hugging Face 镜像地址格式不正确，请以 http:// 或 https:// 开头。", "The Hugging Face mirror address must start with http:// or https://."],
    ["settings.json 无法读取：Unexpected token", "settings.json could not be read: Unexpected token"],
    ["本机文字识别已退出（1）：Access denied", "On-device text recognition stopped (1): Access denied"],
    ["本机文字识别已退出（null）", "On-device text recognition stopped (null)."],
    [
      "这是扫描版 PDF，本机文字识别也没有读出文字（本机文字识别超时。）。请粘贴文字。",
      "This is a scanned PDF, and on-device text recognition found no text in it (On-device text recognition timed out.). Paste the text instead.",
    ],
    ["这是扫描版 PDF，本机文字识别也没有读出文字。请粘贴文字。", "This is a scanned PDF, and on-device text recognition found no text in it. Paste the text instead."],
    ["文字识别失败：Windows.Media.Ocr not found", "Text recognition failed: Windows.Media.Ocr not found"],
  ];
  for (const [zh, en] of cases) assert.equal(toEnglish(zh), en);
});

test("English text, unknown messages and non-strings pass through", () => {
  assert.equal(toEnglish("Rate limit exceeded"), "Rate limit exceeded");
  assert.equal(toEnglish("一条还没有翻译的消息"), "一条还没有翻译的消息");
  assert.equal(toEnglish(undefined), undefined);
});

test("Only the message fields of a response are translated", () => {
  const body = {
    error: "请输入问题。",
    text: "模型回答的内容保持原样。",
    model: "本机文字识别",
    route: "local",
    reason: "设置为总是发截图",
    nested: { error: "请输入问题。" },
  };
  const en = englishBody(body);
  assert.equal(en.error, "Enter a question.");
  assert.equal(en.model, "On-device text recognition");
  assert.equal(en.reason, "set to always send screenshots");
  assert.equal(en.text, body.text, "model output is not touched");
  assert.equal(en.nested, body.nested);
  assert.equal(body.error, "请输入问题。", "the original is not changed");
  assert.equal(englishBody(null), null);
  const plain = { ok: true };
  assert.equal(englishBody(plain), plain);
});

test("The server answers in English when the English interface asks, in Chinese otherwise", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-messages-test-"));
  process.env.GLOSS_DATA_DIR = dir;
  process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
  const { createApp } = await import("../server/app.mjs");
  const server = await new Promise((resolve) => {
    const s = createApp().listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ask = (lang) =>
    fetch(`${base}/api/nowhere`, { headers: lang ? { "X-Gloss-Lang": lang } : {} }).then((r) => r.json());
  assert.equal((await ask()).error, "接口不存在。");
  assert.equal((await ask("zh")).error, "接口不存在。");
  assert.equal((await ask("en")).error, "No such endpoint.");

  // Errors inside a stream are translated too.
  const stream = await fetch(`${base}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en" },
    body: JSON.stringify({ question: "" }),
  }).then((r) => r.text());
  assert.match(stream, /"error":"Enter a question\."/);

  const meeting = await fetch(`${base}/api/meetings/0123456789abcdef`, { headers: { "X-Gloss-Lang": "en" } });
  const body = await meeting.json();
  assert.ok(!CJK.test(body.error ?? ""), body.error);
});
