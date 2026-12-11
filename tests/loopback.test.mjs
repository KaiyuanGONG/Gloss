import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { freePort, isSafePort, listenSafe } from "./fixtures/loopback.mjs";

test("the Windows dynamic range excludes Fetch and WebSocket's blocked ports", () => {
  const blocked = [1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000,
    6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080];
  for (let port = 1024; port <= 15000; port++) assert.equal(isSafePort(port), !blocked.includes(port));
  for (const invalid of [-1, 0, 1023, NaN, 65536]) assert.equal(isSafePort(invalid), false);
});

test("reselecting a blocked port retains the app's original HTTP server and upgrade hooks", async t => {
  const server = createServer((_, res) => res.end("ready"));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const listen = t.mock.method(server, "listen");
  t.mock.method(server, "address", () => ({ port: 6679 }), { times: 1 });
  const upgrade = () => {};
  const app = {
    listen(...args) {
      server.on("upgrade", upgrade);
      return server.listen(...args);
    },
  };
  assert.equal(await listenSafe(app), server);
  assert.deepEqual(server.listeners("upgrade"), [upgrade]);
  assert.ok(listen.mock.callCount() >= 2);
  const { port } = server.address();
  assert.ok(isSafePort(port));
  const response = await fetch("http://127.0.0.1:" + port);
  assert.equal(await response.text(), "ready");
  assert.ok(isSafePort(await freePort()));
});
