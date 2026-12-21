import assert from "node:assert/strict";
import test from "node:test";
import { createMainlandQuote, mainlandInviteModels } from "../server/invite-mainland.mjs";

const pricing = { prompt: 0.000001, completion: 0.000002, image: 0.001, request: 0.00001 };
const quote = createMainlandQuote({ baseUrl: "https://openrouter.ai/api/v1" }, async () =>
  Response.json({ data: { endpoints: [{ tag: "alibaba", pricing }] } }));
const image = url => ({ type: "image_url", image_url: { url, detail: "high" } });
const screenshot = kb => "data:image/jpeg;base64," + Buffer.alloc(kb * 1024, 97).toString("base64");
const request = messages => ({ model: mainlandInviteModels.vision, max_tokens: 32, messages });

function expected(messages, images) {
  const input = Buffer.byteLength(JSON.stringify(messages)) + 512 + images * 16_384;
  const cost = pricing.request + (pricing.prompt * input + pricing.completion * 32 + pricing.image * images);
  return Math.ceil(cost * 1_000_000 * 1.1);
}

for (const kb of [300, 600]) {
  test(`mainland quote charges vision once for a ${kb} KiB screenshot and preserves the upstream URL`, async () => {
    const messages = url => [
      { role: "system", content: "Read the slide." },
      { role: "user", content: [{ type: "text", text: "比较 < 与 <=。" }, image(url)] },
    ];
    const url = screenshot(kb);
    const payload = request(messages(url));
    assert.equal(await quote("chat/completions", payload), expected(messages(""), 1));
    assert.deepEqual(payload.messages, messages(url));
  });
}

test("mainland quotes keep ordinary data URL text and remote URLs, with one vision allowance per image", async () => {
  const text = screenshot(1);
  const remote = image("https://example.test/slide.jpg");
  const messages = (a, b) => [
    { role: "user", content: text },
    { role: "user", content: [image(a), { type: "text", text }, remote, image(b)] },
  ];
  const payload = request(messages(screenshot(300), screenshot(600)));
  assert.equal(await quote("chat/completions", payload), expected(messages("", ""), 3));
  const plain = [{ role: "user", content: text }];
  assert.equal(await quote("chat/completions", request(plain)), expected(plain, 0));
});
