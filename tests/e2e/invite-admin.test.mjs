import assert from "node:assert/strict";
import test from "node:test";
import { adminFixture, DAY } from "./invite-admin-fixture.mjs";
import { cleanup, launchBrowser } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);
const options = { skip: !browser && "no browser could be started", timeout: 90_000 };

/** The admin page signed in through the launcher's link; `prompts` collects any browser dialog (there should be none). */
async function admin(fixture, { width = 1280, height = 900, clipboard = true, init } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, locale: "zh-CN", timezoneId: "Europe/Paris",
    permissions: clipboard ? ["clipboard-read", "clipboard-write"] : [],
  });
  const page = await context.newPage();
  const prompts = [];
  page.on("dialog", (dialog) => { prompts.push(dialog.message()); void dialog.dismiss(); });
  if (init) await page.addInitScript(init);
  await page.goto(fixture.launcherUrl());
  await page.locator("#dashboard").waitFor();
  return { context, page, prompts };
}
const rowOf = (page, text) => page.locator("#history tr", { hasText: text });

test("The launcher's link signs in, and one invitation is issued through the dialog, copied before it closes", options, async () => {
  const fixture = await adminFixture();
  const { context, page, prompts } = await admin(fixture);
  try {
    assert.equal(await page.locator("#active-count").textContent(), "0");
    await page.getByRole("button", { name: "签发邀请" }).click();
    const dialog = page.locator("#issue-dialog");
    await dialog.getByLabel(/受邀者备注/).fill("周一试用 · 小陈");
    await dialog.getByRole("button", { name: "生成邀请" }).click();
    await dialog.locator("#issued").waitFor();
    const link = await page.locator("#invite-link").inputValue();
    assert.match(link, /\/v1#invite=glinv_[a-f0-9]{32}$/);
    assert.match(await page.locator("#invite-code").inputValue(), /^glinv_[a-f0-9]{32}$/);
    // The links show once: closing before copying asks first.
    await dialog.getByRole("button", { name: "完成" }).click();
    const ask = page.locator("#confirm-dialog");
    await ask.getByText("还没有复制邀请链接").waitFor();
    await ask.getByRole("button", { name: "返回复制" }).click();
    await dialog.getByRole("button", { name: "复制链接" }).click();
    await dialog.getByRole("button", { name: "已复制" }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link);
    await dialog.getByRole("button", { name: "完成" }).click();
    await dialog.waitFor({ state: "hidden" });
    await rowOf(page, "周一试用 · 小陈").getByText("未激活", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "open-issue", "focus goes back to the button that opened it");
    assert.deepEqual(prompts, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("A batch of twenty is listed once in the dialog and in the list", options, async () => {
  const fixture = await adminFixture();
  const { context, page } = await admin(fixture);
  try {
    await page.getByRole("button", { name: "签发邀请" }).click();
    const dialog = page.locator("#issue-dialog");
    await dialog.getByLabel("签发份数").fill("21");
    await dialog.getByRole("button", { name: "生成邀请" }).click();
    await dialog.getByText("签发份数填 1 到 20。").waitFor();
    await dialog.getByLabel("签发份数").fill("20");
    await dialog.getByLabel(/受邀者备注/).fill("周五工作坊");
    await dialog.getByRole("button", { name: "生成邀请" }).click();
    await dialog.getByRole("heading", { name: "已签发 20 份邀请" }).waitFor();
    const links = (await page.locator("#batch-links").inputValue()).split("\n");
    assert.equal(links.length, 20);
    assert.equal(new Set(links).size, 20);
    await dialog.getByRole("button", { name: "复制全部链接" }).click();
    await dialog.getByRole("button", { name: "完成" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.locator("#history tr").nth(19).waitFor();
    assert.equal(await page.locator("#history tr").count(), 20);
    assert.equal(fixture.store.listInvites({ limit: 100 }).items.length, 20);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("Revoking goes through the row's menu and the page's own question", options, async () => {
  const fixture = await adminFixture();
  await fixture.issue({ label: "要撤销的邀请" });
  const { context, page, prompts } = await admin(fixture);
  try {
    const more = rowOf(page, "要撤销的邀请").getByRole("button", { name: "要撤销的邀请 的更多操作" });
    // Escape closes the menu and gives the focus back.
    await more.click();
    await page.getByRole("menuitem", { name: "查看模型配置" }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#menu").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "要撤销的邀请 的更多操作");
    // Asked, and cancelled.
    await more.click();
    await page.getByRole("menuitem", { name: "撤销邀请…" }).click();
    const ask = page.locator("#confirm-dialog");
    await ask.getByRole("heading", { name: "撤销这份邀请？" }).waitFor();
    await ask.getByRole("button", { name: "取消" }).click();
    assert.equal(fixture.store.listInvites().items[0].status, "pending");
    // Asked, and done.
    await more.click();
    await page.getByRole("menuitem", { name: "撤销邀请…" }).click();
    await ask.getByRole("button", { name: "撤销邀请" }).click();
    await rowOf(page, "要撤销的邀请").getByText("已撤销", { exact: true }).waitFor();
    assert.equal(fixture.store.listInvites().items[0].status, "revoked");
    assert.equal(await rowOf(page, "要撤销的邀请").getByRole("button", { name: "调整" }).count(), 0);
    assert.deepEqual(prompts, [], "no browser dialog");
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("An invitation ending within a day is marked; adjusting checks its fields and extends it", options, async () => {
  const fixture = await adminFixture();
  const [invite] = await fixture.issue({ label: "需要延期" });
  await fixture.activate(invite, 6.5 * DAY);
  const { context, page } = await admin(fixture);
  try {
    const row = rowOf(page, "需要延期");
    assert.equal(await row.evaluate((tr) => tr.classList.contains("attention")), true);
    await row.getByText(/剩 \d+ 小时/).waitFor();
    await row.getByRole("button", { name: "调整" }).click();
    const dialog = page.locator("#adjust-dialog");
    await dialog.getByRole("button", { name: "保存调整" }).click();
    await dialog.getByText("至少填一项追加额度或延期天数。").waitFor();
    await dialog.getByLabel("延期（天）").fill("31");
    await dialog.getByRole("button", { name: "保存调整" }).click();
    await dialog.getByText(/要在 0 到 30 之间/).waitFor();
    await dialog.getByLabel("延期（天）").fill("2");
    await dialog.getByRole("button", { name: "保存调整" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("已保存调整，原邀请继续可用。").waitFor();
    const after = fixture.store.listInvites().items[0];
    assert.ok(Date.parse(after.expiresAt) - fixture.clock.now() > 2 * DAY);
    await page.waitForFunction(() => !document.querySelector("#history tr.attention"));
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("An expired session goes back to the login and says so", options, async () => {
  const fixture = await adminFixture();
  const { context, page } = await admin(fixture);
  try {
    const [session] = await context.cookies();
    fixture.auth.logout(session.value);
    await page.getByRole("button", { name: "刷新" }).click();
    await page.locator("#login").waitFor();
    await page.getByText("登录已过期，请重新登录。").waitFor();
    assert.equal(await page.locator("#dashboard").isHidden(), true);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("A refresh that cannot reach the gateway keeps the list and offers to try again", options, async () => {
  const fixture = await adminFixture();
  await fixture.issue({ label: "还在列表里" });
  const { context, page } = await admin(fixture);
  try {
    await page.route("**/v1/admin/api/invitations*", (route) => route.abort());
    await page.getByRole("button", { name: "刷新" }).click();
    const notice = page.locator(".toast", { hasText: "网络连接中断" });
    await notice.waitFor();
    await page.locator("#updated", { hasText: "刷新失败" }).waitFor();
    await rowOf(page, "还在列表里").waitFor();
    await page.unroute("**/v1/admin/api/invitations*");
    await notice.getByRole("button", { name: "重试" }).click();
    await page.waitForFunction(() => !document.getElementById("updated").textContent.includes("刷新失败"));
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("Empty lists and a filter with no match say what to do next", options, async () => {
  const fixture = await adminFixture();
  const { context, page } = await admin(fixture);
  try {
    await page.getByText("还没有邀请").waitFor();
    await page.getByRole("tab", { name: "试用申请" }).click();
    await page.getByText("还没有试用申请").waitFor();
    await page.getByRole("tab", { name: "邀请" }).click();
    await fixture.issue({ label: "可以搜到" });
    await page.getByRole("button", { name: "刷新" }).click();
    await rowOf(page, "可以搜到").waitFor();
    await page.getByRole("searchbox", { name: "搜索邀请" }).fill("搜不到的备注");
    await page.getByRole("button", { name: "筛选", exact: true }).click();
    await page.getByText("没有符合条件的邀请").waitFor();
    await page.getByRole("button", { name: "清除筛选" }).click();
    await rowOf(page, "可以搜到").waitFor();
    await page.getByRole("combobox", { name: "状态" }).selectOption("revoked");
    await page.getByText("没有符合条件的邀请").waitFor();
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("An application is approved and mailed; a mail that failed can be sent again", options, async () => {
  const fixture = await adminFixture({ failMail: 1 });
  assert.equal((await fixture.apply("sophie@example.fr", "other")).status, 202);
  const { context, page } = await admin(fixture);
  try {
    await page.locator("#applications-badge", { hasText: "1" }).waitFor();
    await page.locator("#applications-metric").click();
    const row = page.locator("#applications tr", { hasText: "sophie@example.fr" });
    assert.equal(await row.getByRole("combobox").inputValue(), "direct");
    await row.getByRole("button", { name: "通过并发送" }).click();
    await page.getByText("邮件没有发出去，邀请已保留，可以重试发送。").waitFor();
    await row.getByText("发送失败", { exact: false }).waitFor();
    await row.getByRole("button", { name: "重试发送" }).click();
    await page.getByText("已把试用邀请发到 sophie@example.fr。").waitFor();
    await row.getByText("已发送 · 直连优先").waitFor();
    assert.equal(fixture.outbox.filter((mail) => mail.to.includes("sophie@example.fr")).length, 2);
    await page.locator("#applications-badge").waitFor({ state: "hidden" });
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("A phone-sized window shows each invitation as a card, with nothing to scroll sideways", options, async () => {
  const fixture = await adminFixture({ router: { limit: 10, limit_remaining: 0.4 } });
  await fixture.populate();
  const { context, page } = await admin(fixture, { width: 390, height: 844 });
  try {
    await page.locator("#history tr").first().waitFor();
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth), 0);
    assert.equal(await page.locator("#invites-table thead").isHidden(), true);
    const chip = page.locator("#history tr .chip").first();
    assert.ok((await chip.boundingBox()).width < 120, "a status chip stays as wide as its words");
    await page.locator("#alert-banner", { hasText: "OpenRouter" }).waitFor();
    await page.locator("#router-metric.warn").waitFor();
    // A long note wraps inside its card.
    const long = rowOf(page, "市场部");
    assert.ok((await long.boundingBox()).width <= 390);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("Pages of fifty move forward and back", options, async () => {
  const fixture = await adminFixture();
  for (let i = 1; i <= 55; i++) fixture.store.issue("批量邀请 " + String(i).padStart(2, "0"));
  const { context, page } = await admin(fixture);
  try {
    assert.equal(await page.locator("#history tr").count(), 50);
    await page.getByRole("button", { name: "下一页" }).click();
    await page.locator("#page-number", { hasText: "第 2 页" }).waitFor();
    assert.equal(await page.locator("#history tr").count(), 5);
    await rowOf(page, "批量邀请 01").waitFor();
    await page.getByRole("button", { name: "上一页" }).click();
    await page.locator("#page-number", { hasText: "第 1 页" }).waitFor();
    assert.equal(await page.locator("#history tr").count(), 50);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("Without applications or the mainland route, neither is offered", options, async () => {
  const fixture = await adminFixture({ applications: false, mainland: false, router: null });
  const { context, page } = await admin(fixture);
  try {
    assert.equal(await page.getByRole("tablist").count(), 0);
    await page.getByRole("heading", { name: "邀请" }).waitFor();
    assert.equal(await page.locator("#applications-metric").count(), 0);
    await page.locator("#router-note", { hasText: "暂时读不到" }).waitFor();
    await page.getByRole("button", { name: "签发邀请" }).click();
    assert.deepEqual(await page.locator("#issue-profile option").allTextContents(), ["7 天试用 · 直连优先"]);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("When the browser refuses the clipboard, the link is selected to copy by hand", options, async () => {
  const fixture = await adminFixture();
  const { context, page } = await admin(fixture, {
    clipboard: false,
    init: () => { navigator.clipboard.writeText = () => Promise.reject(new DOMException("Denied", "NotAllowedError")); },
  });
  try {
    await page.getByRole("button", { name: "签发邀请" }).click();
    const dialog = page.locator("#issue-dialog");
    await dialog.getByRole("button", { name: "生成邀请" }).click();
    await dialog.getByRole("button", { name: "复制链接" }).click();
    await page.getByText(/已选中内容，请按 Ctrl\+C/).waitFor();
    const selection = await page.evaluate(() => {
      const field = document.getElementById("invite-link");
      return [document.activeElement === field, field.selectionStart, field.selectionEnd, field.value.length];
    });
    assert.deepEqual(selection.slice(0, 2), [true, 0]);
    assert.equal(selection[2], selection[3]);
    // Not known to be copied: closing still asks.
    await dialog.getByRole("button", { name: "完成" }).click();
    await page.locator("#confirm-dialog").getByText("还没有复制邀请链接").waitFor();
  } finally {
    await context.close();
    await fixture.close();
  }
});
