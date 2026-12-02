import test from "node:test";
import assert from "node:assert/strict";
import {
  COLOR_H,
  COLOR_W,
  colorfulShare,
  localScreen,
  mergeOcr,
  ocrPrompt,
  ocrRows,
  ocrText,
  screenRoute,
} from "../src/lib/ocr-text.mjs";
import { latinScreenLine, mergeEnglishScreenLines, pickOcrLanguage } from "../server/ocr.mjs";
import { parseScreen } from "../src/lib/screen-format.mjs";

const line = (t, x, y, w = 200, h = 20) => ({ t, x, y, w, h });

test("CJK screens use English OCR only for Latin-heavy cells with a matching reading", () => {
  const native = [
    line("试 点 会 议", 10, 10), line("组", 10, 40, 35), line("42", 80, 40, 35),
    line("API 状 态", 10, 70), line("Owne 匚 AIex Chen", 10, 100),
    line("No match", 300, 100),
  ];
  assert.equal(native.slice(0, 4).some(latinScreenLine), false);
  assert.equal(native.some(latinScreenLine), true);
  const result = mergeEnglishScreenLines(native, [
    line("nonsense", 10, 10), line("Owner: Alex Chen", 12, 100, 195),
  ]);
  assert.deepEqual(result.map((l) => l.t), [
    "试 点 会 议", "组", "42", "API 状 态", "Owner: Alex Chen", "No match",
  ]);
});
// The table slide from bench/screens, as Windows OCR reads it.
const table = [
  line("Where we are today", 72, 83, 500, 46),
  line("Region", 90, 209, 80),
  line("Agents", 346, 210, 70),
  line("Tickets / month", 536, 209, 160),
  line("London", 90, 270, 80),
  line("42", 346, 271, 30),
  line("18,400", 538, 271, 70),
  line("Zendesk + Google Sheets", 776, 270, 260),
];

test("OCR lines become rows; a table row reads across", () => {
  const rows = ocrRows(table);
  assert.equal(rows.length, 3);
  assert.equal(
    ocrText(rows),
    "Where we are today\nRegion | Agents | Tickets / month\nLondon | 42 | 18,400 | Zendesk + Google Sheets",
  );
  assert.match(ocrPrompt(rows, 720), /^\[y12% h6\.4\] Where we are today$/m);
});

test("Chinese lines from the Chinese engine replace what the English engine misread", () => {
  const english = [line("Q3 Revenue", 50, 50), line("äfi: 31 Salesforce", 50, 120)];
  const chinese = [
    line("Q 3 Reve nue", 50, 50),
    line("目 标 ： 在 3 月 31 日 前 上 线 Salesforce 双 向 同 步", 52, 121),
    line("· 预 算 上 限 ： 每 年 1 9 万 美 元 （ 约 200 个 席 位 ）", 52, 170),
  ];
  assert.deepEqual(mergeOcr(english, chinese).map((l) => l.t), [
    "Q3 Revenue",
    "目标：在3月31日前上线 Salesforce 双向同步",
    "· 预算上限：每年19万美元（约200个席位）",
  ]);
  assert.equal(pickOcrLanguage(["zh"], ["en-US", "zh-Hans-CN"]), "zh-Hans-CN");
  assert.equal(pickOcrLanguage(["fr", "en"], ["en-US", "zh-Hans-CN"]), "en-US");
  assert.equal(pickOcrLanguage(["fr"], ["ja"]), "ja");
});

test("a primary CJK engine produces readable screen text, summaries and table cells", () => {
  const rows = ocrRows([
    line("试 点 会 议", 30, 10, 240, 40),
    line("预 算 ： ５ ０ ％", 30, 100),
    line("API Tools 12 34", 320, 100),
    line("本 周 使 用 ＡＰＩ Ｔｏｏｌｓ", 30, 170),
    line("テ ス ト 会 議", 30, 240),
    line("이번 회의 일정", 30, 310),
  ]);
  const text = ocrText(rows);
  assert.equal(text, "试点会议\n预算：50% | API Tools 12 34\n本周使用 API Tools\nテスト会議\n이번 회의 일정");
  assert.match(ocrPrompt(rows, 720), /预算：50% \| API Tools 12 34/);
  const parsed = parseScreen(localScreen(rows, 720));
  assert.equal(parsed.title, "试点会议");
  assert.equal(parsed.points[0], "预算：50% | API Tools 12 34");
});

const grid = (paint) => {
  const g = new Uint8Array(COLOR_W * COLOR_H);
  for (let y = 0; y < COLOR_H; y++)
    for (let x = 0; x < COLOR_W; x++) g[y * COLOR_W + x] = paint(x, y) ? 200 : 5;
  return g;
};

test("charts and photos send the screenshot; text slides send only text", () => {
  const words = Array.from({ length: 6 }, (_, i) =>
    line(`Point number ${i + 1} about the plan`, 100, 150 + i * 60, 600, 24),
  );
  const plain = grid(() => false);
  assert.equal(screenRoute({ lines: words, width: 1280, height: 720, colors: plain, mode: "smart" }).route, "text");
  // Colored bars on the right half.
  const bars = grid((x, y) => x > 40 && y > 10 && y < 30 && x % 6 < 3);
  assert.equal(screenRoute({ lines: words, width: 1280, height: 720, colors: bars, mode: "smart" }).route, "image");
  // A colored title band across the whole width is not a chart.
  const band = grid((_, y) => y < 4);
  assert.equal(colorfulShare(band, words, 1280, 720), 0);
  // Nor is a colored background (one hue over most of the screen)...
  const cells = COLOR_W * COLOR_H;
  const backdrop = new Uint8Array(cells * 2);
  backdrop.fill(150, 0, cells);
  backdrop.fill(22, cells);
  for (let i = 0; i < cells; i += 7) backdrop[i] = 0;
  assert.equal(colorfulShare(backdrop, words, 1280, 720), 0);
  // ...but bars of another hue on it are.
  for (let y = 12; y < 30; y++) for (let x = 44; x < 60; x++) backdrop[cells + y * COLOR_W + x] = 4;
  assert.ok(colorfulShare(backdrop, words, 1280, 720) > 0.05);
  // A gray chart: a heading, then axis labels standing alone in their rows.
  const heading = [line("Annual budget by quarter, in thousands of dollars", 80, 60, 700, 30)];
  const axis = ["200", "150", "100", "50", "0"].map((t, i) => line(t, 40, 160 + i * 100, 30));
  assert.equal(
    screenRoute({ lines: [...heading, ...axis], width: 1280, height: 720, colors: plain, mode: "smart" }).route,
    "image",
  );
  assert.equal(screenRoute({ lines: [line("Hi", 0, 0)], width: 1280, height: 720, colors: plain, mode: "smart" }).route, "image");
  assert.equal(screenRoute({ lines: words, width: 1280, height: 720, colors: bars, mode: "local" }).route, "local");
});

test("without a model, the biggest line near the top becomes the title", () => {
  const raw = localScreen(ocrRows(table), 720);
  const card = parseScreen(raw);
  assert.equal(card.title, "Where we are today");
  assert.deepEqual(card.points, [
    "Region | Agents | Tickets / month",
    "London | 42 | 18,400 | Zendesk + Google Sheets",
  ]);
  assert.equal(localScreen([], 720), "SKIP");
});
