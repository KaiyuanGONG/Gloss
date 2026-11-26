// Sample screenshots and questions for `npm run bench:screen`: the demo deck
// rendered to PNG, with questions whose answers are on the slides. Writes to
// bench/ (kept out of git); an existing questions.json is left alone, so
// put your own meeting screenshots and questions there instead.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { root } from "../server/config.mjs";
import { DEMO_SLIDES } from "../src/lib/demo-slides.ts";

const dir = path.join(root, "bench");
const screens = path.join(dir, "screens");
mkdirSync(screens, { recursive: true });

const names = ["1-title", "2-table", "3-must-haves", "4-budget-chart", "5-security"];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
for (const [i, svg] of DEMO_SLIDES.entries()) {
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({ path: path.join(screens, `${names[i]}.png`) });
}
await browser.close();
console.log(`Wrote ${DEMO_SLIDES.length} slides to ${screens}`);

const questions = path.join(dir, "questions.json");
if (existsSync(questions)) {
  console.log(`Kept your existing ${questions}`);
} else {
  // `expect`: facts the answer must contain; an inner list gives alternatives.
  writeFileSync(
    questions,
    JSON.stringify(
      [
        { image: "2-table.png", question: "伦敦团队有多少坐席？每月多少工单？", mode: "explain", expect: ["42", ["18,400", "18400", "1.84"]] },
        { image: "2-table.png", question: "How many agents do they have in total?", mode: "reply", expect: ["138"] },
        { image: "3-must-haves.png", question: "他们要求的可用性是多少，什么时候必须上线？", mode: "explain", expect: ["99.9", ["31 March 2027", "2027年3月31日", "3月31日", "March 31"]] },
        { image: "4-budget-chart.png", question: "第一年的预算上限是多少？现在一年花多少？", mode: "explain", expect: [["190"], ["142"]] },
        { image: "4-budget-chart.png", question: "When do they want to go live?", mode: "reply", expect: [["Mar 2027", "March 2027", "2027年3月", "三月"]] },
        { image: "5-security.png", question: "采购批准试点之前，他们需要我们提供哪些材料？", mode: "explain", expect: [["SOC 2", "SOC2"], ["penetration", "渗透"], ["GDPR", "DPA", "数据处理"]] },
      ],
      null,
      2,
    ),
  );
  console.log(`Wrote sample questions to ${questions}`);
}
