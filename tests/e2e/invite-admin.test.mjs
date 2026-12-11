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
  const csp = await observeCsp(page);
  page.on("dialog", (dialog) => { prompts.push(dialog.message()); void dialog.dismiss(); });
  if (init) await page.addInitScript(init);
  await page.goto(fixture.launcherUrl());
  await page.locator("#dashboard").waitFor();
  return { context, page, prompts, csp };
}
const rowOf = (page, text) => page.locator("#history tr", { hasText: text });
const applicationOf = (page, email) => page.locator("#applications tr", { hasText: email });

async function observeCsp(page) {
  const violations = [];
  await page.exposeFunction("recordAdminCspViolation", (violation) => violations.push(violation));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", ({ effectiveDirective, blockedURI }) => {
      void window.recordAdminCspViolation({ effectiveDirective, blockedURI });
    });
  });
  return violations;
}

test("Both owl marks have a hollow orange frame, and the theme follows the system until a choice is saved", options, async () => {
  const fixture = await adminFixture();
  const context = await browser.newContext({ colorScheme: "dark", viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const csp = await observeCsp(page);
  try {
    await page.goto(fixture.origin + "/v1/admin");
    await page.locator("#login").waitFor();
    const rootColors = () => page.evaluate(() => {
      const { colorScheme, backgroundColor } = getComputedStyle(document.documentElement);
      return { colorScheme, backgroundColor, theme: document.documentElement.dataset.theme };
    });
    const systemDark = await rootColors();
    assert.equal(systemDark.colorScheme, "dark");
    assert.equal(systemDark.theme, undefined);
    assert.equal(await page.evaluate(() => localStorage.getItem("gloss-admin-theme")), null);
    for (const [selector, expectedWidth] of [[".topbar .owl", 38], ["#login .owl-large", 68]]) {
      const mark = page.locator(selector);
      assert.equal(await mark.getAttribute("viewBox"), "0 0 200 120");
      const frame = mark.locator('circle[r="32"]');
      const pupil = mark.locator('circle[r="10"]');
      assert.equal(await frame.evaluate((circle) => getComputedStyle(circle).fill), "none");
      assert.equal(await pupil.getAttribute("fill"), "var(--logo-orange)");
      assert.equal(await pupil.evaluate((circle) => getComputedStyle(circle).fill), await frame.evaluate((circle) => getComputedStyle(circle).stroke));
      assert.equal(await pupil.getAttribute("cx"), await frame.getAttribute("cx"));
      assert.equal(await pupil.getAttribute("cy"), await frame.getAttribute("cy"));
      const { width, height } = await mark.boundingBox();
      assert.ok(Math.abs(width - expectedWidth) <= 2);
      assert.ok(Math.abs(height - width * 0.6) <= 1);
    }
    const lighter = page.getByRole("button", { name: "切换到浅色模式" });
    const darker = page.getByRole("button", { name: "切换到深色模式" });
    await lighter.waitFor();
    await page.emulateMedia({ colorScheme: "light" });
    await darker.waitFor();
    const systemLight = await rootColors();
    assert.equal(systemLight.colorScheme, "light");
    assert.equal(systemLight.theme, undefined);
    assert.notEqual(systemLight.backgroundColor, systemDark.backgroundColor);
    await darker.click();
    await lighter.waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("gloss-admin-theme")), "dark");
    await page.reload();
    await lighter.waitFor();
    assert.deepEqual(await rootColors(), { ...systemDark, theme: "dark" });
    // Load the launcher into a fresh document because its sign-in routine reads the URL fragment at startup.
    await page.goto("about:blank");
    await page.goto(fixture.launcherUrl());
    await page.locator("#dashboard").waitFor();
    await lighter.click();
    await page.emulateMedia({ colorScheme: "dark" });
    await darker.waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("gloss-admin-theme")), "light");
    assert.deepEqual(await rootColors(), { ...systemLight, theme: "light" });
    await page.reload();
    await page.locator("#dashboard").waitFor();
    assert.deepEqual(await rootColors(), { ...systemLight, theme: "light" });
    await page.getByRole("button", { name: "退出登录" }).click();
    await page.locator("#login").waitFor();
    await darker.waitFor();
    assert.equal(await page.locator("[style], script:not([src])").count(), 0);
    assert.deepEqual(csp, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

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

test("A signed invitation deleted before the response reached the operator can be reissued from the same form", options, async (t) => {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  const { context, page } = await admin(fixture);
  t.after(() => context.close());
  let deletedId;
  const requestIds = [];
  await page.route("**/v1/admin/api/invitations", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    requestIds.push(route.request().postDataJSON().requestId);
    if (deletedId) return route.continue();
    const response = await route.fetch();
    const invite = await response.json();
    deletedId = invite.id;
    fixture.store.revoke(deletedId);
    fixture.store.deleteInvite(deletedId);
    await route.abort("failed");
  });
  await page.locator("#open-issue").click();
  await page.locator("#label").fill("Retry fixture");
  await page.locator("#issue-submit").click();
  await page.locator("#issue-error").filter({ hasText: /.+/ }).waitFor();
  await page.locator("#issue-submit").click();
  await page.locator("#issue-error").filter({ hasText: "原邀请已永久删除" }).waitFor();
  await page.locator("#issue-submit").click();
  await page.locator("#issued").waitFor();
  const remaining = fixture.store.listInvites().items;
  assert.equal(remaining.length, 1);
  assert.notEqual(remaining[0].id, deletedId);
  assert.equal(requestIds.length, 3);
  assert.equal(requestIds[0], requestIds[1]);
  assert.notEqual(requestIds[1], requestIds[2]);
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

test("Only expired or revoked invitations offer permanent deletion, with cancel focused before confirmation", options, async (t) => {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  const [pending] = await fixture.issue({ label: "保留待激活邀请" });
  const [active] = await fixture.issue({ label: "保留有效邀请" });
  const [expired] = await fixture.issue({ label: "删除到期邀请" });
  const [revoked] = await fixture.issue({ label: "保留撤销邀请" });
  await fixture.activate(active);
  await fixture.activate(expired, 8 * DAY);
  await fixture.revoke(revoked);
  const { context, page, csp } = await admin(fixture);
  t.after(() => context.close());

  const menu = page.locator("#menu");
  const deleteItem = menu.getByRole("menuitem", { name: "永久删除…", exact: true });
  const more = (label) => rowOf(page, label).getByRole("button", { name: `${label} 的更多操作` });
  for (const [label, canDelete] of [["保留待激活邀请", false], ["保留有效邀请", false], ["保留撤销邀请", true]]) {
    await more(label).click();
    await menu.waitFor();
    assert.equal(await deleteItem.isVisible(), canDelete, label);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
  }

  const label = "删除到期邀请";
  const row = rowOf(page, label);
  const confirm = page.locator("#confirm-dialog");
  const cancel = confirm.getByRole("button", { name: "取消", exact: true });
  await more(label).click();
  await deleteItem.click();
  await confirm.getByRole("heading", { name: "永久删除这份邀请？" }).waitFor();
  const warning = await confirm.textContent();
  assert.ok(warning.includes(expired.id) && warning.includes(label), "the confirmation identifies the invitation");
  assert.match(warning, /无法恢复/);
  assert.equal(await cancel.evaluate((button) => button === document.activeElement), true);
  await cancel.click();
  await confirm.waitFor({ state: "hidden" });
  assert.equal(await row.isVisible(), true);
  assert.ok(fixture.store.listInvites().items.some((item) => item.id === expired.id));

  await more(label).click();
  await deleteItem.click();
  await confirm.getByRole("button", { name: "永久删除", exact: true }).click();
  await row.waitFor({ state: "detached" });
  assert.deepEqual(new Set(fixture.store.listInvites().items.map((item) => item.id)), new Set([pending.id, active.id, revoked.id]));
  for (const other of ["保留待激活邀请", "保留有效邀请", "保留撤销邀请"]) assert.equal(await rowOf(page, other).isVisible(), true);
  assert.deepEqual(csp, []);
});

test("Bulk deletion on a phone only removes the revoked invitations selected and confirmed", options, async (t) => {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  const [pending] = await fixture.issue({ label: "未激活保留" });
  const [active] = await fixture.issue({ label: "进行中保留" });
  const [expired] = await fixture.issue({ label: "已到期保留" });
  const [keep] = await fixture.issue({ label: "已撤销保留" });
  const [remove] = await fixture.issue({ label: "已撤销删除" });
  await fixture.activate(active);
  await fixture.activate(expired, 8 * DAY);
  await fixture.revoke(keep);
  await fixture.revoke(remove);
  const { context, page, csp } = await admin(fixture, { width: 390, height: 844 });
  t.after(() => context.close());

  const selectPage = page.getByRole("checkbox", { name: "全选本页已撤销邀请", exact: true });
  const selectKeep = rowOf(page, "已撤销保留").getByRole("checkbox", { name: "选中 已撤销保留", exact: true });
  const selectRemove = rowOf(page, "已撤销删除").getByRole("checkbox", { name: "选中 已撤销删除", exact: true });
  const bulkDelete = page.getByRole("button", { name: "批量删除", exact: true });
  const selected = (count) => page.getByText(`已选 ${count} 份`, { exact: true });
  await selectRemove.waitFor();
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth), 0);
  for (const label of ["未激活保留", "进行中保留", "已到期保留"]) {
    assert.equal(await rowOf(page, label).getByRole("checkbox").count(), 0, label);
  }
  await selectRemove.check();
  await selected(1).waitFor();
  assert.equal(await selectPage.evaluate((input) => input.indeterminate), true);
  await selectPage.check();
  await selected(2).waitFor();
  assert.equal(await selectKeep.isChecked(), true);
  await selectPage.uncheck();
  assert.equal(await selectRemove.isChecked(), false);
  assert.equal(await selectKeep.isChecked(), false);

  await selectRemove.check();
  const confirm = page.locator("#confirm-dialog");
  const cancel = confirm.getByRole("button", { name: "取消", exact: true });
  await bulkDelete.click();
  await confirm.getByRole("heading", { name: "永久删除选中的邀请？", exact: true }).waitFor();
  assert.match(await confirm.textContent(), /1\s*份/);
  assert.equal(await cancel.evaluate((button) => button === document.activeElement), true);
  await cancel.click();
  await confirm.waitFor({ state: "hidden" });
  assert.equal(await selectRemove.isChecked(), true);
  assert.ok(fixture.store.getInvite(remove.id));

  await bulkDelete.click();
  await confirm.getByRole("button", { name: "永久删除", exact: true }).click();
  await rowOf(page, "已撤销删除").waitFor({ state: "detached" });
  assert.equal(await selectKeep.isChecked(), false);
  assert.deepEqual(new Set(fixture.store.listInvites().items.map((item) => item.id)), new Set([pending.id, active.id, expired.id, keep.id]));

  await page.getByRole("combobox", { name: "状态" }).selectOption("active");
  await rowOf(page, "已撤销保留").waitFor({ state: "detached" });
  assert.equal(await selectPage.isVisible(), false);
  assert.equal(await bulkDelete.isVisible(), false);
  assert.deepEqual(csp, []);
});

test("Bulk select keeps page selections and can select all matching revoked invitations across pages", options, async (t) => {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  const unmatched = fixture.store.issue("另一批已撤销");
  fixture.store.revoke(unmatched.id);
  const pending = fixture.store.issue("待清理批次未激活");
  const revoked = Array.from({ length: 81 }, (_, index) => {
    const invite = fixture.store.issue(`待清理批次 ${String(index + 1).padStart(2, "0")}`);
    fixture.store.revoke(invite.id);
    return invite;
  });
  const { context, page } = await admin(fixture);
  t.after(() => context.close());

  const status = page.getByRole("combobox", { name: "状态" });
  const search = page.getByRole("searchbox", { name: "搜索邀请" });
  const filter = page.getByRole("button", { name: "筛选", exact: true });
  const bulkDelete = page.getByRole("button", { name: "批量删除", exact: true });
  const selectPage = page.getByRole("checkbox", { name: "全选本页已撤销邀请", exact: true });
  const selectResults = page.getByRole("button", { name: "全选筛选结果", exact: true });
  const selected = (count) => page.getByText(`已选 ${count} 份`, { exact: true });
  const newest = rowOf(page, "待清理批次 81").getByRole("checkbox");

  await newest.check();
  await selected(1).waitFor();
  await status.selectOption("revoked");
  await search.fill("待清理批次");
  await filter.click();
  await selectPage.waitFor();
  assert.equal(await newest.isChecked(), false, "filtering clears the previous selection");
  await selectPage.check();
  await selected(50).waitFor();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await page.locator("#page-number", { hasText: "第 2 页" }).waitFor();
  await selected(50).waitFor();
  assert.equal(await selectPage.isChecked(), false);

  await selectResults.click();
  await selected(81).waitFor();
  assert.equal(await selectPage.isChecked(), true);
  await page.getByRole("button", { name: "上一页", exact: true }).click();
  await page.locator("#page-number", { hasText: "第 1 页" }).waitFor();
  assert.equal(await newest.isChecked(), true);
  await newest.uncheck();
  await selected(80).waitFor();

  await bulkDelete.click();
  const confirm = page.locator("#confirm-dialog");
  await confirm.getByRole("heading", { name: "永久删除选中的邀请？", exact: true }).waitFor();
  assert.match(await confirm.textContent(), /80\s*份/);
  await confirm.getByRole("button", { name: "永久删除", exact: true }).click();
  await rowOf(page, "待清理批次 80").waitFor({ state: "detached" });
  assert.equal(await newest.isChecked(), false);
  assert.deepEqual(new Set(fixture.store.listInvites().items.map((item) => item.id)), new Set([unmatched.id, pending.id, revoked.at(-1).id]));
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
    await dialog.getByText("至少修改备注，或填写一项追加额度或延期天数", { exact: false }).waitFor();
    await dialog.getByLabel("延期（天）").fill("31");
    await dialog.getByRole("button", { name: "保存调整" }).click();
    await dialog.getByText(/要在 0 到 30 之间/).waitFor();
    await dialog.getByLabel("延期（天）").fill("2");
    await dialog.getByRole("button", { name: "保存调整" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("已保存调整，原邀请继续可用。", { exact: true }).waitFor();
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

test("An application whose first mail failed keeps its invitation and can send it again", options, async () => {
  const fixture = await adminFixture({ failMail: 1 });
  assert.equal((await fixture.apply("sophie@example.fr", "other")).status, 202);
  const { context, page, csp } = await admin(fixture);
  try {
    await page.locator("#applications-badge", { hasText: "1" }).waitFor();
    await page.locator("#applications-metric").click();
    const row = applicationOf(page, "sophie@example.fr");
    assert.equal(await row.getByRole("combobox").inputValue(), "direct");
    await row.getByRole("button", { name: "通过并发送" }).click();
    await page.locator("#confirm-ok").click();
    await page.getByText("邮件没有发出去，邀请已保留，可以重试发送。").waitFor();
    await row.getByText("发送失败", { exact: false }).waitFor();
    assert.equal(await row.getByRole("button", { name: "复制链接" }).isVisible(), true);
    await row.getByRole("button", { name: "重发邮件" }).click();
    await row.getByText("已发送 · 直连优先", { exact: false }).waitFor();
    const attempts = fixture.outbox.filter((mail) => mail.to.includes("sophie@example.fr"));
    assert.equal(attempts.length, 2);
    assert.match(attempts[0].idempotencyKey, /^invite-approval\//);
    assert.match(attempts[1].idempotencyKey, /^invite-resend\//);
    assert.equal(attempts[1].text, attempts[0].text);
    await page.locator("#applications-badge").waitFor({ state: "hidden" });
    assert.deepEqual(csp, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("Quick and custom approvals support delivery status, the original link, resending, and adjusting off-page invites", options, async () => {
  const fixture = await adminFixture();
  const quickEmail = "quick@example.fr";
  const customEmail = "custom@example.cn";
  assert.equal((await fixture.apply(quickEmail)).status, 202);
  assert.equal((await fixture.apply(customEmail, "mainland")).status, 202);
  const { context, page, csp } = await admin(fixture);
  try {
    await page.getByRole("tab", { name: "试用申请" }).click();
    const resendConsole = page.getByRole("link", { name: "打开 Resend 发信记录 ↗" });
    assert.equal(await resendConsole.getAttribute("href"), "https://resend.com/emails");
    assert.equal(await resendConsole.getAttribute("target"), "_blank");
    assert.match(await resendConsole.getAttribute("rel"), /\bnoreferrer\b/);
    const quickRow = applicationOf(page, quickEmail);
    const customRow = applicationOf(page, customEmail);
    await quickRow.getByRole("combobox").selectOption("mainland");
    const oldSelect = await quickRow.getByRole("combobox").elementHandle();
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await page.waitForFunction(select => !select.isConnected, oldSelect);
    assert.equal(await quickRow.getByRole("combobox").inputValue(), "mainland");
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const positions = await quickRow.locator(".approve-controls > *").evaluateAll(controls =>
        controls.map(control => Math.round(control.getBoundingClientRect().top)));
      assert.equal(Math.max(...positions) - Math.min(...positions) <= 1, true, width + "px: " + positions);
    }
    await quickRow.getByRole("button", { name: "通过并发送" }).click();
    assert.match(await page.locator("#confirm-message").textContent(), /大陆/);
    await page.locator("#confirm-ok").click();
    await quickRow.getByText("未激活", { exact: true }).waitFor();
    assert.equal(fixture.store.listInvites().items.find((invite) => invite.label === quickEmail)?.profile, "mainland");

    await customRow.getByRole("button", { name: "定制…" }).click();
    const approval = page.locator("#approval-dialog");
    await approval.getByRole("heading", { name: "定制试用邀请" }).waitFor();
    assert.equal(await approval.getByLabel("受邀者备注").inputValue(), customEmail);
    await approval.getByLabel("受邀者备注").fill("大陆定制试用");
    await approval.locator("#approval-profile").selectOption("mainland");
    const quotas = [
      ["听写（分钟）", "speechMinutes", 45],
      ["普通问答（次）", "answers", 17],
      ["深度问答（次）", "deepAnswers", 4],
      ["联网查询（次）", "webSearches", 2],
      ["总请求（次）", "requests", 100],
    ];
    for (const [label, , amount] of quotas) await approval.getByLabel(label, { exact: true }).fill(String(amount));
    await approval.getByLabel("大陆预算（美分）").fill("75");
    await approval.getByRole("button", { name: "通过并发送" }).click();
    await approval.waitFor({ state: "hidden" });
    await customRow.getByText("大陆定制试用", { exact: false }).waitFor();
    const application = () => fixture.store.listApplications().find((item) => item.email === customEmail);
    const inviteId = application().inviteId;
    const invitation = () => fixture.store.listInvites({ includeUsage: true, limit: 100 }).items.find((item) => item.id === inviteId);
    const expectedQuotas = Object.fromEntries(quotas.map(([, key, amount]) => [key, amount]));
    assert.deepEqual(invitation().limits, expectedQuotas);
    assert.equal(invitation().budgetMicros, 750_000);

    const quickMail = fixture.outbox.find((mail) => mail.to.includes(quickEmail));
    const originalMail = fixture.outbox.find((mail) => mail.to.includes(customEmail));
    const originalLink = originalMail.text.match(/https:\/\/try\.meetgloss\.test\/v1#invite=glinv_[a-f0-9]{32}/)?.[0];
    assert.ok(originalLink);
    const linkToMail = customRow.getByRole("link", { name: "发信详情 ↗" });
    assert.equal(await linkToMail.getAttribute("href"), "https://resend.com/emails/" + originalMail.id);
    fixture.setMailEvent(quickMail.id, "delivered");
    fixture.setMailEvent(originalMail.id, "bounced");
    await page.getByRole("button", { name: "同步投递状态" }).click();
    await quickRow.getByText("邮局已签收", { exact: true }).waitFor();
    await customRow.getByText("退信", { exact: true }).waitFor();

    await customRow.getByRole("button", { name: "复制链接" }).click();
    await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, originalLink);
    const firstSent = application().sentAt;
    fixture.clock.advance(30_000);
    await customRow.getByRole("button", { name: "重发邮件" }).click();
    await customRow.locator(`a[href^="https://resend.com/emails/"]:not([href="https://resend.com/emails/${originalMail.id}"])`).waitFor();
    const resend = fixture.outbox.find((mail) => mail.id === application().mailId);
    assert.equal(resend.text, originalMail.text);
    assert.equal(resend.html, originalMail.html);
    assert.match(resend.idempotencyKey, /^invite-resend\//);
    assert.ok(Date.parse(application().sentAt) > Date.parse(firstSent));
    assert.equal(application().inviteId, inviteId);
    assert.equal(await customRow.getByText("退信", { exact: true }).count(), 0);

    for (let i = 0; i < 50; i++) fixture.store.issue(`靠前的邀请 ${i + 1}`);
    await page.getByRole("tab", { name: "邀请", exact: true }).click();
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await rowOf(page, "靠前的邀请 50").waitFor();
    assert.equal(await rowOf(page, "大陆定制试用").count(), 0);
    await page.getByRole("tab", { name: "试用申请" }).click();
    await customRow.getByRole("button", { name: "调整", exact: true }).click();
    const adjust = page.locator("#adjust-dialog");
    await adjust.getByRole("heading", { name: "调整备注与额度" }).waitFor();
    await adjust.getByText("首次激活起计 7 天，激活后可延期", { exact: false }).waitFor();
    assert.equal(await adjust.getByLabel("延期（天）").count(), 0);
    const remark = adjust.getByLabel("受邀者备注");
    assert.equal(await remark.inputValue(), "大陆定制试用");
    await remark.fill("定制试用新备注");
    await adjust.getByRole("button", { name: "保存调整" }).click();
    await adjust.waitFor({ state: "hidden" });
    await customRow.getByText("定制试用新备注", { exact: false }).waitFor();
    assert.deepEqual(invitation().limits, expectedQuotas);

    await customRow.getByRole("button", { name: "调整", exact: true }).click();
    await adjust.getByLabel("追加听写（分钟）").fill("5");
    await adjust.getByLabel("追加大陆预算（美分）").fill("10");
    await adjust.getByRole("button", { name: "保存调整" }).click();
    await adjust.waitFor({ state: "hidden" });
    assert.equal(invitation().limits.speechMinutes, 50);
    assert.equal(invitation().budgetMicros, 850_000);
    await fixture.activate({ code: new URLSearchParams(new URL(originalLink).hash.slice(1)).get("invite") });
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await customRow.getByText("进行中", { exact: true }).waitFor();
    assert.equal(Date.parse(invitation().expiresAt) - fixture.clock.now(), 7 * DAY);
    assert.deepEqual(csp, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("Automatic refresh retains the route draft; the operator can review and reject an older application", options, async (t) => {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  for (let i = 0; i < 51; i++) {
    if (i === 30) fixture.clock.advance(DAY + 1);
    fixture.store.applyForTrial(`review-${i}@example.test`, "other");
  }
  const { context, page } = await admin(fixture);
  t.after(() => context.close());
  await page.clock.install();
  await page.reload();
  await page.locator("#dashboard").waitFor();
  await page.getByRole("tab", { name: "试用申请" }).click();
  const first = applicationOf(page, "review-50@example.test").getByRole("combobox");
  await first.selectOption("mainland");
  const before = await first.elementHandle();
  await page.clock.fastForward(61_000);
  await page.waitForFunction(select => !select.isConnected, before);
  assert.equal(await first.inputValue(), "mainland");
  await page.locator("#applications-next").click();
  await page.locator("#applications-page").filter({ hasText: "第 2 页 · 共 51 份申请" }).waitFor();
  const oldest = applicationOf(page, "review-0@example.test");
  await oldest.getByRole("button", { name: "驳回" }).click();
  await page.locator("#confirm-cancel").click();
  assert.equal(fixture.store.applicationPage().total, 51);
  await oldest.getByRole("button", { name: "驳回" }).click();
  await page.locator("#confirm-ok").click();
  await page.getByText("本页已没有申请").waitFor();
  assert.equal(fixture.store.applicationPage().total, 50);
  assert.equal(fixture.outbox.length, 0);
  await page.locator("#applications-previous").click();
  await page.locator("#applications-page").filter({ hasText: "第 1 页 · 共 50 份申请" }).waitFor();
  assert.equal(await first.inputValue(), "mainland");
});

test("A sending-only Resend key shows the dashboard hint and keeps the mail link available", options, async () => {
  const fixture = await adminFixture({ mailStatusError: 403 });
  const email = "sending-only@example.fr";
  await fixture.apply(email);
  const { context, page, csp } = await admin(fixture);
  try {
    await page.getByRole("tab", { name: "试用申请" }).click();
    const row = applicationOf(page, email);
    await row.getByRole("button", { name: "通过并发送" }).click();
    await page.locator("#confirm-ok").click();
    const details = row.getByRole("link", { name: "发信详情 ↗" });
    await details.waitFor();
    const sync = page.waitForResponse((response) => response.url().endsWith("/applications/mail-status") && response.request().method() === "POST");
    await page.getByRole("button", { name: "同步投递状态" }).click();
    assert.equal((await sync).status(), 200);
    await page.getByText(/Key 可能仅限发信或已失效.*前往 Resend 查看/).waitFor();
    const { mailId } = fixture.store.listApplications()[0];
    assert.deepEqual(fixture.mailStatusRequests, [mailId]);
    assert.equal(await details.getAttribute("href"), "https://resend.com/emails/" + mailId);
    assert.equal(await row.getByRole("button", { name: "重发邮件" }).isEnabled(), true);
    assert.deepEqual(csp, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("A phone-sized window shows invitations and applications without horizontal scrolling", options, async () => {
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
    await page.getByRole("tab", { name: "试用申请" }).click();
    const sent = applicationOf(page, "li.na@example.cn");
    await sent.getByRole("button", { name: "重发邮件" }).waitFor();
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth), 0);
    assert.ok((await applicationOf(page, "department.example-university.edu").boundingBox()).width <= 390);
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

test("Recent upstream errors and Gemini recovery time format numeric timestamps instead of null", options, async (t) => {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  const { context, page } = await admin(fixture);
  t.after(() => context.close());

  await page.route("**/v1/admin/api/overview", async (route) => {
    const response = await route.fetch();
    const overview = await response.json();
    const now = Date.now();
    const midday = Date.UTC(2026, 11, 9, 11, 5, 0);
    await route.fulfill({
      response,
      json: {
        ...overview,
        upstreamErrors: [
          { at: now, provider: "gemini", model: "gemini-3.5-flash-lite", status: 403, reason: "provider_endpoint_unavailable" },
          { at: midday, provider: "openai", model: "gpt-transcribe", status: 0, reason: "primary_timeout" },
          { at: midday - 60_000, provider: "openai", model: "gpt-transcribe", status: 0, reason: "primary_timeout" },
        ],
        routeHealth: {
          startedAt: now - 3_600_000,
          geminiRetryAt: now + 60_000,
          purposes: {
            notes: { primaryFailures: 1, skipped: 0, backupSuccesses: 1, failures: 0, clientAborted: 2, truncated: 0, reasons: {} },
          },
        },
        gateRejections: {
          total: 3,
          totals: { concurrent_limit: 2, INVITE_SPEECH_QUOTA_EXHAUSTED: 1 },
          entries: [
            { at: now, inviteId: "a1b2c3d4e5f60718293a4b5c", route: "stt", status: 429, reason: "INVITE_SPEECH_QUOTA_EXHAUSTED" },
            { at: now - 5000, inviteId: "a1b2c3d4e5f60718293a4b5c", route: "chat", status: 429, reason: "concurrent_limit" },
            { at: now - 9000, inviteId: "a1b2c3d4e5f60718293a4b5c", route: "chat", status: 429, reason: "concurrent_limit" },
          ],
        },
      },
    });
  });

  await page.locator("#refresh").click();
  const details = page.locator("#upstream-errors");
  await details.waitFor({ state: "visible" });
  const metricsBox = await page.locator(".metrics").boundingBox();
  const collapsedBox = await details.boundingBox();
  assert.ok(collapsedBox.y - (metricsBox.y + metricsBox.height) >= 8, "upstream errors bar has breathing room below metrics");
  assert.ok(collapsedBox.height <= 56, `collapsed upstream errors bar stays compact (got ${collapsedBox.height}px)`);
  await details.locator("summary").click();

  const recovery = await page.locator("#route-recovery").textContent();
  assert.match(recovery, /^Gemini 端点暂时不可用，将在 \d{4}年\d{1,2}月\d{1,2}日.*\d{1,2}:\d{2} 后重试。$/);
  assert.doesNotMatch(recovery, /null/);

  assert.match(await page.locator("#route-since").textContent(), /^自 \d{4}年\d{1,2}月\d{1,2}日.*\d{1,2}:\d{2} 网关启动以来$/);
  const errorItems = page.locator("#upstream-error-list li");
  const errorItem = await errorItems.filter({ hasText: "Gemini" }).textContent();
  assert.match(errorItem, /^\d{4}年\d{1,2}月\d{1,2}日.*\d{1,2}:\d{2} · Gemini · gemini-3\.5-flash-lite · 403 · provider_endpoint_unavailable · 1 次$/);
  assert.doesNotMatch(errorItem, /null/);
  const timeoutItem = await errorItems.filter({ hasText: "OpenAI" }).textContent();
  assert.match(timeoutItem, /–\d{1,2}:\d{2} · OpenAI · gpt-transcribe · 首选 3\.5 秒未响应，已切备用 · 2 次$/);

  const cells = await page.locator("#route-outcome-list tr td").allTextContents();
  assert.deepEqual(cells, ["笔记", "1", "0", "1", "0", "2", "0", ""]);

  const gatePanel = page.locator("#gateway-rejections");
  await gatePanel.waitFor({ state: "visible" });
  assert.equal(await page.locator("#gateway-rejections-summary").textContent(), "网关限流与额度拦截（共 3 次）");
  const gateCollapsed = await gatePanel.boundingBox();
  assert.ok(gateCollapsed.height <= 56, `collapsed gateway rejections bar stays compact (got ${gateCollapsed.height}px)`);
  await gatePanel.locator("summary").click();
  assert.match(await page.locator("#gateway-rejections-since").textContent(), /^自 \d{4}年\d{1,2}月\d{1,2}日.*\d{1,2}:\d{2} 网关启动以来$/);
  assert.equal(await page.locator("#gateway-rejections-totals").textContent(), "单邀请并发超上限（429） 2 次 · 听写额度已用完（429） 1 次");
  const gateItems = await page.locator("#gateway-rejection-list li").allTextContents();
  assert.equal(gateItems.length, 2);
  assert.match(gateItems[0], /邀请 a1b2c3d4e5f60718293a4b5c · 听写 · 听写额度已用完（429） · 1 次$/);
  assert.match(gateItems[1], /邀请 a1b2c3d4e5f60718293a4b5c · 对话\/翻译 · 单邀请并发超上限（429） · 2 次$/);
});

test("Default quotas persist per profile, live list-price cost estimates include historical averages, and application notes render safely", options, async (t) => {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  const [histInvite] = await fixture.issue({ label: "历史样本" });
  await fixture.activate(histInvite);
  fixture.use(histInvite, { minutes: 30, requests: 60, estimated: 60_000, priced: 60 });

  const noteText = '外语技术面试 <script>alert("xss")</script> & 需要 500 额度';
  const applyRes = await fetch(fixture.origin + "/v1/invites/apply", {
    method: "POST",
    headers: { Origin: "https://try.meetgloss.test", "Content-Type": "application/json" },
    body: JSON.stringify({ email: "noted@example.test", region: "mainland", note: noteText }),
  });
  assert.equal(applyRes.status, 202);

  const { context, page, csp } = await admin(fixture);
  t.after(() => context.close());

  await page.getByRole("button", { name: "签发邀请" }).click();
  const issue = page.locator("#issue-dialog");
  const estimate = page.locator("#issue-cost-estimate");
  await estimate.waitFor({ state: "visible" });
  const initialEstimate = await estimate.textContent();
  assert.match(initialEstimate, /按官方牌价估算的全部额度成本：约 \$/);
  assert.match(initialEstimate, /历史实际均价参考：每次已计价请求均价 \$0\.001（基于 1 份邀请、60 次请求），折合听写约 \$0\.002\/分钟/);

  await issue.locator("summary", { hasText: "试用额度" }).click();
  await issue.getByLabel("听写（分钟）").fill("240");
  const updatedEstimate = await estimate.textContent();
  assert.notEqual(updatedEstimate, initialEstimate);
  await issue.getByLabel("总请求（次）").fill("100000");
  await issue.locator("#issue-save-defaults").click();
  await page.getByText("已保存「直连优先」默认额度。").waitFor();

  await issue.locator("#issue-profile").selectOption("mainland");
  await issue.getByLabel("总请求（次）").fill("50000");
  await issue.getByLabel("大陆预算（美分）").fill("1000");
  assert.match(await estimate.textContent(), /大陆预算硬上限 \$10\.00/);
  await issue.locator("#issue-save-defaults").click();
  await page.getByText("已保存「大陆」默认额度。").waitFor();
  await issue.getByRole("button", { name: "取消" }).click();
  await issue.waitFor({ state: "hidden" });

  await page.reload();
  await page.locator("#dashboard").waitFor();

  await page.getByRole("button", { name: "签发邀请" }).click();
  await issue.locator("summary", { hasText: "试用额度" }).click();
  assert.equal(await issue.getByLabel("听写（分钟）").inputValue(), "240");
  assert.equal(await issue.getByLabel("总请求（次）").inputValue(), "100000");
  await issue.getByRole("button", { name: "生成邀请" }).click();
  await issue.locator("#issued").waitFor();
  await issue.getByRole("button", { name: "复制链接" }).click();
  await issue.getByRole("button", { name: "完成" }).click();
  await issue.waitFor({ state: "hidden" });
  assert.equal(fixture.store.listInvites({ includeUsage: true }).items[0].limits.requests, 100_000);

  await page.getByRole("tab", { name: "试用申请" }).click();
  const appRow = applicationOf(page, "noted@example.test");
  await appRow.getByText("申请备注：" + noteText, { exact: true }).waitFor();
  await appRow.getByRole("button", { name: "定制…" }).click();
  const approval = page.locator("#approval-dialog");
  await approval.locator("#approval-note").getByText("申请备注：" + noteText, { exact: true }).waitFor();
  assert.equal(await approval.getByLabel("总请求（次）").inputValue(), "50000");
  assert.equal(await approval.getByLabel("大陆预算（美分）").inputValue(), "1000");
  assert.match(await approval.locator("#approval-cost-estimate").textContent(), /按官方牌价估算的全部额度成本/);
  await approval.getByRole("button", { name: "通过并发送" }).click();
  await approval.waitFor({ state: "hidden" });

  const approved = fixture.store.listApplications().find((item) => item.email === "noted@example.test");
  const linkedInvite = fixture.store.getInvite(approved.inviteId);
  assert.equal(linkedInvite.limits.requests, 50_000);
  assert.equal(linkedInvite.budgetMicros, 10_000_000);
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth), 0);
  assert.deepEqual(csp, []);
});

test("Invitations tab copies links for signed manual and application invites and hides it for legacy random invites", options, async (t) => {
  const fixture = await adminFixture();
  t.after(() => fixture.close());
  const legacy = fixture.store.issue("旧随机邀请", "direct");
  const [manual] = await fixture.issue({ label: "新版手动邀请" });
  const applyRes = await fetch(fixture.origin + "/v1/invites/apply", {
    method: "POST",
    headers: { Origin: "https://try.meetgloss.test", "Content-Type": "application/json" },
    body: JSON.stringify({ email: "copy-from-invites@example.test", region: "other" }),
  });
  assert.equal(applyRes.status, 202);

  const { context, page, csp } = await admin(fixture);
  t.after(() => context.close());

  // Approve application first
  await page.getByRole("tab", { name: "试用申请" }).click();
  const appRow = applicationOf(page, "copy-from-invites@example.test");
  await appRow.getByRole("button", { name: "通过并发送" }).click();
  await page.locator("#confirm-dialog").getByRole("button", { name: "确认发送" }).click();
  await appRow.getByRole("button", { name: "复制链接" }).waitFor();
  await appRow.getByRole("button", { name: "复制链接" }).click();
  await page.getByText("邀请链接已复制。").first().waitFor();
  const appClipboardLink = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(appClipboardLink, /^https:\/\/try\.meetgloss\.test\/v1#invite=glinv_[a-f0-9]{32}$/);

  // Switch to Invitations tab and verify copy-link menu entry
  await page.getByRole("tab", { name: "邀请", exact: true }).click();
  await rowOf(page, "新版手动邀请").locator(".more").click();
  await page.getByRole("menuitem", { name: "复制邀请链接" }).click();
  await page.waitForFunction((expected) => navigator.clipboard.readText().then((text) => text === expected), manual.invitation);

  await rowOf(page, "copy-from-invites@example.test").locator(".more").click();
  await page.getByRole("menuitem", { name: "复制邀请链接" }).click();
  await page.waitForFunction((expected) => navigator.clipboard.readText().then((text) => text === expected), appClipboardLink);

  await rowOf(page, legacy.id.slice(-8)).locator(".more").click();
  assert.equal(await page.getByRole("menuitem", { name: "复制邀请链接" }).count(), 0);
  await page.keyboard.press("Escape");
  assert.deepEqual(csp, []);
});
