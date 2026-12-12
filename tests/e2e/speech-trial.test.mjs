import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { cleanup, launchBrowser, speechWav } from "./helpers.mjs";
import { startInvitePwa, connectInvitePwa, webappUrl } from "./invite-pwa.mjs";
import { listenSafe } from "../fixtures/loopback.mjs";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { createWsConnection } from "../../server/invite-realtime.mjs";

const browser = await launchBrowser(speechWav());
test.after(cleanup);

test("A direct English invitation in the built PWA opens a metered socket and refines the visible draft in place", {
  skip: !browser && "No browser available", timeout: 45_000,
}, async t => {
  const pwa = await startInvitePwa(t);
  const store = openInviteStore(":memory:");
  const grant = store.issue("speech test", "direct", { limits: { requests: 100, speechMinutes: 10, answers: 10 } });
  const finalReady = Promise.withResolvers();
  const sessions = [], frames = [], batches = [], errors = [];
  let beta, liveSocket;
  const upstream = createServer();
  upstream.on("upgrade", (req, socket, head) => {
    beta = req.headers["openai-beta"];
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
      "Sec-WebSocket-Accept: " + accept, "", ""].join("\r\n"));
    const peer = liveSocket = createWsConnection(socket, { maskOutbound: false, expectMasked: true, head });
    const send = msg => peer.sendText(JSON.stringify(msg));
    let turn = 1, bytes = 0;
    peer.onMessage(raw => {
      const event = JSON.parse(String(raw));
      const item_id = "turn-" + turn;
      if (event.type === "session.update") {
        sessions.push(event.session);
        send({ type: "session.updated", session: event.session });
      } else if (event.type === "input_audio_buffer.append") {
        bytes += Buffer.byteLength(event.audio, "base64");
        frames.push(bytes);
        if (frames.length === 2) send({ type: "conversation.item.input_audio_transcription.delta", item_id, delta: "We have fifteen" });
      } else if (event.type === "input_audio_buffer.commit") {
        send({ type: "input_audio_buffer.committed", item_id });
        send({ type: "conversation.item.input_audio_transcription.completed", item_id,
          transcript: turn === 1 ? "We have fifteen slots." : "Next topic.", usage: { seconds: Math.ceil(bytes / 48000) } });
        turn++;
        bytes = 0;
      }
    });
  });
  await listenSafe(upstream);
  const gateway = await listenSafe(createInviteGateway({
    store, webappUrl, webOrigins: pwa, upstreamKey: "test",
    upstreams: { openai: { key: "test" } },
    directModels: { chat: "openai::gpt-5.4-mini", vision: "openai::gpt-5.4-mini", stt: "openai::gpt-transcribe" },
    realtime: { upstreamWsUrl: "ws://127.0.0.1:" + upstream.address().port + "/v1/realtime?intent=transcription" },
    upstreamFetch: async (url, init) => {
      if (String(url).endsWith("/audio/transcriptions")) {
        const n = batches.push(init.body.get("model"));
        await finalReady.promise;
        return Response.json({ text: n === 1 ? "We have 15 slots." : "Next topic." });
      }
      return new Response('data: {"choices":[{"delta":{"content":"我们有十五个名额。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
    },
  }));
  const context = await browser.newContext({ locale: "zh-CN", permissions: ["microphone"] });
  t.after(async () => {
    finalReady.resolve();
    await context.close();
    liveSocket?.destroy();
    for (const server of [gateway, upstream]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    store.close();
  });
  await connectInvitePwa(context, "http://127.0.0.1:" + gateway.address().port, pwa);
  await context.addInitScript(() => localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" })));
  const page = await context.newPage();
  page.on("pageerror", err => errors.push(err.message));
  await page.goto(pwa + "/#invite=" + grant.code, { waitUntil: "networkidle" });
  const header = page.locator("header");
  await header.getByRole("button", { name: "开始聆听" }).click();
  const draft = page.locator("[data-caption-status=partial]").filter({ hasText: "We have fifteen" }).first();
  await draft.waitFor({ timeout: 15_000 });
  const id = await draft.getAttribute("data-utterance");
  assert.ok(id);
  assert.equal(sessions.length, 1);
  assert.equal(beta, undefined);
  assert.equal(sessions[0].audio.input.transcription.model, "gpt-live-transcribe");
  assert.deepEqual(sessions[0].audio.input.transcription.languages, ["en"]);
  finalReady.resolve();
  const row = page.locator('[data-utterance="' + id + '"][data-caption-status=final]').filter({ hasText: "We have 15 slots." });
  await row.waitFor({ timeout: 12_000 });
  assert.equal(batches[0], "gpt-transcribe");
  assert.equal(await page.locator("[data-utterance]").filter({ hasText: "We have" }).count(), 1);
  assert.equal(await page.locator("[data-status-governor]").count(), 0);
  assert.deepEqual(errors, []);
  await header.getByRole("button", { name: "暂停聆听" }).click();
});
