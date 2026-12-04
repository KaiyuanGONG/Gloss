// On-device OCR with PaddleOCR: the model's character list, reading order,
// the checked download, and (when the models are on this computer) real reads.
// The real-engine tests run when GLOSS_OCR_MODEL_DIR points at det.onnx,
// rec.onnx and rec.yml; without them they are skipped.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseCharacterDict, readingOrder } from "../server/ocr-local-text.mjs";
import { letterImage, makePdf } from "./fixtures/pdf.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-ocr-local-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
// Exercise PaddleOCR even on hosts where the default scan reader is Windows OCR.
process.env.GLOSS_DOC_OCR = "local";
const { LOCAL_OCR_MB, LOCAL_OCR_MODEL, ensureLocalOcrModel, localOcrDownloaded, modelUrl, readImageLocally, readPdfPagesLocally, stopLocalOcr } =
  await import("../server/ocr-local.mjs");
const { extractDocument, scannedPageReader, systemCovers } = await import("../server/document-text.mjs");

test.after(() => {
  stopLocalOcr();
  rmSync(dir, { recursive: true, force: true });
});

test("The recognizer's character list is read from the model's YAML, quotes and all", () => {
  const yml = [
    "Global:",
    "  model_name: PP-OCRv6_small_rec",
    "PostProcess:",
    "  name: CTCLabelDecode",
    "  character_dict:",
    "  - '!'",
    "  - ''''",
    "  - $",
    "  - '0'",
    '  - "\\""',
    "  - 会",
    "  - 'é'",
    "Other: x",
  ].join("\n");
  assert.deepEqual(parseCharacterDict(yml), ["!", "'", "$", "0", '"', "会", "é"]);
  assert.throws(() => parseCharacterDict("PostProcess:\n  name: CTCLabelDecode\n"), /识别模型缺少字表/);
});

const box = (text, x, y, width = 120, height = 30) => ({ text, box: { x, y, width, height } });

test("Boxes side by side make one line, even on a skewed page; lines run top to bottom", () => {
  // A table row whose cells climb to the right, as on a scan turned by a degree.
  const lines = readingOrder([
    box("预算", 600, 92),
    box("项目", 40, 100),
    box("负责人", 240, 97),
    box("48,000", 600, 142),
    box("客服门户", 40, 150),
    box("陈思雨", 240, 147),
    box("项目进度与预算表", 40, 40, 400, 34),
    box("", 900, 10),
  ]);
  assert.deepEqual(lines, ["项目进度与预算表", "项目 负责人 预算", "客服门户 陈思雨 48,000"]);
  // Lines of a paragraph, one box each, keep their order.
  assert.deepEqual(readingOrder([box("second line", 40, 80, 600), box("first line", 40, 40, 600)]), ["first line", "second line"]);
});

test("The models are pinned, and come from Hugging Face or the mirror in Settings", () => {
  assert.equal(LOCAL_OCR_MB, 31);
  for (const file of LOCAL_OCR_MODEL.files) {
    assert.match(file.revision, /^[0-9a-f]{40}$/);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
  const det = LOCAL_OCR_MODEL.files[0];
  assert.equal(modelUrl(det), `https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/${det.revision}/inference.onnx`);
  assert.equal(modelUrl(det, "https://hf-mirror.com/"), `https://hf-mirror.com/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/${det.revision}/inference.onnx`);
});

test("Windows' OCR reads a scan only when it has its language, Chinese and Japanese included", () => {
  assert.equal(systemCovers(["en-US"], ["en"]), true);
  assert.equal(systemCovers(["en-US", "fr-FR"], ["fr", "en"]), true);
  // Without a Chinese language Windows would read Chinese as Latin letters.
  assert.equal(systemCovers(["en-US"], ["en", "zh", "en"]), false);
  assert.equal(systemCovers(["en-US", "zh-Hans-CN"], ["en", "zh"]), true);
  assert.equal(systemCovers([], ["en"]), false);
});

test("Pages Windows read stay; the rest go to PaddleOCR; with nothing read the reason is kept", async () => {
  const asked = [];
  const pages = (numbers, text) => numbers.map((page) => ({ page, text: text(page) }));
  const reader = (over) =>
    scannedPageReader({
      canReadSystem: async () => true,
      readSystem: async (_buffer, { pages: wanted }) => ({ pageCount: 5, pages: pages(wanted, (n) => (n === 3 ? "" : `system ${n}`)), failed: [3] }),
      readLocal: async (_buffer, { pages: wanted }) => {
        asked.push(wanted);
        return { pageCount: 5, pages: pages(wanted, (n) => `local ${n}`), failed: [] };
      },
      choice: () => "auto",
      ...over,
    });
  const both = await reader()(Buffer.from(""), { lang: ["en"], pages: [2, 3, 4], maxPages: 40 });
  assert.deepEqual(asked, [[3]], "only the page Windows could not read");
  assert.deepEqual(both.pages.map((p) => p.text).sort(), ["local 3", "system 2", "system 4"]);

  // Windows cannot read the language: every page goes to PaddleOCR.
  asked.length = 0;
  await reader({ canReadSystem: async () => false })(Buffer.from(""), { lang: ["zh"], pages: [1, 2], maxPages: 40 });
  assert.deepEqual(asked, [[1, 2]]);

  // PaddleOCR fails after Windows read some pages: those are kept.
  const kept = await reader({
    readLocal: async () => {
      throw new Error("下载本机文字识别模型失败：offline");
    },
  })(Buffer.from(""), { lang: ["en"], pages: [2, 3], maxPages: 40 });
  assert.deepEqual(kept.pages.filter((p) => p.text).map((p) => p.page), [2]);

  // Both fail: Windows' reason is the one given.
  await assert.rejects(
    reader({
      readSystem: async () => {
        throw new Error("本机文字识别超时。");
      },
      readLocal: async () => {
        throw new Error("下载本机文字识别模型失败：offline");
      },
    })(Buffer.from(""), { lang: ["en"], pages: [1], maxPages: 40 }),
    /本机文字识别超时/,
  );

  // GLOSS_DOC_OCR=system: no PaddleOCR at all.
  asked.length = 0;
  await reader({ choice: () => "system" })(Buffer.from(""), { lang: ["en"], pages: [3], maxPages: 40 });
  assert.deepEqual(asked, []);
});

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

test("A download is kept only when it matches its hash, and only once", async (t) => {
  const files = [{ name: "a.bin", repo: "Org/model", revision: "r1", path: "a.bin", size: 5, sha256: sha256("hello") }];
  const target = path.join(dir, "download-test");
  const asked = [];
  let body = "hello";
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(String(url));
    return body === null ? new Response("missing", { status: 404 }) : new Response(body);
  });

  body = "HELLO";
  await assert.rejects(ensureLocalOcrModel({ files, dir: target, mirror: "" }), /下载本机文字识别模型失败：文件校验不一致/);
  assert.deepEqual(readdirSync(target), [], "nothing is left behind, not even the partial file");

  body = null;
  await assert.rejects(ensureLocalOcrModel({ files, dir: target, mirror: "" }), /HTTP 404/);

  body = "hello";
  assert.equal(await ensureLocalOcrModel({ files, dir: target, mirror: "https://hf-mirror.com" }), true);
  assert.equal(readFileSync(path.join(target, "a.bin"), "utf8"), "hello");
  assert.equal(asked.at(-1), "https://hf-mirror.com/Org/model/resolve/r1/a.bin");
  assert.equal(await ensureLocalOcrModel({ files, dir: target, mirror: "" }), false, "already here");
  assert.equal(asked.length, 3);
  assert.equal(localOcrDownloaded(target, files), true);
});

const modelsHere = localOcrDownloaded();

test("Offline and without the models, a picture says the model could not be downloaded", { skip: modelsHere && "the models are here" }, async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("offline");
  });
  const png = await letterPng("HELLO");
  await assert.rejects(extractDocument("photo.png", png, { langs: { meetingLang: "en", targetLang: "zh" } }), /下载本机文字识别模型失败：offline/);
});

/** A PNG of blocky letters (the PDF fixture's letters), drawn with @napi-rs/canvas. */
async function letterPng(text) {
  const { createCanvas } = await import("@napi-rs/canvas");
  const img = letterImage(text);
  const gray = Buffer.from(img.hex, "hex");
  const canvas = createCanvas(img.width, img.height);
  const context = canvas.getContext("2d");
  const data = context.createImageData(img.width, img.height);
  for (let i = 0; i < gray.length; i++) data.data.set([gray[i], gray[i], gray[i], 255], i * 4);
  context.putImageData(data, 0, 0);
  return canvas.encode("png");
}

const real = { skip: !modelsHere && "PaddleOCR models not here (set GLOSS_OCR_MODEL_DIR)", timeout: 180_000 };

test("PaddleOCR reads a picture on this computer", real, async () => {
  assert.match(await readImageLocally(await letterPng("HELLO WORLD")), /HELLO\s*WORLD/i);
});

test("PaddleOCR reads the scanned pages of a PDF and they come back in place", real, async () => {
  const pdf = makePdf([{ text: "Quarterly revenue grew twelve percent across all regions." }, { image: "HELLO WORLD" }]);
  const pages = await readPdfPagesLocally(pdf, { pages: [2] });
  assert.equal(pages.pageCount, 2);
  // The fixture's blocky 5×7 "D" can pass for an "O" once drawn into the PDF.
  assert.match(pages.pages[0].text, /HELLO\s*WOR/i);
  const found = await extractDocument("report.pdf", pdf, { langs: { meetingLang: "en", targetLang: "zh" } });
  assert.deepEqual(found.ocrPages, [2]);
  assert.match(found.content, /\[第 2 页\]\nHELLO\s*WOR/i);
});

test("A picture with no text says so", real, async () => {
  const { createCanvas } = await import("@napi-rs/canvas");
  const blank = await createCanvas(400, 300).encode("png");
  await assert.rejects(extractDocument("blank.png", blank), /这张图片里没有读出文字/);
  assert.ok(!existsSync(path.join(dir, "models")), "the models were read from GLOSS_OCR_MODEL_DIR, not downloaded again");
});
