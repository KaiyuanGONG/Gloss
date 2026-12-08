import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("Disconnecting the browser aborts the upstream model; HTTP errors are explicit SSE errors", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-api-test-"));
  process.env.GLOSS_DATA_DIR = dir;
  process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
  // Independent of this computer's .env: upstream calls are mocked below.
  process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";
  const { createApp } = await import("../server/app.mjs");
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const local = `http://127.0.0.1:${server.address().port}`;
  const nativeFetch = globalThis.fetch;
  let fail = false,
    abortSeen;
  const aborted = new Promise((resolve) => {
    abortSeen = resolve;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (!String(url).startsWith("https://openrouter.ai/"))
      return nativeFetch(url, options);
    if (fail)
      return Response.json(
        { error: { message: "test quota" } },
        { status: 402 },
      );
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"choices":[{"delta":{"content":"部分翻译"}}]}\n\n',
            ),
          );
          options.signal.addEventListener(
            "abort",
            () => {
              controller.error(new DOMException("Aborted", "AbortError"));
              abortSeen(true);
            },
            { once: true },
          );
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  try {
    const controller = new AbortController();
    const response = await nativeFetch(`${local}/api/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "cancel this request" }),
      signal: controller.signal,
    });
    const reader = response.body.getReader();
    assert.ok((await reader.read()).value.length > 0);
    controller.abort();
    await reader.cancel().catch(() => {});
    assert.equal(
      await Promise.race([
        aborted,
        new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
      ]),
      true,
    );
    fail = true;
    const errorResponse = await nativeFetch(`${local}/api/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "quota error request" }),
    });
    const data = await errorResponse.text();
    assert.match(data, /"type":"error"/);
    assert.match(data, /OpenRouter 拒绝了这次请求（402）/);
    assert.doesNotMatch(data, /"type":"done"/);
    const conf = await (await nativeFetch(`${local}/api/config`)).json();
    assert.equal(conf.resolved.stt.model, "nvidia/parakeet-tdt-0.6b-v3");
    assert.equal(JSON.stringify(conf).includes("sk-or-"), false);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep))
      rmSync(dir, { recursive: true });
  }
});

test("server/index.mjs exits non-zero without printing ready when its port is already occupied", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-bind-fail-"));
  const blocker = createTcpServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", resolve);
  });
  const { port } = blocker.address();
  const entry = fileURLToPath(new URL("../server/index.mjs", import.meta.url));
  try {
    const child = spawn(process.execPath, [entry], {
      env: { ...process.env, PORT: String(port), GLOSS_DATA_DIR: dir, GLOSS_LIBRARY_DIR: path.join(dir, "library") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const [code, signal] = await new Promise((resolve) => child.once("close", (c, s) => resolve([c, s])));
    assert.equal(signal, null);
    assert.equal(code, 1);
    assert.doesNotMatch(stdout, /Gloss is ready/);
    assert.match(stderr, /EADDRINUSE/);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
