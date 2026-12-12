import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { OpenAiLiveEngine } from "../src/lib/speech/engines/openai-live.mjs";

class MockSocket extends EventTarget {
  readyState = 0;
  sent = [];
  send(data) { this.sent.push(JSON.parse(data).type); }
  open() { this.readyState = 1; this.dispatchEvent(new Event("open")); }
  close(code = 1000) { this.readyState = 3; this.dispatchEvent(Object.assign(new Event("close"), { code })); }
  receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
}

async function live(t) {
  const sockets = [], events = [];
  let reconnect;
  const engine = new OpenAiLiveEngine({
    preRollMs: 0, postRollMs: 0,
    createWebSocket: () => {
      const ws = new MockSocket();
      sockets.push(ws);
      return ws;
    },
    setTimeout: fn => { reconnect = fn; return 1; }, clearTimeout() {},
  });
  t.after(() => engine.stop("error"));
  const ready = engine.start({
    meetingId: "test", channel: "mic", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" },
  }, event => events.push(event));
  await tick();
  sockets[0].open();
  await ready;
  return {
    events,
    get socket() { return sockets.at(-1); },
    turn(at, withAudio) {
      engine.gate({ type: "speech-start", channel: "mic", at });
      if (withAudio) engine.push({ channel: "mic", at, samples: new Int16Array(320).fill(100), sampleRate: 16_000 });
      engine.gate({ type: "speech-end", channel: "mic", at: at + 20, reason: "pause" });
    },
    async reconnect() {
      const ready = reconnect();
      await tick();
      sockets.at(-1).open();
      await ready;
    },
  };
}

test("empty live turns do not claim a later item's commit, partial, final or usage", async t => {
  const mic = await live(t);
  mic.turn(0, false);
  mic.turn(400, true);
  mic.turn(800, false);
  mic.turn(1200, true);
  assert.equal(mic.socket.sent.filter(type => type === "input_audio_buffer.commit").length, 2);
  for (const item_id of ["first", "second"]) {
    mic.socket.receive({ type: "input_audio_buffer.committed", item_id });
    mic.socket.receive({ type: "conversation.item.input_audio_transcription.delta", item_id, delta: item_id });
  }
  for (const item_id of ["second", "first"]) {
    mic.socket.receive({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: item_id });
  }
  const rows = type => mic.events.filter(event => event.type === type).map(e => [e.text, e.segmentId, e.span.start]);
  const expected = [["first", "test:mic:2", 400], ["second", "test:mic:4", 1200]];
  assert.deepEqual(rows("partial"), expected);
  assert.deepEqual(rows("final"), expected.toReversed());
  assert.deepEqual(mic.events.filter(e => e.type === "usage").map(e => e.audioMsSent), [20, 20]);
});

test("an unsent live turn with buffered PCM survives a reconnect", async t => {
  const mic = await live(t);
  mic.socket.close(1006);
  mic.turn(0, false);
  mic.turn(400, true);
  await mic.reconnect();
  assert.deepEqual(mic.socket.sent, ["session.update", "input_audio_buffer.append", "input_audio_buffer.commit"]);
  mic.socket.receive({ type: "input_audio_buffer.committed", item_id: "buffered" });
  mic.socket.receive({ type: "conversation.item.input_audio_transcription.completed", item_id: "buffered", transcript: "Hello" });
  assert.equal(mic.events.find(e => e.type === "final")?.segmentId, "test:mic:2");
});
