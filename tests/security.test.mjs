// The local server answers only pages it served itself: not other sites, and
// not other domain names pointed at 127.0.0.1 (DNS rebinding).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-security-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
const { createApp } = await import("../server/app.mjs");
const server = await new Promise((resolve) => {
  const s = createApp().listen(0, "127.0.0.1", () => resolve(s));
});
const port = server.address().port;
test.after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A raw request, so Host and the browser headers can be set freely. */
function request(method, url, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: url, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
      },
    );
    req.on("error", reject);
    if (body !== undefined) {
      req.setHeader("content-type", "application/json");
      req.end(JSON.stringify(body));
    } else req.end();
  });
}

test("The app's own pages, scripts and the desktop app get through", async () => {
  assert.equal((await request("GET", "/api/health")).status, 200, "no browser headers: scripts, the desktop app");
  assert.equal((await request("GET", "/api/health", { host: `localhost:${port}` })).status, 200);
  assert.equal((await request("GET", "/api/config", { "sec-fetch-site": "same-origin" })).status, 200);
  assert.equal((await request("GET", "/api/config", { "sec-fetch-site": "none" })).status, 200, "typed into the address bar");
  const same = await request(
    "PUT",
    "/api/config",
    { origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" },
    { translateModel: "google/gemini-2.5-flash-lite" },
  );
  assert.equal(same.status, 200, JSON.stringify(same.body));
});

test("Another domain name pointed at this computer is refused (DNS rebinding)", async () => {
  for (const host of [`evil.example:${port}`, `127.0.0.1.nip.io:${port}`, "evil.example"]) {
    const read = await request("GET", "/api/meetings", { host });
    assert.equal(read.status, 403, host);
    assert.match(read.body.error, /只接受本机 Gloss 页面的请求/);
  }
  const write = await request(
    "PUT",
    "/api/config",
    { host: `evil.example:${port}`, origin: `http://evil.example:${port}` },
    { openrouterBaseUrl: "https://evil.example/v1" },
  );
  assert.equal(write.status, 403);
  const config = await request("GET", "/api/config");
  assert.notEqual(config.body.openrouterBaseUrl, "https://evil.example/v1", "the address was not changed");
});

test("Requests sent by other sites are refused", async () => {
  const cases = [
    { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    { origin: "https://evil.example" },
    { "sec-fetch-site": "cross-site" },
    { origin: "http://localhost:5173", "sec-fetch-site": "same-site" },
    { origin: "null" },
  ];
  for (const headers of cases) {
    const res = await request("POST", "/api/meetings", headers, {});
    assert.equal(res.status, 403, JSON.stringify(headers));
  }
});

test("The refusal is in English for the English interface", async () => {
  const res = await request("GET", "/api/health", { host: "evil.example", "x-gloss-lang": "en" });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "Only Gloss pages on this computer may use this server.");
});
