// Compares screen-recognition and question-answering models on your own
// screenshots: speed (first token, total), cost and how many expected facts
// each answer contains. Uses the same prompts as the app.
//
//   npm run bench:fixtures              sample slides + questions in bench/
//   npm run bench:screen                show the plan and the number of requests
//   npm run bench:screen -- --yes       run it (real API calls, real cost)
//
// Options (comma-separated lists):
//   --recognizers google/gemini-3.1-flash-lite,siliconflow::Qwen/Qwen3-VL-32B
//   --answerers google/gemini-3.5-flash-lite@none,anthropic/claude-sonnet-5.5@medium
//   --image both|on|off    send the screenshot to the answer model too
//   --rounds 1             repeat every request to smooth out latency
//   --dir bench            screens/*.png|jpg and questions.json
//
// A model is "<service id>::<model id>" (the services are the ones set up in
// the app). Without a service, an ID goes to OpenRouter, and an Anthropic
// API ID (claude-sonnet-5-5) to the Anthropic service.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { providerKey, root, settings } from "../server/config.mjs";
import { chat } from "../server/llm.mjs";
import { convertModelId } from "../server/migrate.mjs";
import { openrouterCatalog } from "../server/openrouter.mjs";
import { makeRef, parseRef } from "../src/lib/providers.mjs";
import { askParts, askSystem, screenSystem, screenUser } from "../server/prompts.mjs";
import { memoryChunks } from "../src/lib/memory.mjs";
import { parseScreen, screenMemoryText } from "../src/lib/screen-format.mjs";

const { values: opt } = parseArgs({
  options: {
    recognizers: { type: "string" },
    answerers: { type: "string" },
    image: { type: "string", default: "both" },
    rounds: { type: "string", default: "1" },
    dir: { type: "string", default: path.join(root, "bench") },
    yes: { type: "boolean", default: false },
  },
});
const config = settings();
const openrouter = config.providers.find((p) => p.kind === "openrouter");
const anthropic = config.providers.find((p) => p.kind === "anthropic");
/** A reference as it is, a bare ID to the service its shape belongs to. */
function toRef(id) {
  if (parseRef(id)) return id;
  const service = convertModelId(id)?.id === "anthropic" ? anthropic : openrouter;
  if (!service) {
    console.error(`No service for ${id}. Add one in Settings → AI services, or write it as <service id>::<model id>.`);
    process.exit(1);
  }
  return makeRef(service.id, id);
}
const list = (s, fallback) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : fallback.filter(Boolean));
const recognizers = list(opt.recognizers, [
  config.screenModel,
  ...(openrouter ? ["google/gemini-2.5-flash-lite", "google/gemini-2.5-flash", "anthropic/claude-haiku-5.5"] : []),
])
  .map(toRef)
  .filter((m, i, a) => a.indexOf(m) === i);
const answerers = list(opt.answerers, [
  config.qaModel && `${config.qaModel}@${config.qaEffort}`,
  ...(openrouter ? ["anthropic/claude-sonnet-5.5@low", "anthropic/claude-sonnet-5.5@medium"] : []),
]).map((spec) => {
  const at = spec.lastIndexOf("@");
  return at > 0 ? { model: toRef(spec.slice(0, at)), effort: spec.slice(at + 1) } : { model: toRef(spec), effort: "none" };
});
const imageModes = opt.image === "on" ? [true] : opt.image === "off" ? [false] : [false, true];
const rounds = Math.max(1, Number(opt.rounds) || 1);

const screensDir = path.join(opt.dir, "screens");
let questions;
try {
  questions = JSON.parse(readFileSync(path.join(opt.dir, "questions.json"), "utf8"));
} catch {
  console.error(`No ${path.join(opt.dir, "questions.json")}. Run npm run bench:fixtures first, or add your own.`);
  process.exit(1);
}
const images = [...new Set(questions.map((q) => q.image).filter(Boolean))];
const files = new Set(readdirSync(screensDir));
for (const image of images)
  if (!files.has(image)) {
    console.error(`Missing screenshot: ${path.join(screensDir, image)}`);
    process.exit(1);
  }

const recognitions = images.length * recognizers.length * rounds;
const answers = questions.length * recognizers.length * answerers.length * imageModes.length * rounds;
console.log(`Screens: ${images.length} · questions: ${questions.length}`);
console.log(`Recognizers: ${recognizers.join(", ")}`);
console.log(`Answerers: ${answerers.map((a) => `${a.model}@${a.effort}`).join(", ")}`);
console.log(`Screenshot sent to the answer model: ${imageModes.map((m) => (m ? "yes" : "no")).join(" / ")}`);
console.log(`Requests: ${recognitions} recognitions + ${answers} answers = ${recognitions + answers}`);
if (!opt.yes) {
  console.log("\nDry run. Add --yes to make the requests (they cost money).");
  process.exit(0);
}

if (openrouter)
  await openrouterCatalog({ ...openrouter, key: providerKey(openrouter.id) }).catch((e) => console.warn(`Model catalog unavailable: ${e.message}`));
const mime = (f) => (/\.png$/i.test(f) ? "image/png" : "image/jpeg");
const imageData = Object.fromEntries(
  images.map((f) => [f, readFileSync(path.join(screensDir, f)).toString("base64")]),
);
const normalize = (s) => s.toLowerCase().replace(/[\s,，]/g, "");
/** Share of expected facts present; an inner array lists accepted alternatives. */
function score(text, expect = []) {
  if (!expect.length) return null;
  const hay = normalize(text);
  const hits = expect.filter((fact) =>
    (Array.isArray(fact) ? fact : [fact]).some((alt) => hay.includes(normalize(String(alt)))),
  );
  return hits.length / expect.length;
}
async function timed(fn) {
  try {
    const r = await fn();
    return { ok: true, firstTokenMs: r.firstTokenMs, totalMs: r.totalMs, cost: r.usage?.cost, cached: r.usage?.cached, text: r.text, model: r.model };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

const rows = { recognition: [], answer: [] };
const descriptions = {}; // recognizer -> image -> text
for (const recognizer of recognizers) {
  descriptions[recognizer] = {};
  for (const image of images)
    for (let round = 1; round <= rounds; round++) {
      const r = await timed(() =>
        chat({
          model: recognizer,
          system: screenSystem(config.targetLang),
          parts: [
            { type: "image", mime: mime(image), data: imageData[image] },
            { type: "text", text: screenUser([]) },
          ],
          maxTokens: 700,
          timeoutMs: 60_000,
        }),
      );
      const facts = questions.filter((q) => q.image === image).flatMap((q) => q.expect ?? []);
      const parsed = r.ok ? parseScreen(r.text) : null;
      const row = { recognizer, image, round, ...r, coverage: r.ok ? score(r.text, facts) : null };
      rows.recognition.push(row);
      if (parsed && !descriptions[recognizer][image])
        descriptions[recognizer][image] = screenMemoryText(parsed);
      console.log(`recognize ${recognizer} ${image}: ${r.ok ? `${r.totalMs} ms` : r.error}`);
    }
}
for (const recognizer of recognizers)
  for (const answerer of answerers)
    for (const withImage of imageModes)
      for (const q of questions)
        for (let round = 1; round <= rounds; round++) {
          const description = q.image ? descriptions[recognizer][q.image] : "";
          const memory = memoryChunks(
            [
              ...(q.context ?? []).map((text, i) => ({ at: i, kind: "speech", who: "them", text })),
              ...(description ? [{ at: 1e3, kind: "screen", n: 1, text: description }] : []),
            ],
            48_000,
          );
          const r = await timed(() =>
            chat({
              model: answerer.model,
              effort: answerer.effort,
              system: askSystem({ mode: q.mode ?? "explain", userLang: config.targetLang, meetingLang: config.meetingLang }),
              parts: askParts({
                question: q.question,
                asker: "typed privately by the user",
                hits: q.reference ? [{ title: "Reference", excerpt: q.reference }] : [],
                retrievalMode: q.reference ? "full" : "empty",
                memory,
                screen: description ? { n: 1, text: description } : null,
                image: withImage && q.image ? imageData[q.image] : null,
              }),
              maxTokens: 1100,
            }),
          );
          rows.answer.push({ recognizer, ...answerer, withImage, question: q.question, round, ...r, score: r.ok ? score(r.text, q.expect) : null });
          console.log(`answer ${answerer.model}@${answerer.effort} ${withImage ? "+image" : ""} (${recognizer}): ${r.ok ? `${r.firstTokenMs}/${r.totalMs} ms` : r.error}`);
        }

const mean = (xs) => {
  const v = xs.filter((x) => typeof x === "number");
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null;
};
const ms = (x) => (x == null ? "–" : `${(x / 1000).toFixed(2)} s`);
const usd = (x) => (x == null ? "–" : `$${x.toFixed(5)}`);
const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);

const recognizerTable = recognizers.map((m) => {
  const r = rows.recognition.filter((x) => x.recognizer === m);
  const ok = r.filter((x) => x.ok);
  return { m, ok: `${ok.length}/${r.length}`, first: median(ok.map((x) => x.firstTokenMs)), total: median(ok.map((x) => x.totalMs)), cost: mean(ok.map((x) => x.cost)), coverage: mean(ok.map((x) => x.coverage)) };
});
const combos = [];
for (const recognizer of recognizers)
  for (const a of answerers)
    for (const withImage of imageModes) {
      const r = rows.answer.filter((x) => x.recognizer === recognizer && x.model === a.model && x.effort === a.effort && x.withImage === withImage);
      const ok = r.filter((x) => x.ok);
      const perScreen = recognizerTable.find((t) => t.m === recognizer)?.cost;
      combos.push({
        name: `${recognizer} → ${a.model}@${a.effort}${withImage ? " + 截图" : ""}`,
        ok: `${ok.length}/${r.length}`,
        first: median(ok.map((x) => x.firstTokenMs)),
        total: median(ok.map((x) => x.totalMs)),
        cost: mean(ok.map((x) => x.cost)),
        perScreen,
        score: mean(ok.map((x) => x.score)),
      });
    }

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const report = `# 屏幕识别与问答对比 · ${new Date().toLocaleString("zh-CN")}

${images.length} 张截图，${questions.length} 个问题，每项 ${rounds} 轮。延迟取中位数，费用取平均（OpenRouter 按实际计费，Anthropic 直连按标价估算）。答对率 = 回答里包含的预期事实占比。

## 识别画面

| 模型 | 成功 | 首字 | 完整 | 每张费用 | 事实覆盖 |
|---|---|---:|---:|---:|---:|
${recognizerTable.map((t) => `| ${t.m} | ${t.ok} | ${ms(t.first)} | ${ms(t.total)} | ${usd(t.cost)} | ${pct(t.coverage)} |`).join("\n")}

## 回答问题（画面摘要来自左侧的识别模型）

| 组合 | 成功 | 首字 | 完整 | 每次回答 | 答对率 |
|---|---|---:|---:|---:|---:|
${combos.map((c) => `| ${c.name} | ${c.ok} | ${ms(c.first)} | ${ms(c.total)} | ${usd(c.cost)} | ${pct(c.score)} |`).join("\n")}

完整输出见同名 JSON 文件。
`;
const out = path.join(root, "output", "screen-bench");
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, `report-${stamp}.md`), report);
writeFileSync(path.join(out, `report-${stamp}.json`), JSON.stringify({ recognizers, answerers, rows }, null, 2));
console.log(`\n${report}\nSaved to ${path.join(out, `report-${stamp}.md`)}`);
