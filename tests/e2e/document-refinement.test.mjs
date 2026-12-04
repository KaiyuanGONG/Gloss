import assert from "node:assert/strict";
import test from "node:test";
import { makePdf } from "../fixtures/pdf.mjs";
import { cleanup, fakeProvider, launchBrowser, openApp, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const skip = !browser && "no Chrome, Edge or Playwright Chromium";
test.after(cleanup);

test("document row discloses the invite recipient and per-page charge; explicit reading and local rollback", { skip, timeout: 100_000 }, async () => {
  const provider = await fakeProvider();
  const invite = {
    id: "gloss-invite", name: "Gloss Invite", kind: "openrouter", baseUrl: provider.url,
    defaults: { chat: "fixture-chat", vision: "fixture-vision" },
    inviteExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
    caps: { text: true, vision: true }, invite: { profile: "direct", sources: { vision: "gemini" } },
  };
  const gloss = await startGloss(provider, { providers: [invite], inviteService: invite.id, autoGlossary: false },
    { key: false, keys: { [invite.id]: "gls_" + "0".repeat(64) }, env: { GLOSS_DOC_OCR: "system" } });
  const { page, close } = await openApp(browser, gloss.url);
  try {
    const docs = async () => {
      await page.locator("header").getByRole("button", { name: "更多" }).click();
      await page.getByRole("menuitem", { name: /资料库/ }).click();
    };
    await docs();
    await page.getByLabel("上传资料").setInputFiles({
      name: "table.pdf", mimeType: "application/pdf",
      buffer: makePdf([{ text: "Cover sheet with an intact text layer." }, { image: "HELLO WORLD" }]),
    });
    const row = page.locator("[data-document-scan]");
    await row.getByText(/1 页扫描件/).waitFor();
    await row.getByText(/将发 1 张页图给 Gloss Invite.*gemini.*fixture-vision.*试用额度约 1 次/).waitFor();
    const [before] = await gloss.api("/api/documents");
    const sent = () => provider.requests.filter(r => r.route === "/chat/completions" && r.body.gloss_purpose === "screen");
    assert.equal(sent().length, 0);
    await row.getByRole("button", { name: "AI 精读" }).click();
    await row.getByText(/1 页已经精读/).waitFor();
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].body.model, "fixture-vision");
    assert.equal((await gloss.api("/api/documents"))[0].text.includes("好的。"), true);
    await row.getByRole("button", { name: "退回本机结果" }).click();
    await row.getByText("已恢复本机识别文字。").waitFor();
    assert.equal((await gloss.api("/api/documents"))[0].text, before.text);
    const save = await page.request.put(gloss.url + "/api/config", { data: { privacy: true } });
    assert.equal(save.ok(), true);
    await page.reload();
    await docs();
    await row.getByText(/1 页扫描件/).waitFor();
    assert.equal(await row.getByRole("button", { name: "AI 精读" }).count(), 0);
    assert.equal(sent().length, 1);
  } finally { await close(); await gloss.stop(); }
});
