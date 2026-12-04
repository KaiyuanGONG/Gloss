import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { createMeeting } from "../server/invite-web/meeting.mjs";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";

const config = { token: "gls_" + "a".repeat(64), defaults: { stt: "test/stt", chat: "test/text" } };
const wav = (frames = 400) => encodeWav(new Float32Array(frames), 16_000);

test("two clear questions in one final are exported and translated independently; a draft is never split", async t => {
  const questions = ["How would you test it?", "How would you measure success?"];
  const pendingContent = [...questions].join(" ");
  const translations = [], draftTexts = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/audio/transcriptions")) return Response.json({ text: pendingContent });
    const line = JSON.parse(init.body).messages.at(-1).content;
    translations.push(line); return stream("译 " + translations.length);
  });
  const meeting = createMeeting({ ...config, strategy: "adaptive", onDraft: x => draftTexts.push(x) });
  meeting.enqueue(wav(), { draft: true, version: 7 }); await tick();
  assert.deepEqual(draftTexts, [pendingContent]); assert.deepEqual(translations, []);
  meeting.enqueue(wav(), { draft: false, version: 7 });
  const rows = await meeting.finish();
  assert.deepEqual(rows.map(x => x.text), questions);
  assert.equal(new Set(rows.map(x => x.id)).size, 2);
  assert.equal(translations[0], questions[0]);
  assert.deepEqual(JSON.parse(translations[1]), { preceding_speech: questions[0], source_text: questions[1] });
  assert.deepEqual(rows.map(x => x.translation), ["译 1", "译 2"]);
});

test("a draft stays outside saved rows, a matching final reuses the call and stale drafts cannot rewrite finals", async t => {
  const tasks = [], visible = [], rows = [];
  t.mock.method(globalThis, "fetch", async url => {
    assert.ok(url.endsWith("/audio/transcriptions"), "drafts cannot trigger a translation");
    const task = pending(); tasks.push(task); return task.promise;
  });
  const meeting = createMeeting({ ...config, target: "off", onDraft: text => visible.push(text), onRows: x => rows.push(x) });
  meeting.enqueue(wav(), { draft: true, version: 5 }); await tick();
  tasks[0].resolve(Response.json({ text: "Pilot" })); await tick();
  assert.deepEqual(visible, ["Pilot"]); assert.equal(rows.length, 0);
  meeting.enqueue(wav(), { draft: false, version: 5 }); await tick();
  assert.deepEqual(visible, ["Pilot", ""]); assert.equal(tasks.length, 1);
  meeting.enqueue(wav(), { draft: true, version: 8 }); await tick();
  meeting.enqueue(wav(), { draft: false, version: 12 }); await tick();
  assert.equal(tasks.length, 2, "a final gets a brief handoff from an in-flight older prefix");
  tasks[1].resolve(Response.json({ text: "Pilot starts now" })); await tick();
  tasks[2].resolve(Response.json({ text: "Pilot starts next Friday." })); await tick();
  assert.deepEqual(visible, ["Pilot", ""]);
  assert.deepEqual((await meeting.finish()).map(x => x.text), ["Pilot", "Pilot starts next Friday."]);
});

test("ending while a pause flushes an unfinished draft saves only the ordered final text", async t => {
  const tasks = [], visible = [], published = [];
  t.mock.method(globalThis, "fetch", async () => {
    const task = pending(); tasks.push(task); return task.promise;
  });
  const meeting = createMeeting({ ...config, target: "off", onDraft: x => visible.push(x), onRows: x => published.push(x) });
  meeting.enqueue(wav(), { draft: true, version: 3 }); await tick();
  meeting.pauseAudio();
  meeting.enqueue(wav(), { draft: false, version: 6 });
  meeting.enqueue(wav(), { draft: true, version: 7 });
  await tick();
  assert.equal(tasks.length, 1, "the paused microphone sends no new requests");
  const saved = meeting.finish(); await tick();
  tasks[0].resolve(Response.json({ text: "obsolete prefix" }));
  await tick();
  tasks[1].resolve(Response.json({ text: "complete sentence" }));
  assert.deepEqual((await saved).map(row => row.text), ["complete sentence"]);
  assert.deepEqual(published.at(-1).map(row => row.text), ["complete sentence"]);
  assert.deepEqual(visible, []);
});

test("a long in-flight cloud prefix and its different final never upload concurrently", async t => {
  const tasks = [];
  let uploading = 0, peak = 0;
  t.mock.method(globalThis, "fetch", async () => {
    peak = Math.max(peak, ++uploading);
    const task = pending(); tasks.push(task);
    try { return await task.promise; } finally { uploading--; }
  });
  const meeting = createMeeting({ ...config, target: "off", strategy: "adaptive" });
  meeting.enqueue(wav(), { draft: true, version: 4 }); await tick();
  meeting.enqueue(wav(), { draft: false, version: 10 });
  const saved = meeting.finish();
  await new Promise(resolve => setTimeout(resolve, 320));
  assert.equal(tasks.length, 1);
  tasks[0].resolve(Response.json({ text: "old prefix" })); await tick();
  tasks[1].resolve(Response.json({ text: "authoritative entire utterance" }));
  assert.equal((await saved)[0].text, "authoritative entire utterance");
  assert.equal(peak, 1);
});

test("a payment error on the prefix is surfaced for a matching final without uploading it twice", async t => {
  const messages = [];
  const calls = t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 402 }));
  const meeting = createMeeting({ ...config, target: "off", onStatus: text => messages.push(text) });
  meeting.enqueue(wav(), { draft: true, version: 4 }); await tick();
  meeting.enqueue(wav(), { draft: false, version: 4 });
  assert.deepEqual(await meeting.finish(), []);
  assert.equal(calls.mock.callCount(), 1);
  assert.match(messages.at(-1), /402/);
});

test("A temporary OpenRouter budget hold displays the wait without deactivating the invitation", async t => {
  const messages = [];
  let lost = 0, calls = 0;
  t.mock.method(globalThis, "fetch", async () => ++calls === 1
    ? Response.json({ error: { code: "OPENROUTER_IN_FLIGHT_BUDGET", retryAfterSeconds: 120 } }, { status: 402 })
    : Response.json({ text: "会议继续。" }));
  const meeting = createMeeting({ ...config, target: "off", onStatus: text => messages.push(text), onAccessLost: () => lost++ });
  meeting.enqueue(wav());
  await tick();
  assert.match(messages.at(-1), /120 秒后重试/);
  assert.equal(lost, 0);
  meeting.enqueue(wav());
  assert.deepEqual((await meeting.finish()).map(row => row.text), ["会议继续。"]);
  assert.equal(calls, 2);
});
function stream(...parts) {
  const data = parts.map(content => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n");
  return new Response(data.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
}
function pending() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}

test("finish drains the final WAV and returns ordered originals and translations even when STT completes out of order", async t => {
  const requests = [], originals = new Map(), translations = [], published = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer " + config.token);
    assert.equal(init.redirect, "error");
    const body = JSON.parse(init.body);
    requests.push(url);
    const task = pending();
    if (url === "/v1/audio/transcriptions") {
      assert.equal(body.model, config.defaults.stt);
      const audio = Buffer.from(body.input_audio.data, "base64");
      assert.equal(audio.subarray(0, 4).toString(), "RIFF");
      originals.set(audio.readUInt32LE(40) / 2, task);
    } else {
      assert.equal(url, "/v1/chat/completions");
      translations.push(task);
    }
    return task.promise;
  });
  const meeting = createMeeting({ ...config, target: "zh", onRows: rows => published.push(rows) });
  meeting.enqueue(new Blob([wav(401)]));
  meeting.enqueue(new Uint8Array(wav(402)));
  await tick();
  originals.get(402).resolve(Response.json({ text: "two" }));
  await tick();
  assert.equal(published.length, 0);
  originals.get(401).resolve(Response.json({ text: "one" }));
  await tick();
  assert.deepEqual(published.at(-1).map(row => row.text), ["one", "two"]);
  const finalWav = wav(403);
  assert.ok(meeting.enqueue(finalWav, { overlap: 0.18 }));
  const done = meeting.finish();
  assert.equal(meeting.enqueue(finalWav), false);
  await tick();
  assert.equal(originals.size, 3, "an outstanding translation cannot block recognition");
  originals.get(403).resolve(Response.json({ text: "two three" }));
  for (const [i, translation] of ["一", "二", "三"].entries()) {
    await tick();
    translations[i].resolve(stream(translation));
  }
  assert.deepEqual(await done, [
    { id: 1, text: "one", translation: "一" },
    { id: 2, text: "two", translation: "二" },
    { id: 3, text: "three", translation: "三" },
  ]);
  assert.equal(requests.length, 6);
});

test("questions stream cumulative text against this meeting only and remain available after finish", async t => {
  let questionBody;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("transcriptions")) return Response.json({ text: "The pilot starts Monday." });
    questionBody = JSON.parse(init.body);
    return stream("星", "期一");
  });
  const meeting = createMeeting({ ...config, target: "off" });
  meeting.enqueue(wav());
  await meeting.finish();
  const chunks = [];
  assert.equal(await meeting.ask("何时开始？", text => chunks.push(text)), "星期一");
  assert.deepEqual(chunks, ["星", "星期一"]);
  assert.match(questionBody.messages.at(-1).content, /pilot starts Monday/);
  const otherMeeting = createMeeting(config);
  await otherMeeting.ask("上一场会议是什么？");
  assert.doesNotMatch(questionBody.messages.at(-1).content, /pilot starts Monday/);
});

test("pause holds queued audio and the microphone tail, resume keeps order, and finish while paused drains", async t => {
  const requests = [], published = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/v1/audio/transcriptions");
    const bytes = Buffer.from(JSON.parse(init.body).input_audio.data, "base64");
    const frames = bytes.readUInt32LE(40) / 2;
    const response = pending();
    requests.push({ frames, response });
    return response.promise;
  });
  const meeting = createMeeting({ ...config, target: "off", onRows: rows => published.push(rows) });
  for (const frames of [401, 402, 403]) meeting.enqueue(wav(frames));
  await tick();
  assert.deepEqual(requests.map(r => r.frames), [401, 402]);
  meeting.pauseAudio();
  meeting.pauseAudio();
  meeting.enqueue(wav(404)); // The segmenter's pre-pause tail.
  requests[1].response.resolve(Response.json({ text: "two" }));
  requests[0].response.resolve(Response.json({ text: "one" }));
  await tick();
  assert.deepEqual(published.at(-1).map(row => row.text), ["one", "two"]);
  assert.equal(requests.length, 2, "no new audio POST starts during pause");
  meeting.resumeAudio();
  meeting.resumeAudio();
  await tick();
  assert.deepEqual(requests.map(r => r.frames), [401, 402, 403, 404]);
  meeting.enqueue(wav(405));
  meeting.pauseAudio();
  requests[3].response.resolve(Response.json({ text: "four" }));
  requests[2].response.resolve(Response.json({ text: "three" }));
  await tick();
  assert.equal(requests.length, 4);
  const ended = meeting.finish();
  await tick();
  assert.equal(requests[4].frames, 405);
  requests[4].response.resolve(Response.json({ text: "five" }));
  assert.deepEqual((await ended).map(row => row.text), ["one", "two", "three", "four", "five"]);
});

test("aborting a paused meeting discards its unposted audio", async t => {
  const fetch = t.mock.method(globalThis, "fetch");
  const meeting = createMeeting(config);
  meeting.enqueue(wav());
  meeting.pauseAudio();
  await tick();
  meeting.abort();
  assert.deepEqual(await meeting.finish(), []);
  assert.equal(fetch.mock.callCount(), 0);
});

test("upstream access or billing errors keep the meeting open and the next utterance can translate", async t => {
  for (const [status, error, expected] of [
    [401, { code: "INVITE_UPSTREAM_ACCESS", message: "private detail" }, /模型服务拒绝/],
    [403, { message: "The meeting model is unavailable." }, /模型服务拒绝/],
    [402, { code: "INVITE_UPSTREAM_BILLING", message: "private detail" }, /计费/],
    [403, { message: "private detail" }, /403/],
  ]) {
    let translates = 0;
    const lost = [], notices = [];
    const fetch = t.mock.method(globalThis, "fetch", async url => {
      if (url.endsWith("/audio/transcriptions")) return Response.json({ text: "Two apples." });
      return ++translates === 1 ? Response.json({ error }, { status }) : stream("两个苹果。");
    });
    const meeting = createMeeting({ ...config, onStatus: message => notices.push(message), onAccessLost: message => lost.push(message) });
    meeting.enqueue(wav());
    await tick();
    assert.match(notices[0], expected);
    assert.doesNotMatch(notices[0], /private detail/);
    assert.deepEqual(lost, []);
    assert.equal(meeting.enqueue(wav()), true);
    assert.equal((await meeting.finish()).at(-1).translation, "两个苹果。");
    fetch.mock.restore();
  }
});

test("a missed segment reports its index; a revoked invitation stops scheduling and alerts the UI once", async t => {
  const messages = [], lost = [], requests = [];
  t.mock.method(globalThis, "fetch", async () => {
    const task = pending();
    requests.push(task);
    return task.promise;
  });
  const meeting = createMeeting({ ...config, target: "off", onStatus: message => messages.push(message),
    onAccessLost: message => lost.push(message) });
  meeting.enqueue(wav());
  meeting.enqueue(wav());
  meeting.enqueue(wav());
  await tick();
  requests[0].resolve(Response.json({}, { status: 429 }));
  await tick();
  assert.match(messages[0], /第 1 段音频未能转写/);
  assert.equal(lost.length, 0);
  const revoked = { error: { message: "This invitation has expired or was revoked." } };
  requests[1].resolve(Response.json(revoked, { status: 403 }));
  requests[2].resolve(Response.json(revoked, { status: 403 }));
  assert.deepEqual(await meeting.finish(), []);
  assert.equal(lost.length, 1);
  assert.match(lost[0], /到期.*撤销/);
  assert.equal(meeting.enqueue(wav()), false);
});

test("transient 503 on invite-web STT retries once and keeps recovered caption", async t => {
  const messages = [];
  let sttCalls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    sttCalls++;
    return sttCalls === 1
      ? Response.json({}, { status: 503 })
      : Response.json({ text: "Recovered caption." });
  });
  const meeting = createMeeting({ ...config, target: "off", onStatus: message => messages.push(message) });
  meeting.enqueue(wav());
  const rows = await meeting.finish();
  assert.equal(sttCalls, 2);
  assert.equal(messages.length, 0);
  assert.deepEqual(rows.map(r => r.text), ["Recovered caption."]);
});
