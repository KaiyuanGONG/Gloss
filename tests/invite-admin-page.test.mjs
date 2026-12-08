import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { openAdminAuth } from "../server/invite-admin-auth.mjs";
import { renderAdminPage } from "../server/invite-admin-ui/page.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";

test("The admin page has no inline script, style or handler, and offers only the routes the gateway has", () => {
  const full = renderAdminPage({ mainlandEnabled: true, issueProfile: "direct", allowApplications: true, limits: { requests: 6000 } });
  const bare = renderAdminPage({ mainlandEnabled: false, issueProfile: "default", allowApplications: false, limits: { requests: 500 } });
  for (const html of [full, bare]) {
    assert.doesNotMatch(html, /\sstyle=|<style/i, "inline styles break style-src 'self'");
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, "inline scripts break script-src 'self'");
    assert.doesNotMatch(html, /\son[a-z]+=/i, "inline event handlers break the policy");
    assert.match(html, /class="owl"/);
  }
  assert.match(full, /7 天试用 · 直连优先/);
  assert.match(full, /7 天试用 · 大陆/);
  assert.match(full, /role="tablist"/);
  assert.match(full, /试用申请/);
  assert.match(full, /<th>客户端取消<\/th>/);
  assert.match(full, /id="issue-save-defaults"[^>]*>保存为默认<\/button>/);
  assert.match(full, /id="approval-save-defaults"[^>]*>保存为默认<\/button>/);
  assert.match(full, /id="issue-cost-estimate"/);
  assert.match(full, /id="approval-cost-estimate"/);
  assert.match(full, /id="approval-note"/);
  assert.match(full, /name="budgetCents"[^>]*max="1000"/);
  assert.match(bare, /7 天试用 · 默认/);
  assert.doesNotMatch(bare, /7 天试用 · 大陆|role="tablist"|applications-metric/);
  assert.match(bare, /max="100000" value="500"/, "the request default follows the gateway while keeping the 100,000 cap");
});

test("The admin page's policy allows its own icon, and its files are served with their types", async (t) => {
  const store = openInviteStore(":memory:"), auth = openAdminAuth(":memory:");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); auth.close(); store.close(); });
  const origin = "http://127.0.0.1:" + server.address().port;
  server.on("request", createInviteGateway({ store, upstreamKey: "fixture", admin: { auth, publicAddress: origin + "/v1" } }));
  const page = await fetch(origin + "/v1/admin");
  const policy = page.headers.get("content-security-policy");
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /script-src 'self'/);
  assert.match(policy, /style-src 'self'/);
  assert.match(policy, /img-src 'self'/);
  assert.match(await page.text(), /href="\/v1\/admin\/assets\/favicon\.svg"/);
  for (const [file, type] of [["app.mjs", "text/javascript"], ["styles.css", "text/css"], ["favicon.svg", "image/svg+xml"]]) {
    const response = await fetch(origin + "/v1/admin/assets/" + file);
    assert.equal(response.status, 200, file);
    assert.match(response.headers.get("content-type"), new RegExp("^" + type.replace("+", "\\+")), file);
    assert.ok((await response.text()).length > 100, file);
  }
  assert.equal((await fetch(origin + "/v1/admin/assets/../invite-admin.mjs")).status, 404);
  assert.equal((await fetch(origin + "/v1/admin/assets/page.mjs")).status, 404);
});
