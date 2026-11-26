import test from "node:test";
import assert from "node:assert/strict";
import { api, streamRequest } from "../src/lib/ai.ts";

test("A first launch with no saved meeting accepts JSON null", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json(null));
  assert.equal(await api("/api/session"), null);
});
test("API errors retain their actionable error message", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "余额不足" }, { status: 402 }),
  );
  await assert.rejects(api("/api/session"), /余额不足/);
});
test("A disconnected or errored SSE stream cannot be marked completed", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response('data: {"type":"delta","delta":"一半"}\n\n'),
  );
  const packets = [];
  await assert.rejects(
    streamRequest(
      "/api/translate",
      {},
      (p) => packets.push(p),
      new AbortController().signal,
    ),
    /连接中断/,
  );
  assert.equal(packets[0].delta, "一半");
});
