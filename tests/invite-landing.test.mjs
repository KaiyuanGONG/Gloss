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

async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

function packageDirectory(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-windows-invite-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function downloadWindows(address, code) {
  return fetch(address + "/v1/download/windows", {
    method: "POST", body: new URLSearchParams({ code }),
  });
}

test("The gateway root redirects to the invite page", async (t) => {
  const app = express();
  attachInviteLanding(app);
  const address = await listen(t, app);
  const response = await fetch(address + "/", { redirect: "manual" });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/v1");
  assert.equal((await fetch(address + "/")).url, address + "/v1");
  assert.equal((await fetch(address + "/", { method: "POST" })).status, 404);
});

test("Opening or previewing an invitation serves instructions without sending its code or redeeming it", async (t) => {
  const app = express();
  app.enable("strict routing");
  const requests = [];
  app.use((req, _res, next) => { requests.push([req.method, req.originalUrl]); next(); });
  attachInviteLanding(app);
  const address = await listen(t, app);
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
    assert.match(page, /首次启动引导第 2 步，或在「设置 → AI 服务 → 添加服务 → 使用邀请码」粘贴同一条邀请链接/);
    assert.match(page, /共用 7 天有效期和试用额度/);
    assert.match(page, /<h2[^>]*>邀请页快速参会<\/h2>/);
    assert.match(page, /<h2[^>]*>Windows 桌面加强版<\/h2>/);
    assert.match(page, /<h2[^>]*>本机完整版（自部署）<\/h2>/);
    assert.match(page, /<h2[^>]*>macOS 桌面版 · 规划中<\/h2>/);
    assert.match(page, /源码待公开/);
    assert.doesNotMatch(page, /github\.com|打开全功能在线网页版/);
    assert.match(page, /请向邀请方索取 Windows 客户端/);
    assert.doesNotMatch(page, /下载 Windows 桌面加强版/);
    assert.ok(!page.includes('action="/v1/download/windows"'));
    assert.ok(!page.includes(invite));
    const policy = response.headers.get("content-security-policy");
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /form-action 'none'/);
    assert.match(page, /id="start">开始会议/);
    assert.match(page, /id="meeting-title">实时会议/);
    assert.match(page, /value="auto">自动识别（多语种）/);
    assert.match(page, /id="record-hint"[^>]*>会议记录暂存在当前浏览器，结束后可导出/);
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
  const dir = packageDirectory(t);
  const windowsZip = path.join(dir, "build-17.zip");
  const contents = Buffer.from([0x50, 0x4b, 5, 6, ...Array(18).fill(0)]);
  writeFileSync(windowsZip, contents);
  let now = Date.now();
  const store = openInviteStore(":memory:", { now: () => now });
  t.after(() => store.close());
  const app = createInviteGateway({ store, upstreamKey: "test", windowsZip, webappUrl: "https://meet.example.org/app/" });
  const address = await listen(t, app);
  const download = (code) => downloadWindows(address, code);
  const { code } = store.issue();
  const landing = await fetch(address + "/v1#invite=" + code);
  const page = await landing.text();
  assert.match(page, /下载 Windows 桌面加强版/);
  assert.match(page, /<h2[^>]*>在线网页版（PWA）<\/h2>/);
  assert.match(page, /id="open-webapp"[^>]*href="https:\/\/meet\.example\.org\/app\/" rel="noreferrer"><strong>打开全功能在线网页版（推荐）/);
  assert.match(page, /解压 ZIP.*Gloss\.exe/);
  assert.match(page, /试用包未签名.*SmartScreen/);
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

for (const { filename, includeZip } of [
  { filename: "Gloss Setup 1.1.1.exe", includeZip: true },
  { filename: "Gloss-1.1.1-portable.exe", includeZip: false },
]) {
  test(`An invitation downloads ${filename}${includeZip ? " ahead of the legacy ZIP" : " with only EXE configured"}`, async (t) => {
    const dir = packageDirectory(t);
    const windowsExe = path.join(dir, filename);
    const contents = Buffer.from([0x4d, 0x5a, 0, 1]);
    writeFileSync(windowsExe, contents);
    const windowsZip = includeZip ? path.join(dir, "build-17.zip") : undefined;
    if (windowsZip) writeFileSync(windowsZip, Buffer.from([0x50, 0x4b, 5, 6, ...Array(18).fill(0)]));
    const store = openInviteStore(":memory:");
    t.after(() => store.close());
    const app = createInviteGateway({ store, upstreamKey: "test", windowsExe, windowsZip });
    const address = await listen(t, app);

    const landing = await fetch(address + "/v1");
    const page = await landing.text();
    assert.match(landing.headers.get("content-security-policy"), /form-action 'self'/);
    assert.match(page, /method="post" action="\/v1\/download\/windows"/);
    assert.match(page, /下载 \.exe 后双击运行/);
    assert.match(page, /试用包未签名.*SmartScreen/);
    assert.match(page, /更多信息 → 仍要运行/);
    assert.doesNotMatch(page, /解压 ZIP/);

    assert.equal((await downloadWindows(address, "bad")).status, 400);
    const { code } = store.issue();
    const exe = await downloadWindows(address, code);
    assert.equal(exe.status, 200);
    assert.equal(exe.headers.get("content-disposition"), `attachment; filename="${filename}"`);
    assert.equal(exe.headers.get("cache-control"), "no-store");
    assert.equal(exe.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await exe.arrayBuffer()), contents);
  });
}

test("Enabling GitHub on the gateway exposes the self-hosting link", async (t) => {
  const store = openInviteStore(":memory:");
  t.after(() => store.close());
  const app = createInviteGateway({ store, upstreamKey: "test", showGitHub: true });
  const address = await listen(t, app);
  const page = await (await fetch(address + "/v1")).text();
  assert.match(page, /<h2[^>]*>开源本机完整版（自部署）<\/h2>/);
  assert.match(page, /href="https:\/\/github\.com\/KaiyuanGONG\/Gloss"/);
  assert.doesNotMatch(page, /源码待公开/);
});

test("The selected download configuration must point to a file of the matching type", (t) => {
  const dir = packageDirectory(t);
  const windowsZip = path.join(dir, "build-17.zip");
  writeFileSync(windowsZip, Buffer.from([0x50, 0x4b, 5, 6, ...Array(18).fill(0)]));
  assert.throws(() => attachInviteLanding(express(), { windowsExe: windowsZip, windowsZip }), /GLOSS_INVITE_WINDOWS_EXE/);
  assert.throws(() => attachInviteLanding(express(), { windowsExe: path.join(dir, "missing.exe"), windowsZip }), /GLOSS_INVITE_WINDOWS_EXE/);
  assert.throws(() => attachInviteLanding(express(), { windowsZip: path.join(dir, "missing.zip") }), /GLOSS_INVITE_WINDOWS_ZIP/);
});
