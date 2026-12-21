import assert from "node:assert/strict";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { createServer, get } from "node:https";
import test from "node:test";
import { generateCompanionTls } from "../server/companion-tls.mjs";

test("the companion issues a fresh seven-day server leaf for exactly the selected IPv4", async () => {
  const ip = "192.168.10.23";
  const first = await generateCompanionTls(ip);
  const leaf = new X509Certificate(first.cert);
  assert.equal(leaf.checkIP(ip), ip);
  assert.equal(leaf.checkIP("192.168.10.24"), undefined);
  assert.equal(leaf.subjectAltName, "IP Address:" + ip);
  assert.equal(leaf.ca, false);
  assert.deepEqual(leaf.keyUsage, ["1.3.6.1.5.5.7.3.1"]); // TLS server authentication
  assert.ok(leaf.verify(leaf.publicKey));
  assert.ok(leaf.checkPrivateKey(createPrivateKey(first.key)));
  assert.equal(leaf.fingerprint256, first.fingerprint);
  assert.ok(leaf.validFromDate <= new Date() && leaf.validToDate > new Date());
  assert.equal(leaf.validToDate.getTime() - leaf.validFromDate.getTime(), 7 * 86_400_000);

  const next = await generateCompanionTls(ip);
  assert.notEqual(first.fingerprint, next.fingerprint);
  assert.ok(!leaf.checkPrivateKey(createPrivateKey(next.key)));
});

test("a real HTTPS client verifies the self-signed leaf and the IP SAN", async (t) => {
  const host = "127.0.0.1";
  const { key, cert, fingerprint } = await generateCompanionTls(host);
  const server = createServer({ key, cert }, (_, res) => res.end("ok"));
  server.listen(0, host);
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const request = get({ host, port: server.address().port, ca: cert, agent: false, rejectUnauthorized: true });
  const [response] = await once(request, "response");
  assert.equal(response.socket.authorized, true);
  const peer = response.socket.getPeerX509Certificate();
  assert.equal(peer.fingerprint256, fingerprint);
  assert.equal(peer.checkIP(host), host);
  let body = "";
  for await (const chunk of response) body += chunk;
  assert.equal(body, "ok");
});

test("the certificate generator rejects malformed addresses, hostnames and IPv6", async () => {
  for (const address of ["", "localhost", "::1", "127.0.0.256", "10.0.0.1:443", "127.1", "1.2.3.4\n"]) {
    await assert.rejects(generateCompanionTls(address), TypeError);
  }
});
