import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const sourceFiles = /\.(?:[cm]?js|jsx|tsx?)$/i;
const forbidden = /\b(?:stealth|invisible)\b|隐身|隐蔽|不会被发现|对他人隐形|对方(?:也)?看不见|首次打开起计|Windows\s+桌面加强版|Q3[–-]Q5/gi;

function filesIn(directory, extension) {
  return readdirSync(path.join(root, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && extension.test(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
}

function* codeCopy(source) {
  const nodes = [source];
  while (nodes.length) {
    const node = nodes.pop();
    ts.forEachChild(node, (child) => { nodes.push(child); });
    if (ts.isJsxText(node)) {
      yield { text: node.getFullText(source), offset: node.getFullStart() };
    } else if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      // Tailwind uses "invisible" as a utility. User-visible strings and ARIA labels still go through the scan.
      let context = node.parent;
      while (context && !ts.isJsxAttribute(context) && !ts.isJsxElement(context)) context = context.parent;
      if (node.text === "invisible" && context && ts.isJsxAttribute(context) && context.name.getText(source) === "className") continue;
      yield { text: node.text, offset: node.getStart(source) };
    }
  }
}

function blankMarkup(markup) {
  return markup.replace(/[^\r\n]/g, " ");
}

test("Public copy stays within the Gloss brand rules", () => {
  const files = [
    "README.md", "README.zh-CN.md", "docs/guide.md", "docs/guide.zh-CN.md", "index.html", "electron/main.mjs",
    "server/invite-web/page.mjs", "server/invite-web/app.mjs",
    ...filesIn("site", /\.(?:html|js)$/i),
    ...filesIn("src", sourceFiles),
  ];
  const violations = [];
  for (const file of files.sort()) {
    const original = readFileSync(path.join(root, file), "utf8");
    const copy = sourceFiles.test(file)
      ? codeCopy(ts.createSourceFile(file, original, ts.ScriptTarget.Latest, true))
      : [{ text: original.replace(/<!--[\s\S]*?-->|\sclass\s*=\s*(?:"[^"]*"|'[^']*')/gi, blankMarkup), offset: 0 }];
    for (const { text, offset } of copy) {
      for (const match of text.matchAll(forbidden)) {
        const line = original.slice(0, offset + match.index).split("\n").length;
        violations.push(`${file}:${line}: ${match[0]}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("Marketing pages keep styles and scripts compatible with the site CSP", () => {
  const headers = readFileSync(path.join(root, "site/_headers"), "utf8");
  const policy = headers.match(/^\s*Content-Security-Policy:\s*(.+)$/m)?.[1];
  assert.match(policy ?? "", /(?:^|;\s*)style-src 'self'(?:;|$)/);
  assert.match(policy ?? "", /(?:^|;\s*)script-src 'self'(?:;|$)/);
  for (const file of filesIn("site", /\.html$/i)) {
    const html = readFileSync(path.join(root, file), "utf8").replace(/<!--[\s\S]*?-->/g, blankMarkup);
    assert.doesNotMatch(html, /<[a-z][\w:-]*(?:[^>"']|"[^"]*"|'[^']*')*\sstyle\s*=/i, file);
  }
});
