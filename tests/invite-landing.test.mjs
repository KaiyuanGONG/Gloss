import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import express from "express";
import { attachInviteLanding } from "../server/invite-landing.mjs";
import { openInviteStore, INVITE_MS } from "../server/invite-store.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";

test("Opening or previewing an invitation serves instructions without sending its code or redeeming it", async (t) => {
  const app = express();
  app.enable("strict routing");
  const requests = [];
  app.use((req, _res, next) => { requests.push([req.method, req.originalUrl]); next(); });
  attachInviteLanding(app);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = "http://127.0.0.1:" + server.address().port;
  const invite = "glinv_" + "a".repeat(32);
  for (const path of ["/v1", "/v1/"]) {
    const url = address + path + "#invite=" + invite;
    const preview = await fetch(url, { method: "HEAD" });
    assert.equal(preview.status, 200);
    assert.equal(await preview.text(), "");
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html; charset=utf-8/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const page = await response.text();
    assert.match(page, /设置 → AI 服务 → 使用邀请码/);
    assert.match(page, /使用邀请码/);
    assert.match(page, /共用 7 天有效期和试用额度/);
    assert.match(page, /快速试用/);
    assert.match(page, /使用完整版/);
    assert.match(page, /disabled>打开完整 WebApp · 待开放/);
    assert.match(page, /请向邀请方索取 Windows 客户端/);
    assert.doesNotMatch(page, /下载 Windows 版/);
    assert.ok(!page.includes('action="/v1/download/windows"'));
    assert.ok(!page.includes(invite));
    const policy = response.headers.get("content-security-policy");
    assert.match(policy, /default-src 'none'/);
    assert.match(page, /id="start">开始会议/);
    assert.match(page, /type="module" src="\/v1\/web\/app\.mjs"/);
    assert.match(policy, /connect-src 'self'/);
    assert.match(policy, /script-src 'self'/);
    assert.match(response.headers.get("permissions-policy"), /display-capture=\(\)/);
  }
  assert.deepEqual(requests, [["HEAD", "/v1"], ["GET", "/v1"], ["HEAD", "/v1/"], ["GET", "/v1/"]]);
  assert.equal((await fetch(address + "/v1/download/windows", { method: "POST" })).status, 404);
  for (const name of ["app.mjs", "identity.mjs", "capture.mjs", "meeting.mjs", "invite-model-errors.mjs", "audio-segmenter.mjs", "pcm-worklet.js", "stream-events.mjs", "styles.css"]) {
    const asset = await fetch(address + "/v1/web/" + name);
    assert.equal(asset.status, 200, name);
    assert.match(asset.headers.get("content-type"), name.endsWith(".css") ? /css/ : /javascript/);
  }
  assert.equal((await fetch(address + "/v1/web/invite-store.mjs")).status, 404);
});

test("Only a valid invitation downloads the configured Windows archive, without starting or extending its trial", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-windows-invite-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const windowsZip = path.join(dir, "build-17.zip");
  const contents = Buffer.from([0x50, 0x4b, 5, 6, ...Array(18).fill(0)]);
  writeFileSync(windowsZip, contents);
  let now = Date.now();
  const store = openInviteStore(":memory:", { now: () => now });
  t.after(() => store.close());
  const app = createInviteGateway({ store, upstreamKey: "test", windowsZip, webappUrl: "https://meet.example.org/app/" });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = "http://127.0.0.1:" + server.address().port;
  const download = (code) => fetch(address + "/v1/download/windows", {
    method: "POST", body: new URLSearchParams({ code }),
  });
  const { code } = store.issue();
  const landing = await fetch(address + "/v1#invite=" + code);
  const page = await landing.text();
  assert.match(page, /下载 Windows 版/);
  assert.match(page, /href="https:\/\/meet\.example\.org\/app\/" rel="noreferrer">打开完整 WebApp/);
  assert.match(page, /method="post" action="\/v1\/download\/windows"/);
  assert.match(landing.headers.get("content-security-policy"), /form-action 'self'/);
  assert.equal((await fetch(address + "/v1/download/windows")).status, 404);
  assert.equal((await download("bad")).status, 400);
  assert.equal((await download("glinv_" + "0".repeat(32))).status, 404);
  const revoked = store.issue();
  store.revoke(revoked.id);
  assert.equal((await download(revoked.code)).status, 403);
  const zip = await download(code);
  assert.equal(zip.status, 200);
  assert.equal(zip.headers.get("content-disposition"), 'attachment; filename="Gloss-Windows-x64.zip"');
  assert.equal(zip.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await zip.arrayBuffer()), contents);
  now += INVITE_MS * 2;
  const token = "gls_" + "a".repeat(64);
  const deadline = now + INVITE_MS;
  assert.equal(store.redeem(code, token), new Date(deadline).toISOString());
  now = deadline - 1;
  assert.equal((await download(code)).status, 200);
  now = deadline;
  assert.equal((await download(code)).status, 403);
});
