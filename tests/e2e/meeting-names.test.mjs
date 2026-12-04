import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);
test("Existing names become removable tags; IME confirmation, paste and save preserve the name list", {
  skip: !browser && "no browser could be started", timeout: 60_000,
}, async t => {
  const provider = await fakeProvider();
  const app = await startGloss(provider, { myNames: ["Kevin"] });
  const { page, close } = await openApp(browser, app.url);
  t.after(async () => { await close(); await app.stop(); });
  const open = async () => {
    await page.locator("header").getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("dialog").locator("aside").getByRole("button", { name: "称呼与提醒" }).click();
  };
  await open();
  const input = page.getByRole("textbox", { name: "同事怎么称呼你" });
  await page.getByRole("button", { name: "移除称呼 Kevin" }).click();
  await input.fill("开元");
  await input.dispatchEvent("compositionstart");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(await page.getByRole("button", { name: "移除称呼 开元" }).count(), 0);
  await input.dispatchEvent("compositionend");
  await input.press("Enter");
  await page.getByRole("button", { name: "移除称呼 开元" }).waitFor();
  await input.evaluate(field => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text", "Kevin，KEVIN；Kaiyuan\n开元、Hélène");
    field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await input.fill("Alex");
  await page.getByRole("dialog").getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.deepEqual((await app.api("/api/config")).myNames, ["开元", "Kevin", "Kaiyuan", "Hélène", "Alex"]);
  await open();
  await page.getByRole("button", { name: "移除称呼 Hélène" }).waitFor();
});
