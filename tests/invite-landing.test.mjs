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

test("Opening or previewing root and legacy invitations serves the same page directly", async (t) => {
  const app = express();
  app.enable("strict routing");
  const requests = [];
  app.use((req, _res, next) => { requests.push([req.method, req.originalUrl]); next(); });
  attachInviteLanding(app);
  const address = await listen(t, app);
  const invite = "glinv_" + "a".repeat(32);
  let firstPage;
  for (const path of ["/", "/v1", "/v1/"]) {
    const url = address + path + "#invite=" + invite;
    const preview = await fetch(url, { method: "HEAD" });
    assert.equal(preview.status, 200);
    assert.equal(await preview.text(), "");
    const response = await fetch(url, { redirect: "manual" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html; charset=utf-8/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const page = await response.text();
    firstPage ??= page;
    assert.equal(page, firstPage);
    assert.equal(response.headers.get("location"), null);
    assert.doesNotMatch(page, /github\.com|id="(?:open-webapp|download|apply-trial|meeting|start)"/);
    assert.doesNotMatch(page, /\sstyle\s*=|<script(?![^>]*\bsrc=)|rel="manifest"/i);
    assert.ok(!page.includes(invite));
    const directives = response.headers.get("content-security-policy").split(";").map(directive => directive.trim());
    for (const expected of [
      "default-src 'none'", "img-src 'self' data:", "style-src 'self'", "script-src 'self'",
      "connect-src 'self'", "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
    ]) assert.ok(directives.includes(expected), expected);
    assert.doesNotMatch(directives.join(";"), /unsafe-|worker-src|manifest-src/);
    assert.match(page, /src="\/invite-assets\/app\.mjs"/);
    assert.match(response.headers.get("permissions-policy"), /microphone=\(\)/);
    assert.match(response.headers.get("permissions-policy"), /camera=\(\)/);
    assert.match(response.headers.get("permissions-policy"), /display-capture=\(\)/);
  }
  assert.deepEqual(requests, [["HEAD", "/"], ["GET", "/"], ["HEAD", "/v1"], ["GET", "/v1"], ["HEAD", "/v1/"], ["GET", "/v1/"]]);
  assert.equal((await fetch(address + "/", { method: "POST" })).status, 404);
  assert.equal((await fetch(address + "/v1/download/windows", { method: "POST" })).status, 404);
});

test("The distribution page serves only its public assets and retires the old meeting shell", async (t) => {
  const app = express();
  attachInviteLanding(app);
  const address = await listen(t, app);
  for (const [file, type] of [["app.mjs", /javascript/], ["styles.css", /css/], ["favicon.svg", /svg/]]) {
    const canonical = await fetch(address + "/invite-assets/" + file);
    const legacy = await fetch(address + "/v1/web/" + file);
    assert.equal(canonical.status, 200, file);
    assert.equal(legacy.status, 200, file);
    assert.match(canonical.headers.get("content-type"), type);
    assert.equal(canonical.headers.get("x-content-type-options"), "nosniff");
    const body = await canonical.text();
    assert.ok(body.length > 0);
    assert.equal(await legacy.text(), body);
  }
  for (const retired of [
    "/v1/manifest.webmanifest", "/v1/web/asr-preview/draft-worker.js", "/v1/web/pcm-worklet.js",
    "/v1/web/capture.mjs", "/v1/web/meeting.mjs", "/v1/web/photo.mjs", "/invite-assets/invite-store.mjs",
  ]) {
    assert.equal((await fetch(address + retired)).status, 404, retired);
  }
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
  const landing = await fetch(address + "/#invite=" + code);
  const page = await landing.text();
  assert.match(page, /id="open-webapp"[^>]*href="https:\/\/meet\.example\.org\/app\/"/);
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
  { filename: "Gloss Setup 1.1.2.exe", includeZip: true },
  { filename: "Gloss-1.1.2-portable.exe", includeZip: false },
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

    const landing = await fetch(address + "/");
    const page = await landing.text();
    assert.match(landing.headers.get("content-security-policy"), /form-action 'self'/);
    assert.match(page, /method="post" action="\/v1\/download\/windows"/);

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

test("Configured author links appear on the distribution page", async (t) => {
  const dir = packageDirectory(t);
  const windowsExe = path.join(dir, "Gloss Setup 1.1.2.exe");
  writeFileSync(windowsExe, Buffer.from([0x4d, 0x5a, 0, 1]));
  const store = openInviteStore(":memory:");
  t.after(() => store.close());
  const app = createInviteGateway({
    store, upstreamKey: "test", windowsExe, showGitHub: true,
    douyinUrl: "https://www.douyin.com/user/author",
    xiaohongshuUrl: "https://xhslink.cn/o/author",
    contactEmail: "help@example.test",
  });
  const address = await listen(t, app);
  const page = await (await fetch(address + "/")).text();
  assert.match(page, /href="https:\/\/github\.com\/KaiyuanGONG\/Gloss"/);
  assert.match(page, /id="download-public"[^>]*href="https:\/\/github\.com\/KaiyuanGONG\/Gloss\/releases\/latest\/download\/Gloss\.Setup\.1\.1\.2\.exe"/);
  assert.match(page, /id="download-portable"[^>]*href="https:\/\/github\.com\/KaiyuanGONG\/Gloss\/releases\/latest\/download\/Gloss-1\.1\.2-portable\.exe"/);
  assert.match(page, /href="https:\/\/www\.douyin\.com\/user\/author"/);
  assert.match(page, /href="https:\/\/xhslink\.cn\/o\/author"/);
  assert.match(page, /href="mailto:help@example\.test"/);
});

test("The selected download configuration must point to a file of the matching type", (t) => {
  const dir = packageDirectory(t);
  const windowsZip = path.join(dir, "build-17.zip");
  writeFileSync(windowsZip, Buffer.from([0x50, 0x4b, 5, 6, ...Array(18).fill(0)]));
  assert.throws(() => attachInviteLanding(express(), { windowsExe: windowsZip, windowsZip }), /GLOSS_INVITE_WINDOWS_EXE/);
  assert.throws(() => attachInviteLanding(express(), { windowsExe: path.join(dir, "missing.exe"), windowsZip }), /GLOSS_INVITE_WINDOWS_EXE/);
  assert.throws(() => attachInviteLanding(express(), { windowsZip: path.join(dir, "missing.zip") }), /GLOSS_INVITE_WINDOWS_ZIP/);
});
