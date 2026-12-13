import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { adminFixture } from "./invite-admin-fixture.mjs";
import { cleanup, launchBrowser } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);
const options = { skip: !browser && "no browser could be started", timeout: 60_000 };
const subject = "Gloss v1.2 更新与 20 天体验延期说明";
const message = [
  "各位用户大家好，Gloss 现已升级至 v1.2 版本！",
  "本次更新修复了 v1.1 中的 Bug。很抱歉给大家带来不便，感谢大家的包容、理解与反馈。",
  "我们已为早期用户统一延长 20 天使用时间。",
  "欢迎大家更新体验，有任何问题请随时反馈。\nEnjoy!",
].join("\n\n");

async function setup(t, mobile = false) {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  const context = await browser.newContext({
    locale: "zh-CN", viewport: mobile ? { width: 360, height: 800 } : { width: 1380, height: 980 },
    isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
  });
  t.after(() => context.close());
  const errors = [];
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === fixture.origin) return route.continue();
    errors.push("Unexpected external request");
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.goto(fixture.launcherUrl());
  await page.locator("#dashboard").waitFor();
  await page.locator("#tab-mail").click();
  await page.locator("#template-workspace").waitFor();
  return { fixture, page, errors, body: page.locator("#template-editor [name=body]") };
}

async function approve(page, fixture, email) {
  const id = fixture.store.applyForTrial(email, "other", { language: "zh", note: "internal-note" });
  const response = await page.request.post(fixture.origin + "/v1/admin/api/applications/" + id + "/approve", {
    headers: { Origin: fixture.origin }, data: { profile: "direct" },
  });
  assert.equal(response.status(), 200);
}

async function checkWidth(page) {
  const overflow = await page.evaluate(() => {
    const area = document.querySelector("dialog[open]") || document.scrollingElement;
    return area.scrollWidth - area.clientWidth;
  });
  assert.ok(overflow <= 1, "Horizontal overflow at 360px: " + overflow);
}

test("A draft announcement goes only to the reviewed recipients, never changes access and has a delivery history", options, async t => {
  const { fixture, page, body, errors } = await setup(t);
  const recipients = ["one@early.example.test", "two@early.example.test"];
  for (const address of [...recipients, "other@later.example.test"]) await approve(page, fixture, address);
  const code = fixture.outbox[0].text.match(/#invite=(glinv_[a-f0-9]+)/)[1];
  await fixture.activate({ code });
  const grants = () => fixture.store.listInvites({ includeUsage: true }).items;
  const prior = grants(), before = fixture.outbox.length;
  await page.locator("#template-kind").selectOption("announcement");
  await page.locator("#template-editor [name=subject]").fill(subject);
  await body.fill(message);
  await page.locator("#template-preview", { hasText: "Enjoy!" }).waitFor();
  assert.match(await page.locator("#template-preview").textContent(), /v1\.2.*v1\.1.*Bug.*20 天/s);
  await page.locator("#draft-status", { hasText: "草稿已保存" }).waitFor();
  const item = fixture.store.mail.items().find(row => row.kind === "announcement" && row.language === "zh");
  assert.equal(item.version, 0);
  assert.equal(item.draft.body, message);

  await page.locator("#announcement-recipients").click();
  const dialog = page.locator("#announcement-dialog");
  const boxes = dialog.locator("#announcement-list input[type=checkbox]");
  await boxes.nth(2).waitFor();
  assert.equal(await boxes.count(), 3);
  assert.equal(await boxes.and(page.locator(":checked")).count(), 0);
  assert.ok(await dialog.locator("#announcement-review").isDisabled());
  await dialog.locator("#announcement-search").fill("early.example.test");
  await boxes.nth(2).waitFor({ state: "hidden" });
  await dialog.locator("#announcement-all").check();
  assert.equal(await boxes.and(page.locator(":checked")).count(), 2);
  await dialog.locator("#announcement-review").click();
  await dialog.locator("#announcement-send").waitFor();
  const review = await dialog.innerText();
  assert.ok(review.includes(subject) && review.includes("20 天") && review.includes("Enjoy!"));
  assert.equal(fixture.outbox.length, before);
  assert.deepEqual(grants(), prior);

  await dialog.locator("#announcement-send").click();
  await page.locator("#announcement-result", { hasText: /\S/ }).waitFor();
  const deadline = Date.now() + 10_000;
  while (fixture.outbox.length < before + 2 && Date.now() < deadline) await sleep(50);
  const sent = fixture.outbox.slice(before);
  assert.deepEqual(sent.map(mail => mail.to).sort(), recipients.map(email => [email]));
  for (const mail of sent) {
    assert.equal(mail.subject, subject);
    assert.ok(mail.text.includes(message));
    assert.doesNotMatch(mail.text + mail.html, /glinv_|internal-note|example\.test/);
  }
  assert.deepEqual(grants(), prior);
  if (await dialog.isVisible()) await page.keyboard.press("Escape");
  await page.locator("#show-deliveries").click();
  await page.locator("#delivery-filters select[name=kind]").selectOption("announcement");
  const rows = page.locator("#delivery-results .record", { hasText: "自由通知" });
  await rows.nth(1).waitFor();
  assert.equal(await rows.count(), 2);
  assert.deepEqual(errors, []);
});

test("Typing during a delayed language change keeps the newest text in its original draft", options, async t => {
  const { fixture, page, body, errors } = await setup(t);
  const lang = page.locator("#template-language");
  await page.locator("#template-kind").selectOption("announcement");
  await page.locator("#announcement-recipients").waitFor();
  const saving = Promise.withResolvers(), resume = Promise.withResolvers();
  await page.route("**/mail/templates/draft", async route => {
    saving.resolve();
    await resume.promise;
    await route.continue();
  }, { times: 1 });
  await body.fill("新版 v1.2.5");
  await lang.selectOption("en");
  await saving.promise;
  await body.fill(message);
  resume.resolve();
  await page.waitForFunction(() => document.querySelector("#template-language").value === "zh");
  await page.locator("#draft-status", { hasText: "草稿已保存" }).waitFor();
  assert.equal(await body.inputValue(), message);
  assert.equal(fixture.store.mail.announcement("zh").draft.body, message);
  assert.equal(fixture.store.mail.announcement("en").draft, null);
  assert.equal(fixture.outbox.length, 0);
  assert.deepEqual(errors, []);
});

test("A manual extension paragraph uses the entered days and never substitutes the template's sample", options, async t => {
  const { fixture, page, body, errors } = await setup(t, true);
  const picker = page.locator("#template-kind");
  await picker.selectOption("extend");
  await page.locator("#preview-mode").click();
  await page.locator("#sample-days").fill("17");
  await page.locator("#template-preview", { hasText: "17 天" }).waitFor();
  await page.locator("#edit-mode").click();
  await page.locator("#announcement-copy").click();
  await page.locator("#notice-days").waitFor();
  await page.locator("#template-preview-state", { hasText: "实际天数" }).waitFor({ state: "attached" });
  assert.ok(await page.locator("#announcement-recipients").isDisabled());
  await page.locator("#notice-days").fill("20");
  await page.locator("#notice-insert").click();
  await page.locator("#template-preview", { hasText: "20 天" }).waitFor({ state: "attached" });
  assert.doesNotMatch(await body.inputValue(), /17 天|【|{{/);
  await page.locator("#template-defaults").click();
  await page.locator("#notice-extension summary").click();
  await page.locator("#notice-days").fill("21");
  await page.locator("#notice-insert").click();
  await page.locator("#template-preview", { hasText: "21 天" }).waitFor({ state: "attached" });
  assert.match(await body.inputValue(), /v1\.2\.5.*21 天.*Enjoy!/s);
  await checkWidth(page);
  assert.equal(fixture.outbox.length, 0);
  assert.deepEqual(errors, []);
});

test("A 360px phone can move an unsaved extension message to a free announcement and cancel without sending", options, async t => {
  const { fixture, page, body, errors } = await setup(t, true);
  await approve(page, fixture, "long-address-for-wrapping@department.example-university.test");
  const before = fixture.outbox.length;
  const picker = page.locator("#template-kind");
  await picker.selectOption("extend");
  await body.fill(message); // Replaces the required automatic extension placeholder.
  await page.locator("#template-preview-state", { hasText: /变量/ }).waitFor({ state: "attached" });
  await page.locator("#announcement-copy").click();
  await page.waitForFunction(() => document.querySelector("#template-kind").value === "announcement");
  assert.equal(await body.inputValue(), message);
  await checkWidth(page);
  await page.locator("#preview-mode").click();
  await page.locator("#template-preview", { hasText: "Enjoy!" }).waitFor();
  await checkWidth(page);
  await page.locator("#announcement-recipients").click();
  await page.locator("#announcement-list input[type=checkbox]").check();
  await checkWidth(page);
  await page.locator("#announcement-review").click();
  await page.locator("#announcement-send").waitFor();
  await checkWidth(page);
  await page.keyboard.press("Escape");
  await page.locator("#announcement-dialog").waitFor({ state: "hidden" });
  assert.equal(fixture.outbox.length, before);
  assert.deepEqual(errors, []);
});
