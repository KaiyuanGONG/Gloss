import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { adminFixture, DAY } from "./invite-admin-fixture.mjs";
import { cleanup, launchBrowser } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);
const options = { skip: !browser && "no browser could be started", timeout: 75_000 };

async function setup(t, prepare, config) {
  const fixture = await adminFixture(config);
  t.after(() => fixture.close());
  await prepare?.(fixture);
  const context = await browser.newContext({ viewport: { width: 1380, height: 980 }, locale: "zh-CN", timezoneId: "Europe/Paris" });
  t.after(() => context.close());
  const page = await context.newPage();
  const issues = [];
  page.on("pageerror", (e) => issues.push(String(e)));
  await page.addInitScript(() => {
    window.blocked = [];
    document.addEventListener("securitypolicyviolation", (event) => window.blocked.push(event.effectiveDirective));
  });
  page.setDefaultTimeout(9000);
  await page.goto(fixture.launcherUrl());
  await page.locator("#dashboard").waitFor();
  async function check() {
    assert.deepEqual(issues, []);
    assert.deepEqual(await page.evaluate(() => window.blocked), []);
  }
  return { fixture, page, check };
}

async function layout(page, name, sizes = [1380, 390, 360]) {
  const folder = process.env.GLOSS_ADMIN_SCREENSHOTS;
  if (folder) await mkdir(folder, { recursive: true });
  for (const width of sizes) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 980 });
    const overflow = await page.evaluate(() => {
      const area = document.querySelector("dialog[open]") || document.scrollingElement;
      return area.scrollWidth - area.clientWidth;
    });
    assert.ok(overflow <= 1, `${name} at ${width}px has ${overflow}px horizontal overflow`);
    if (folder) await page.screenshot({ path: path.join(folder, name + "-" + width + ".png"), animations: "disabled", fullPage: false });
  }
}

test("Admin diagnostics stay visible through overview failures and follow requests to their invitation", options, async (t) => {
  let id;
  const { page, check } = await setup(t, async (fixture) => {
    const [invite] = await fixture.issue({ label: "物理研讨会" });
    id = invite.id;
    await fixture.activate(invite, 6.6 * DAY);
    fixture.store.diagnostics.record({ inviteId: id, kind: "upstream", route: "translate", provider: "OpenAI",
      status: 429, outcome: "recovered", attempts: 2 });
    fixture.store.diagnostics.record({ inviteId: id, kind: "gate", route: "stt", status: 402,
      reason: "INVITE_SPEECH_QUOTA_EXHAUSTED" });
    await fixture.issue({ label: "其他邀请" });
  });
  assert.equal(await page.locator("#incident-count").textContent(), "1");
  assert.match(await page.locator("#incident-note").textContent(), /已恢复 1/);
  await layout(page, "invites");
  await page.locator("#incidents-metric").click();
  await page.locator("#diagnostic-results .record").last().waitFor();
  assert.equal(await page.locator("#diagnostic-results .record").count(), 2);
  assert.match(await page.locator("#diagnostic-results").textContent(), /402/);
  await layout(page, "diagnostics");
  await page.locator("#diagnostic-filters select[name=outcome]").selectOption("recovered");
  await page.waitForFunction(() => document.querySelectorAll("#diagnostic-results .record").length === 1);
  assert.match(await page.locator("#diagnostic-results").textContent(), /最终成功/);
  await page.locator("#diagnostic-results .link").click();
  await page.locator("#invite-details").getByText("物理研讨会", { exact: true }).waitFor();
  assert.match(await page.locator("#invite-details-status").textContent(), new RegExp(id));
  await page.locator("#invite-details .record").first().waitFor();
  await layout(page, "details");
  await page.locator("#invite-details [data-close]").click();
  await page.locator("#tab-invites").click();
  await page.locator("#history-filter select[name=attention]").selectOption("expiring");
  await page.waitForFunction(() => document.querySelectorAll("#history tr").length === 1);
  await page.route("**/api/overview", (route) => route.fulfill({ status: 503, json: {} }));
  await page.locator("#refresh").click();
  await page.locator("#overview-warning").waitFor();
  assert.match(await page.locator("#overview-warning-text").textContent(), /上次数据/);
  assert.match(await page.locator("#incident-note").textContent(), /暂不可用/);
  assert.equal(await page.locator("#active-count").textContent(), "1");
  assert.match(await page.locator("#history").textContent(), /物理研讨会/);
  await page.unroute("**/api/overview");
  await page.locator("#overview-retry").click();
  await page.locator("#overview-warning").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#incident-count").textContent(), "1");
  await check();
});

test("An adjustment keeps notification off until selected, previews only permitted details and records a single delivery", options, async (t) => {
  const { fixture, page, check } = await setup(t, (fixture) => fixture.populate());
  const manual = page.locator("#history tr", { hasText: "小陈" });
  await manual.getByRole("button", { name: "调整", exact: true }).click();
  const dialog = page.locator("#adjust-dialog"), checkbox = page.locator("#adjust-notify");
  await dialog.locator("input[name=speechMinutes]").fill("431");
  assert.equal(await checkbox.isEnabled(), false);
  await dialog.locator("#cancel-adjust").click();
  const invitation = page.locator("#history tr", { hasText: "li.na@example.cn" });
  const before = fixture.outbox.length;
  await invitation.getByRole("button", { name: "调整", exact: true }).click();
  assert.equal(await checkbox.isChecked(), false);
  await dialog.locator("input[name=requests]").fill("9801");
  assert.equal(await checkbox.isEnabled(), false);
  await dialog.locator("input[name=speechMinutes]").fill("431");
  await dialog.locator("input[name=deepAnswers]").fill("327");
  await checkbox.check();
  await page.locator("#notify-content .preview-subject").waitFor();
  assert.match(await page.locator("#notify-content").textContent(), /语音转写|transcription/);
  assert.doesNotMatch(await page.locator("#notify-content").textContent(), /431|327|9801|li\.na|glinv_/);
  assert.equal(fixture.outbox.length, before);
  await layout(page, "adjust");
  await dialog.locator("#adjust-submit").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(fixture.outbox.length, before + 1);
  assert.doesNotMatch(fixture.outbox.at(-1).text, /431|327|9801|li\.na|glinv_/);
  await page.locator("#tab-mail").click();
  await page.locator("#show-deliveries").click();
  await page.locator("#delivery-filters select[name=kind]").selectOption("benefits");
  await page.waitForFunction(() => document.querySelectorAll("#delivery-results .record").length === 1);
  assert.match(await page.locator("#delivery-results").textContent(), /增加权益/);
  await layout(page, "deliveries");
  await page.locator("#tab-invites").click();
  await invitation.getByRole("button", { name: "调整", exact: true }).click();
  assert.equal(await checkbox.isChecked(), false);
  await dialog.locator("input[name=answers]").fill("4");
  await dialog.locator("#adjust-submit").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(fixture.outbox.length, before + 1);
  await check();
});

test("Bilingual template editing previews examples, saves drafts, rejects usage figures, publishes explicitly and never sends", options, async (t) => {
  const { fixture, page, check } = await setup(t);
  await page.locator("#tab-mail").click();
  await page.locator("#template-workspace").waitFor();
  await page.locator("#template-kind").selectOption("extendBenefits");
  await page.locator("#template-preview", { hasText: "7 天" }).waitFor();
  const body = page.locator("#template-editor [name=body]");
  const original = await body.inputValue();
  await body.fill(original + " 追加 43 分钟。");
  await page.locator("#template-preview-state", { hasText: "只能透露" }).waitFor();
  assert.equal(await page.locator("#template-publish").isEnabled(), false);
  await body.fill(original + " 祝你使用愉快！");
  await page.locator("#template-preview", { hasText: "祝你使用愉快" }).waitFor();
  await page.locator("#draft-status", { hasText: "草稿已保存" }).waitFor();
  await layout(page, "editor");
  await page.locator("#preview-mode").click();
  await layout(page, "preview", [360]);
  await page.locator("#template-publish").click();
  await page.locator("#confirm-ok").click();
  await page.locator("#draft-status", { hasText: "模板已发布" }).waitFor();
  await page.locator("#template-language").selectOption("en");
  await page.locator("#template-preview", { hasText: "7 days" }).waitFor({ state: "attached" });
  await page.locator("#preview-mode").click();
  await page.locator("#sample-days").fill("1");
  await page.locator("#template-preview", { hasText: /1 day\b/ }).waitFor();
  await page.locator("#template-language").selectOption("zh");
  await page.locator("#preview-mode").click();
  await page.locator("#template-preview", { hasText: "祝你使用愉快" }).waitFor();
  assert.equal(fixture.outbox.length, 0);
  await check();
});

test("An expired invitation can be restored by days, and losing the adjustment response does not double-grant or resend", options, async (t) => {
  const { fixture, page, check } = await setup(t, (fixture) => fixture.populate());
  const item = fixture.store.listApplications().find((i) => i.email === "li.na@example.cn");
  const code = await page.evaluate(async (id) => {
    const response = await fetch("/v1/admin/api/applications/" + id + "/link", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    const data = await response.json();
    return new URLSearchParams(new URL(data.invitation).hash.slice(1)).get("invite");
  }, item.id);
  await fixture.activate({ code }, 8 * DAY);
  await page.locator("#refresh").click();
  const row = page.locator("#history tr", { hasText: "li.na@example.cn" });
  await row.getByText("已到期", { exact: true }).waitFor();
  await row.getByRole("button", { name: "调整", exact: true }).click();
  await page.locator("#adjust-fields input[name=speechMinutes]").fill("1");
  assert.ok(await page.locator("#adjust-notify").isDisabled());
  assert.match(await page.locator("#adjust-mail-note").textContent(), /先增加天数/);
  await page.locator("#adjust-fields input[name=speechMinutes]").fill("0");
  await page.locator("#adjust-fields input[name=days]").fill("7");
  await page.locator("#adjust-notify").check();
  await page.locator("#notify-content", { hasText: /恢复|active again/ }).waitFor();
  const outbox = fixture.outbox.length;
  const ids = [];
  await page.route("**/api/invitations/*/adjust", async (route) => {
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length > 1) return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.abort("connectionreset");
  });
  await page.locator("#adjust-submit").click();
  await page.locator("#adjust-error", { hasText: "结果待核实" }).waitFor();
  await page.locator("#adjust-submit").click();
  await page.locator("#adjust-dialog").waitFor({ state: "hidden" });
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  assert.equal(fixture.outbox.length, outbox + 1);
  assert.equal(Date.parse(fixture.store.getInvite(item.inviteId).expiresAt), fixture.clock.now() + 7 * DAY);
  await row.locator(".detail-link").click();
  await page.locator("#invite-details", { hasText: "延期天数 +7" }).waitFor();
  await check();
});

test("An editor conflict preserves local text, and loading the new version is explicit", options, async (t) => {
  const { fixture, page, check } = await setup(t);
  await page.locator("#tab-mail").click();
  await page.locator("#template-workspace").waitFor();
  const other = await page.evaluate(async () => {
    const list = await (await fetch("/v1/admin/api/mail/templates")).json();
    const { fields, revision, kind, language } = list.items.find((i) => i.kind === "approval" && i.language === "zh");
    const result = await fetch("/v1/admin/api/mail/templates/draft", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { ...fields, intro: "已由另一位管理员修改。" }, revision, kind, language }),
    });
    return result.status;
  });
  assert.equal(other, 200);
  const intro = page.locator("#template-editor [name=intro]");
  await intro.fill("新的草稿。");
  await page.locator("#template-save").click();
  await page.locator("#draft-status", { hasText: "其他管理员" }).waitFor();
  assert.equal(await intro.inputValue(), "新的草稿。");
  assert.equal(await page.locator("#template-publish").isEnabled(), false);
  await page.locator("#template-reload").click();
  await page.locator("#confirm-ok").click();
  await page.waitForFunction(() => document.querySelector("#template-editor [name=intro]").value.includes("另一位管理员"));
  assert.equal(fixture.outbox.length, 0);
  await check();
});

test("A mainland application without a regional service requires manual review and explicit confirmation", options, async (t) => {
  const { fixture, page, check } = await setup(t, (fixture) => fixture.apply("review@example.cn", "mainland"), { mainland: false });
  const requests = [];
  page.on("request", (request) => { if (request.url().endsWith("/approve")) requests.push(request.postDataJSON()); });
  await page.locator("#tab-applications").click();
  const row = page.locator("#applications tr", { hasText: "review@example.cn" });
  const approve = row.getByRole("button", { name: "通过并发送" });
  await row.getByText(/大陆方案未启用/).waitFor();
  assert.equal(await approve.isDisabled(), true);
  assert.equal(await row.getByRole("combobox").inputValue(), "");
  await row.getByRole("combobox").selectOption("direct");
  await approve.click();
  await page.locator("#confirm-cancel").click();
  assert.deepEqual(requests, []);
  await approve.click();
  await page.locator("#confirm-ok").click();
  await row.getByText("未激活", { exact: true }).waitFor();
  assert.deepEqual(requests, [{ profile: "direct", regionOverride: true }]);
  assert.equal(fixture.store.listInvites().items.length, 1);
  await check();
});
