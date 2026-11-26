import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { normalizeMathMarkdown } from "../src/lib/math-markdown.mjs";
import { splitAnswer } from "../src/lib/answer-format.mjs";

const render = (text, pending = false) =>
  renderToStaticMarkup(
    createElement(Markdown, {
      remarkPlugins: [remarkMath],
      rehypePlugins: [[rehypeKatex, { strict: false, trust: false }]],
      children: normalizeMathMarkdown(text, pending),
    }),
  );

test("Existing Chinese and English answers render subscripts, sets and fractions as math", () => {
  const { chineseText, englishReply } =
    splitAnswer(String.raw`- 上下文 $\varphi \in \mathbb{R}^k$ [1]
---EN---
Use $\mathcal{Q}_{\text{probe}}$ and $\frac{1}{2}$.`);
  for (const text of [chineseText, englishReply]) {
    const html = render(text);
    assert.match(html, /class="katex"/);
    assert.match(html, /<math/);
    assert.doesNotMatch(html, /katex-error/);
  }
});

test("Multiline aligned formulas stay intact and render in display mode", () => {
  const raw = String.raw`- 计算如下：
\[
\begin{aligned}
H^2(P,Q)&=1-\sum_i\sqrt{p_iq_i}\\
d&=\frac{1}{n}\sum_{j=1}^{n}H(P_j,Q_j)
\end{aligned}
\]
- 用于比较两种行为。
---EN---
Compare the distributions.`;
  const html = render(splitAnswer(raw).chineseText);
  assert.match(html, /katex-display/);
  assert.doesNotMatch(html, /katex-error/);
  assert.equal((html.match(/class="katex"/g) || []).length, 1);
});

test("Streamed incomplete math is held until closed; currency and code remain literal", () => {
  assert.match(render(String.raw`结果为 \(\frac{1}{`, true), /公式生成中/);
  assert.doesNotMatch(render(String.raw`结果为 \(\frac{1}{`, true), /\\frac/);
  assert.match(
    render(String.raw`结果为 \(\frac{1}{2}\)`, true),
    /class="katex"/,
  );
  const html = render(
    "$79 per seat and $200 setup. Code: `\\(x\\)` and ` $x$ `.",
  );
  assert.doesNotMatch(html, /class="katex"/);
  assert.match(html, /\$79 per seat and \$200/);
});

test("Prices next to Chinese text stay prices; formulas starting with a digit stay math", () => {
  const prices = render("- 200 席位标价：$189,600/年（$15,800/月）\n- 折后 **$166,848/年**");
  assert.doesNotMatch(prices, /class="katex"/);
  assert.match(prices, /\$189,600\/年（\$15,800\/月）/);
  assert.match(render("容量为 $2^{10}$ 字节，$3\\times 4 = 12$"), /class="katex"/);
});
