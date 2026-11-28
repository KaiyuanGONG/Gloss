import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Nothing in the interface is set smaller than 12px: a meeting assistant is
// read at a glance, from the side of the screen.
const src = path.join(import.meta.dirname, "..", "src");
const MIN = 12;
const BODY = 15;

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(file);
    return /\.(tsx?|mjs|css)$/.test(entry.name) ? [file] : [];
  });
}
const where = (file, source, index) => `${path.relative(src, file)}:${source.slice(0, index).split("\n").length}`;

/** Smallest caption scale the user can choose (src/lib/appearance.ts). */
function smallestCaptionScale() {
  const source = readFileSync(path.join(src, "lib", "appearance.ts"), "utf8");
  const list = /CAPTION_SCALES\s*=\s*\[([^\]]+)\]/.exec(source)[1];
  return Math.min(...list.split(",").map(Number));
}

/** Font sizes below the minimum in one file, as "file:line what". */
function tooSmall(file, source, scale) {
  const found = [];
  const px = (value, unit) => (unit === "px" ? Number(value) : Number(value) * (unit === "rem" ? 16 : BODY));
  if (file.endsWith(".css")) {
    for (const match of source.matchAll(/font-size:\s*([^;]+);/g)) {
      const value = match[1].trim();
      let size;
      let m;
      if ((m = /^([\d.]+)px$/.exec(value))) size = Number(m[1]);
      else if ((m = /^calc\(([\d.]+)px \* var\(--caption-scale\)\)$/.exec(value))) size = Number(m[1]) * scale;
      // max(12px, 0.66em): never below its first argument.
      else if ((m = /^max\(([\d.]+)px,\s*[\d.]+em\)$/.exec(value))) size = Number(m[1]);
      // Relative to text that is itself checked; smaller than it needs a floor.
      else if ((m = /^([\d.]+)em$/.exec(value))) size = Number(m[1]) >= 1 ? MIN : 0;
      else size = 0;
      if (size < MIN) found.push(`${where(file, source, match.index)} font-size: ${value}`);
    }
    return found;
  }
  // Tailwind classes: text-[11px], text-[0.7rem]; the named sizes start at 12px.
  for (const match of source.matchAll(/(?<![\w-])text-\[([\d.]+)(px|rem|em)\]/g))
    if (px(match[1], match[2]) < MIN) found.push(`${where(file, source, match.index)} ${match[0]}`);
  for (const match of source.matchAll(/fontSize:\s*["'`]?([\d.]+)(px|rem|em)?/g))
    if (px(match[1], match[2] ?? "px") < MIN) found.push(`${where(file, source, match.index)} ${match[0]}`);
  return found;
}

test("No font size in the interface is below 12px", () => {
  const scale = smallestCaptionScale();
  const found = files(src).flatMap((file) => tooSmall(file, readFileSync(file, "utf8"), scale));
  assert.deepEqual(found, []);
});

test("The check sees sizes that are too small", () => {
  assert.equal(tooSmall("x.tsx", '<p className="text-[11.5px] text-muted">', 0.85).length, 1);
  assert.equal(tooSmall("x.tsx", '<p className="text-[0.7rem]">', 0.85).length, 1);
  assert.equal(tooSmall("x.tsx", "style={{ fontSize: 10 }}", 0.85).length, 1);
  assert.equal(tooSmall("x.tsx", '<p className="text-[12px] text-[15px]">', 0.85).length, 0);
  assert.equal(tooSmall("x.css", ".a { font-size: 11px; }", 0.85).length, 1);
  assert.equal(tooSmall("x.css", ".a { font-size: 0.66em; }", 0.85).length, 1);
  assert.equal(tooSmall("x.css", ".a { font-size: calc(13px * var(--caption-scale)); }", 0.85).length, 1);
  assert.equal(tooSmall("x.css", ".a { font-size: max(12px, 0.66em); }\n.b { font-size: calc(15px * var(--caption-scale)); }", 0.85).length, 0);
});
