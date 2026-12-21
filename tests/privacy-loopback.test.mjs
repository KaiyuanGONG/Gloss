import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePrivacyRequest, isAllowedInPrivacyMode } from "../electron/privacy-guard.mjs";
import { isLocalUrl, isLoopbackUrl, resolveRoles } from "../src/lib/providers.mjs";

test("provider policy accepts only literal HTTP(S) loopback while Electron also permits literal loopback WS(S)", () => {
  const yes = ["http://localhost", "HTTPS://LOCALHOST:443/v1", "http://127.0.0.1:11434/v1",
    "https://[::1]:8080/a?b=c", "http://localhost#here"];
  const wsLoopback = ["ws://localhost", "wss://[::1]", "ws://127.0.0.1:3210/ws"];
  const no = [null, undefined, {}, "", "localhost", "//localhost", "https://", "ftp://localhost",
    "ws://192.168.0.1:3210/ws", "ws://127.1:3210/ws", "wss://127.evil.com/ws",
    "http://127.evil.com", "http://localhost.evil", "https://localhost.",
    "https://127.0.0.1.nip.io", "http://127.0.0.1@evil.com", "http://user@localhost", "https://[::]",
    "http://[::ffff:127.0.0.1]", "https://[fe80::1]", "http://[0:0:0:0:0:0:0:1]", "https://127.0.0.2",
    "http://0.0.0.0", "http://127.1", "http://0x7f000001", "http://2130706433", "http://0177.0.0.1",
    "http://%6cocalhost", "http://localhost:65536", "http://192.168.0.1", "https://10.1.1.2",
    "http://172.16.0.1", "http://172.31.255.254", "http://169.254.1.2", "file://other-pc/share"];
  for (const [cases, expected] of [[yes, true], [no, false]]) {
    for (const url of cases) {
      assert.equal(isLoopbackUrl(url), expected, String(url));
      assert.equal(isAllowedInPrivacyMode(url), expected, String(url));
      assert.equal(evaluatePrivacyRequest(url, true).cancel, !expected, String(url));
      assert.equal(evaluatePrivacyRequest(url, false).cancel, false);
    }
  }
  for (const url of wsLoopback) {
    assert.equal(isLoopbackUrl(url), false, String(url));
    assert.equal(isAllowedInPrivacyMode(url), true, String(url));
    assert.equal(evaluatePrivacyRequest(url, true).cancel, false, String(url));
  }
});

test("normal mode still accepts LAN providers, strict privacy skips them even for explicit roles", () => {
  for (const host of ["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.1", "127.0.0.2"]) {
    const baseUrl = "http://" + host + ":11434";
    assert.ok(isLocalUrl(baseUrl));
    const lan = { id: "lan", kind: "local", baseUrl, defaults: { chat: "test" } };
    const local = { ...lan, id: "loop", baseUrl: "http://[::1]" };
    const settings = { providers: [lan, local], roles: { answer: "lan::test" } };
    assert.equal(resolveRoles(settings).answer.provider, lan);
    assert.equal(resolveRoles({ ...settings, privacy: true }).answer.provider, local);
    assert.equal(resolveRoles({ providers: [lan], privacy: true }).answer, null);
  }
  for (const host of ["172.15.255.255", "172.32.0.1", "127.evil.com"]) assert.ok(!isLocalUrl("http://" + host));
});
