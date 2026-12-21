import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { after, before, mock, test } from "node:test";
import ts from "typescript";
import * as policy from "../src/lib/answer-policy.mjs";
import * as format from "../src/lib/answer-format.mjs";
import * as selection from "../src/lib/question-screen.mjs";
import { writeSession } from "../src/lib/session-merge.mjs";
import { createAiRoutes } from "../src/web-runtime/ai-routes.ts";
import { createMeetings } from "../src/web-runtime/meetings.ts";
import { createProviders } from "../src/web-runtime/providers.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "gloss-w2-"));
process.env.GLOSS_DATA_DIR = tmp;
process.env.GLOSS_LIBRARY_DIR = path.join(tmp, "library");
const loopback = "127.0.0.1";
const modelUrl = "http://127.0.0.1:18383/v1";
const lanUrl = "http://192.168.10.5:11434/v1";
const provider = { name: "fixture", kind: "local", baseUrl: modelUrl,
  defaults: { chat: "qwen2-vl", vision: "qwen2-vl", deep: "text-only" } };
const screen = { id: "scr_123456789", n: 1, text: "", at: 1, status: "pending", stored: true };
const image = "/9j/2Q==";
const meetingId = "wave2_meeting";
const captures = [];

// Drive the actual hook with deterministic capture, speech, timers and SSE.
// No DOM, capture prompt, device or application profile is needed.
const hook = ts.transpileModule(readFileSync(new URL("../src/hooks/use-meeting.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function liveMeeting(companion) {
  const timers = new Map(), requests = [], notices = [], listeners = [];
  const camera = {
    watching: true, captures: 0, state: "stored",
    getAssetState: () => camera.state,
    async snapForAsk(options) {
      assert.equal(options.forceFresh, true);
      camera.captures++;
      return { card: state.screens.at(-1), stored: true };
    },
    waitForStored(id, signal) {
      return new Promise(resolve => {
        camera.wait = { id, signal, resolve };
        signal.addEventListener("abort", () => resolve(false));
      });
    },
  };
  let state = {
    config: { providers: [{ id: "p", ...provider }], scene: "interview", screenMode: "image", translateMode: "off",
      resolved: { answer: { provider: "p", model: "qwen2-vl" }, deep: { provider: "p", model: "text-only" } } },
    meetingId, loaded: true, qaMode: true, screenState: "on", screens: [screen], speakers: {}, utterances: [], answers: [],
    startAnswer(input) {
      const id = "a" + state.answers.length;
      state.answers.unshift({ ...input, id, status: "pending", raw: "" });
      return id;
    },
    addFinal(en, _origin, _voice, _previous, heardAt) {
      const row = { en, id: "u", at: Date.now(), heardAt, speaker: "them", isQuestion: true };
      state.utterances.push(row);
      return row;
    },
    updateUtterance: (id, patch) => Object.assign(state.utterances.find(u => u.id === id), patch),
    updateAnswer: (id, patch) => Object.assign(state.answers.find(a => a.id === id), patch),
  };
  const store = {
    getState: () => state,
    setState(patch) {
      const prev = state;
      state = { ...state, ...patch };
      for (const listener of listeners) listener(state, prev);
    },
    subscribe: fn => listeners.push(fn),
  };
  const modules = {
    react: { useCallback: fn => fn, useMemo: fn => fn(), useRef: current => ({ current }), useEffect: fn => fn() },
    sonner: { toast: { message: message => notices.push(message), error: error => { throw Error(error); } } },
    "@/lib/ai": { api: companion?.api, streamRequest: async (route, body, send, signal) => requests.push({ route, body, send, signal }) },
    "@/lib/i18n": { tr: (_, en) => en },
    "@/lib/store": { useGlossStore: store, isUtteranceDownstreamReady: () => true,
      hydrateGlossStore: async () => {}, watchGlossStore: () => {}, describedScreen: (_, card) => card },
    "@/lib/meeting-recorder": { pruneRecordings: () => {} },
    "@/lib/platform": { isWebOnly: !companion },
    "@/lib/screen-controller": { ScreenController: class { constructor() { return camera; } } },
    "@/lib/screen-prefs": { useScreenPrefs: { getState: () => ({ manual: false }) } },
    "@/lib/answer-policy.mjs": policy, "@/lib/question-screen.mjs": selection, "@/lib/answer-format.mjs": format,
    "@/lib/providers.mjs": { namedVision: () => false, isLoopbackUrl: url => url === modelUrl },
    "@/lib/transcript-revision.mjs": { questionSpeech: rows => rows, sourceKey: () => "key", liveNotes: () => ["notes"] },
    "@/lib/meeting-memory": { participants: () => [], buildMemory: rows => rows.map(row => ({ text: row.en })) },
    "@/lib/presentation": { slideForQuestion: () => companion?.slide ?? null, stepSlide: companion?.stepSlide },
    "@/lib/search-client": { availableSearch: () => ({ kind: "trial" }), refreshInvitationSearch: async () => {} },
    "@/lib/checkpoint-runner": { CheckpointRunner: class {} },
    "@/lib/live-translation": { LiveTranslation: class {} },
    "@/lib/floating-questions": { finishesPriorQuestion: () => false, openQuestionFragment: () => true },
    "@/lib/caption-context.mjs": { captionContext: () => ({}), formatPreceding: () => "" },
    "@/lib/glossary.mjs": { activeGlossaryEntries: () => [] },
  };
  const exports = {};
  new Function("exports", "require", "setTimeout", "clearTimeout", "window", hook)(
    exports, name => modules[name] ?? {}, (fn, ms) => { timers.set(ms, fn); return ms; }, id => timers.delete(id),
    { addEventListener() {} },
  );
  return { meeting: exports.useMeeting(), store, camera, timers, requests, notices };
}

test("snapSolve needs an active share, respects crop selection, coalesces repeats and trims solve context", async () => {
  for (const disabled of [{ screenState: "off" }, { cropOpen: true }]) {
    const { meeting, camera, store, notices, requests } = liveMeeting();
    store.setState(disabled);
    await meeting.snapSolve();
    assert.equal(camera.captures, 0);
    assert.equal(requests.length, 0);
    assert.equal(notices.length, 1);
  }
  const { meeting, camera, store, requests } = liveMeeting();
  store.setState({ utterances: Array.from({ length: 60 }, () => ({ en: "x".repeat(1200), at: Date.now() })) });
  await Promise.all([meeting.snapSolve(), meeting.snapSolve()]);
  await meeting.snapSolve();
  assert.equal(camera.captures, 1);
  assert.equal(requests.length, 1);
  const { body } = requests[0];
  assert.equal(body.intent, "solve");
  assert.equal(body.attachImage, true);
  assert.equal(body.web, false);
  assert.equal(body.screen.id, screen.id);
  assert.equal(body.memory.length, 8);
  assert.ok(body.memory.every(row => row.text.length <= 600));
  assert.deepEqual(body.notes, []);
  assert.equal(store.getState().answers[0].imageRequested, true);
});

test("automatic answers freeze the heard-time screen before the timer and wait only for storage", async () => {
  const { meeting, store, camera, requests, timers } = liveMeeting();
  camera.state = "storing";
  store.setState({ screens: [{ ...screen, stored: false }, { ...screen, id: "later", at: 5 }] });
  meeting.submitTyped("Can you solve this problem?", undefined, undefined, "", 3);
  store.setState({ screens: [...store.getState().screens, { ...screen, id: "late-arriving", at: 2 }] });
  timers.get(4000)();
  assert.equal(camera.wait.id, screen.id);
  assert.equal(requests.length, 0);
  camera.wait.resolve(true);
  await Promise.resolve();
  assert.equal(requests[0].body.screen.id, screen.id);
  assert.equal(requests[0].body.attachImage, true);
  assert.equal(requests[0].body.screen.text, "");
  assert.equal(store.getState().answers[0].intent, "solve");
});

test("cancellation during storage prevents dispatch and continuations preserve exact indentation and image opt-out", async () => {
  const { meeting, store, camera, requests } = liveMeeting();
  camera.state = "capturing";
  store.setState({ screens: [{ ...screen, stored: false }] });
  const input = { question: "Solve this problem", mode: "reply", asker: "typed", screenId: screen.id };
  meeting.stopAnswer(meeting.ask(input));
  assert.equal(camera.wait.signal.aborted, true);
  await Promise.resolve();
  assert.equal(requests.length, 0);
  camera.state = "stored";
  const raw = "---DETAIL---\n```py\nif x:\n    ";
  store.setState({ screens: [screen], answers: [{ ...answer, raw, imageRequested: false, truncated: true }] });
  meeting.ask({ ...input, continueId: answer.id, attach: true });
  assert.equal(requests[0].body.attachImage, false);
  requests[0].send({ type: "delta", delta: "discard" });
  requests[0].send({ type: "reset" });
  requests[0].send({ type: "delta", delta: "return x" });
  requests[0].send({ type: "done" });
  assert.equal(store.getState().answers[0].raw, raw + "return x");
  meeting.ask({ ...input, retryId: answer.id, attach: true });
  assert.equal(requests[1].body.attachImage, false);
});

test("stopping the share keeps pending references without draft text and a text-only deep model gets no pixels", () => {
  const { meeting, store, camera, requests, notices } = liveMeeting();
  store.setState({ screens: [{ ...screen, raw: "draft", ocr: "draft" }], answers: [answer] });
  meeting.ask({ question: "Explain this screen", mode: "reply", deep: true, attach: true, screenId: screen.id });
  assert.equal(requests[0].body.attachImage, false);
  assert.equal(notices.length, 1);
  camera.state = "released";
  store.setState({ screenState: "off", screens: [] });
  const ref = store.getState().screens[0];
  assert.equal(ref.id, screen.id);
  assert.equal(ref.summaryPending, true);
  assert.doesNotMatch(JSON.stringify(ref), /draft/);
});

test("the host hook projects display text, polls at 150ms and dispatches only live companion actions", async () => {
  const calls = [], steps = [];
  let actions = [];
  const { store, camera, timers, requests } = liveMeeting({
    api: async (route, { body }) => {
      calls.push({ route, body: body && JSON.parse(body) });
      return { active: true, actions };
    },
    slide: { title: "Agenda", n: 2, total: 3, points: [{ text: "Introduce" }] },
    stepSlide: delta => steps.push(delta),
  });
  store.setState({ utterances: [{ en: "Hi", zh: "你好", internal: "omit" }],
    answers: [{ ...answer, status: "pending", raw: "---REPLY---\nHi\n---DETAIL---\nData\n---FOLLOWUPS---\n- Why?" }] });
  await new Promise(resolve => setImmediate(resolve));
  const first = calls.at(-1);
  assert.equal(first.route, "/api/companion/host/snapshot");
  assert.equal(first.body.sessionEpoch, meetingId);
  assert.deepEqual(first.body.answer, { id: answer.id, reply: "Hi", detail: "Data", followups: ["Why?"], status: "streaming" });
  assert.deepEqual(first.body.currentCue, { title: "Agenda", text: "Introduce", index: 1, total: 3 });
  assert.deepEqual(first.body.captions, [{ en: "Hi", zh: "你好" }]);
  assert.doesNotMatch(JSON.stringify(first.body), /omit|raw|defaults|imageRequested/);
  actions = [
    { type: "stop_answer", answerId: answer.id }, { type: "slide_step", delta: 1 },
    { type: "ask", question: "Why?", mode: "explain" }, { type: "snap_solve" },
  ].map((action, i) => ({ action, actionId: String(i), sessionEpoch: meetingId }));
  actions.unshift({ action: { type: "slide_step", delta: -1 }, actionId: "old", sessionEpoch: "old" });
  await timers.get(150)();
  assert.equal(calls.at(-1).route, "/api/companion/host/actions");
  assert.equal(store.getState().answers.at(-1).status, "cancelled");
  assert.deepEqual(steps, [1]);
  assert.equal(requests[0].body.question, "Why?");
  assert.equal(camera.captures, 1);
  assert.equal(requests[1].body.intent, "solve");
});
const destinations = [];
const localFetch = globalThis.fetch;
let server, origin, history;

// Exercise the real chat adapters and capture only their outgoing model requests.
async function modelFetch(url, options) {
  destinations.push(String(url));
  assert.ok([modelUrl, lanUrl].some(base => String(url) === base + "/chat/completions"));
  captures.push(JSON.parse(options.body));
  const packet = { choices: [{ delta: { content: JSON.stringify({ summary: ["ok"] }) } }] };
  return new Response(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function memoryDb() {
  const values = new Map();
  const db = {
    update: async (_, fn) => fn(db),
    get: async (s, k) => structuredClone(values.get(s + "/" + k)),
    put: async (s, k, v) => values.set(s + "/" + k, structuredClone(v)),
    delete: async (s, k) => values.delete(s + "/" + k),
    all: async () => [],
  };
  return db;
}

const db = memoryDb();
const providers = createProviders(db, { fetch: modelFetch });
const ai = createAiRoutes({
  providers, db, documents: { sourceHits: async () => [] },
  saveScreen: (id, blob) => db.put("screens", id, blob),
  readScreen: (id) => db.get("screens", id),
});
const meetings = createMeetings(db, { dropMeeting: async () => {} });
const request = (route, body, method = body === undefined ? "GET" : "POST") =>
  new Request(origin + route, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const node = (...args) => localFetch(request(...args));
async function web(route, body, method) {
  const req = request(route, body, method);
  return await providers.route(req, route) ?? await ai.route(req, route) ?? await meetings.route(req, route, ai);
}

async function json(response) {
  const res = await response;
  assert.equal(res.ok, true, `HTTP ${res.status}`);
  return res.json();
}
async function events(response) {
  const text = await (await response).text();
  const packets = text.split("\n").filter(l => l.startsWith("data: ")).map(l => JSON.parse(l.slice(6)));
  assert.equal(packets.at(-1)?.type, "done", text);
  return packets;
}

before(async () => {
  mock.method(globalThis, "fetch", modelFetch);
  history = await import("../server/history.mjs");
  assert.equal(path.dirname(history.oldMeetingsDir), tmp);
  const { createApp } = await import("../server/app.mjs");
  server = createApp().listen(0, loopback);
  await once(server, "listening");
  origin = "http://" + loopback + ":" + server.address().port;
  assert.equal((await json(node("/api/library"))).dir, process.env.GLOSS_LIBRARY_DIR);
  for (const send of [node, web]) {
    const { created } = await json(send("/api/providers", provider));
    const ref = created + "::qwen2-vl";
    const config = await json(send("/api/config", { screenMode: "image",
      roles: { answer: ref, screen: ref, deep: created + "::text-only" } }, "PUT"));
    assert.equal(config.resolved.answer.ref, ref);
    const packets = await events(send("/api/screens", { id: screen.id, image }));
    assert.equal(packets[0].type, "stored");
  }
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  mock.restoreAll();
  rmSync(tmp, { recursive: true, force: true });
});

for (const intent of ["solve", "grounded", "mixed", "unknown", undefined]) {
  test(`ask sends equivalent intent, budget and stored pixels before the summary (${intent})`, async () => {
    const body = { question: "Please explain.", intent, screen, attachImage: true };
    const prompts = [];
    for (const send of [node, web]) {
      captures.length = 0;
      const packets = await events(send("/api/ask", body));
      assert.equal(packets.at(-1).imageAttached, true);
      assert.equal(captures.length, 1);
      const { messages: [system, user], max_tokens } = captures[0];
      const technical = intent === "solve" || intent === "mixed";
      assert.equal(max_tokens, technical ? 1800 : 850);
      assert.equal(system.content.includes("---DETAIL---"), technical);
      assert.equal(system.content.includes("describe relevant past experience"), intent === "mixed");
      prompts.push(system.content);
      assert.match(user.content.map(p => p.text).join(""), /CURRENT SCREEN[^\n]*\n\(live screenshot attached; summary pending\)/);
      assert.deepEqual(user.content.filter(p => p.type === "image_url").map(p => p.image_url.url),
        ["data:image/jpeg;base64," + image]);
    }
    assert.equal(prompts[0], prompts[1]);
  });
}

test("no pixels or pending-image claim without consent, a stored file or a vision-capable model", async () => {
  for (const send of [node, web]) {
    for (const patch of [{ attachImage: false }, { screen: { ...screen, id: "scr_missing123" } }, { deep: true }]) {
      const packets = await events(send("/api/ask", { question: "Please explain.", screen, attachImage: true, ...patch }));
      assert.equal(packets.at(-1).imageAttached, false);
      assert.doesNotMatch(JSON.stringify(captures.at(-1).messages), /live screenshot attached|image_url/);
    }
  }
});

const answer = {
  id: "a1", at: 2, status: "ready", question: "Approach?", intent: "solve", screenId: screen.id, imageRequested: true,
  raw: ["---REPLY---", "Use a set.", "```py", "omit_code()", "```", "---DETAIL---", "omit_detail",
    "---FOLLOWUPS---", "- omit_prediction?"].join("\n"),
  detail: "transient", followups: ["transient"], image: "transient",
};
const session = {
  meetingId, utterances: [],
  screens: [{ ...screen, title: "omit_draft", raw: "transient" }, { ...screen, id: "scr_ignore", n: 2 }],
  answers: [answer, { ...answer, id: "a2", status: "error", screenId: "scr_ignore", raw: "omit_error" }],
};
test("archive retains referenced pending metadata, projects suggestions once and drops draft text", { timeout: 10000 }, async () => {
  await json(node("/api/meetings", { id: meetingId, session, saveScreens: false }));
  await json(web("/api/meetings", { id: meetingId, session, saveScreens: false }));
  const saved = [await json(node("/api/meetings/" + meetingId)), await json(web("/api/meetings/" + meetingId))];
  for (const meeting of saved) {
    assert.equal(meeting.screens.length, 1);
    assert.equal(meeting.screens[0].id, screen.id);
    assert.equal(meeting.screens[0].summaryPending, true);
    const compact = meeting.answers.find(a => a.id === answer.id);
    assert.equal(compact.raw, answer.raw);
    assert.equal(compact.intent, answer.intent);
    assert.equal(compact.imageRequested, true);
    assert.equal(compact.screenId, screen.id);
    assert.doesNotMatch(JSON.stringify(meeting), /transient/);
  }
  const route = "/api/meetings/" + meetingId + "/minutes";
  let resolve;
  const pendingSource = new Promise(done => { resolve = done; });
  await meetings.route(request(route, {}), route, { writeMinutes: async input => {
    resolve(input);
    return { data: { summary: ["ok"] } };
  } });
  const sources = [history.archivedMinutesSource(saved[0]), await pendingSource];
  for (const source of sources) {
    assert.deepEqual(source.entries, []);
    assert.equal(source.answers.length, 1);
    assert.match(source.answers[0].raw, /Assistant suggested reply.*Use a set\./);
    assert.doesNotMatch(JSON.stringify(source), /omit_|\x60\x60\x60/);
  }
  assert.deepEqual(sources[0].answers, sources[1].answers);
});

test("live minutes also filter unprojected answer bodies in both model prompts", async () => {
  for (const send of [node, web]) {
    captures.length = 0;
    await json(send("/api/minutes", { entries: [], answers: session.answers }));
    assert.equal(captures.length, 1);
    const user = JSON.stringify(captures[0].messages.at(-1));
    assert.match(user, /Assistant suggested reply.*Use a set\./);
    assert.doesNotMatch(user, /omit_|\x60\x60\x60/);
  }
});

test("a legacy writer preserves optional fields, including an explicit image opt-out", () => {
  const first = writeSession(undefined, { ...session, screens: [{ ...screen, summaryPending: true }],
    answers: [{ ...answer, imageRequested: false }] }).session;
  const { session: updated } = writeSession(first, {
    meetingId, write: { writer: "other", seq: 1 },
    answers: [{ id: answer.id, at: answer.at, question: answer.question, raw: "new" }],
    screens: [{ id: screen.id, n: screen.n, at: screen.at, status: "pending" }],
  });
  assert.equal(updated.answers[0].raw, "new");
  assert.equal(updated.answers[0].imageRequested, false);
  assert.equal(updated.answers[0].intent, "solve");
  assert.equal(updated.screens[0].stored, true);
  assert.equal(updated.screens[0].summaryPending, true);
});

test("privacy blocks LAN chat and model probes while preserving loopback chat in both runtimes", async () => {
  for (const send of [node, web]) {
    const ask = () => send("/api/ask", { question: "Test" });
    const setPrivacy = privacy => json(send("/api/config", { privacy }, "PUT"));
    const update = baseUrl => json(send("/api/providers/fixture", { ...provider, baseUrl }, "PUT"));
    await update(lanUrl);
    await events(ask());
    assert.equal(destinations.at(-1), lanUrl + "/chat/completions");
    await setPrivacy(true);
    destinations.length = 0;
    assert.match(await (await ask()).text(), /"type":"error"/);
    assert.equal((await json(send("/api/local"))).code, "address");
    assert.deepEqual(destinations, []);
    await update(modelUrl);
    await events(ask());
    assert.deepEqual(destinations, [modelUrl + "/chat/completions"]);
    await setPrivacy(false);
  }
});

// Only the addresses seen by the listener are synthetic. All TLS traffic stays
// on loopback, including on machines with no LAN or with several real adapters.
function virtualLan(t) {
  const selectedIpv4 = "192.168.10.3", remoteIp = "192.168.10.4";
  t.mock.method(os, "networkInterfaces", () => ({ Test: [{ address: selectedIpv4, internal: false }] }));
  const listen = https.Server.prototype.listen;
  const peer = socket => Object.defineProperty(socket, "remoteAddress", { value: remoteIp, configurable: true });
  t.mock.method(https.Server.prototype, "listen", function (port, address, ready) {
    assert.equal(address, selectedIpv4);
    this.prependListener("connection", peer);
    this.prependListener("secureConnection", peer);
    return listen.call(this, port, loopback, ready);
  });
  return { selectedIpv4, remoteIp, peer };
}

function phone(status, route, body, token, expected = 200) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: loopback, port: status.port, path: "/api/companion/" + route, agent: false,
      method: body ? "POST" : "GET", signal: AbortSignal.timeout(5000), rejectUnauthorized: false,
      headers: { Host: status.selectedIpv4 + ":" + status.port, "Content-Type": "application/json",
        ...(token && { Authorization: "Bearer " + token }) },
    }, async res => {
      try {
        assert.equal(res.statusCode, expected);
        let text = "";
        res.setEncoding("utf8");
        for await (const chunk of res) {
          text += chunk;
          if (route === "stream" && text.includes("\n\n")) return resolve(JSON.parse(text.slice(6)));
        }
        resolve(JSON.parse(text));
      } catch (error) { reject(error); }
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

test("loopback host controls pairing, TLS snapshot delivery, actions, disconnect and privacy shutdown", async t => {
  const { selectedIpv4, remoteIp, peer } = virtualLan(t);
  const host = (route, body) => node("/api/companion/host/" + route, body);
  server.prependOnceListener("request", (req, res) => {
    peer(req.socket);
    res.once("finish", () => { delete req.socket.remoteAddress; });
  });
  assert.equal((await host("status")).status, 403);
  const idle = await json(host("status"));
  assert.equal(idle.supported, true);
  assert.equal(idle.running, false);
  assert.equal(idle.interfaces[0].address, selectedIpv4);
  const start = await json(host("start", {}));
  t.after(() => host("stop", {}));
  assert.equal(start.running, true);
  assert.equal(start.selectedIpv4, selectedIpv4);
  assert.ok(start.expiresAt > Date.now() && start.fingerprint && start.qrSvg.includes("<svg"));
  const deviceName = "Test phone";
  const pair = async allowed => {
    const status = await json(host("renew", {}));
    assert.ok(status.pairUrl !== start.pairUrl);
    const pairCode = new URLSearchParams(new URL(status.pairUrl).hash.slice(1)).get("pair");
    const { requestId, pollToken } = await phone(start, "pair", { pairCode, deviceName }, null, 202);
    const pending = await json(host("status"));
    assert.deepEqual(pending.pendingRequest, { requestId, deviceName, remoteIp });
    assert.equal(pending.pairUrl, null);
    const approved = await json(host("approve", { requestId, allowed }));
    assert.equal(approved.pendingRequest, null);
    const receipt = await phone(start, "poll", { requestId, pollToken }, null, allowed ? 200 : 403);
    return receipt.sessionToken;
  };
  assert.equal(await pair(false), undefined);
  const token = await pair(true);
  assert.ok(token);
  assert.deepEqual((await json(host("status"))).connectedDevice, { deviceName, remoteIp });
  const sessionEpoch = meetingId;
  const snapshot = { sessionEpoch, revision: 1, captions: [{ speaker: "A", en: "Hi", zh: "你好" }],
    answer: { id: "a1", reply: "ok", detail: "details", followups: ["why?"], status: "done" },
    currentCue: { title: "Agenda", text: "Introduce", index: 0, total: 1 } };
  await json(host("snapshot", { ...snapshot, image: "never shared" }));
  const delivered = await phone(start, "stream", undefined, token);
  assert.deepEqual(delivered, { ...snapshot, uiLang: "zh" });
  const action = { type: "snap_solve", actionId: "once", sessionEpoch };
  await phone(start, "action", action, token);
  const otherTab = await json(host("actions", { sessionEpoch, hostId: "another" }));
  assert.deepEqual(otherTab, { active: false, actions: [] });
  assert.equal((await phone(start, "action", action, token)).duplicate, true);
  const batch = await json(host("snapshot", { ...snapshot, revision: 2 }));
  assert.deepEqual(batch.actions, [{ action, actionId: action.actionId, sessionEpoch }]);
  assert.deepEqual((await json(host("actions", { sessionEpoch }))).actions, []);
  await phone(start, "action", { ...action, actionId: "old" }, token);
  const next = await json(host("snapshot", { sessionEpoch: "new_meeting", revision: 1 }));
  assert.deepEqual(next.actions, []);
  await phone(start, "action", { ...action, actionId: "late" }, token, 409);
  assert.equal((await host("snapshot", { ...snapshot, revision: 3 })).status, 409);
  assert.equal((await json(host("disconnect", {}))).connectedDevice, null);
  await phone(start, "action", action, token, 401);
  assert.ok(await pair(true));
  assert.equal((await json(host("actions", { sessionEpoch: "new_meeting" }))).needsSnapshot, true);
  await json(node("/api/config", { privacy: true }, "PUT"));
  await assert.rejects(phone(start, "action", action, token), { code: "ECONNREFUSED" });
  const blocked = await json(host("status"));
  assert.equal(blocked.running, false);
  assert.equal(blocked.privacyBlocked, true);
  assert.equal(blocked.connectedDevice, null);
  assert.equal((await host("start", {})).status, 403);
  await json(node("/api/config", { privacy: false }, "PUT"));
  assert.equal((await json(host("start", { selectedIpv4 }))).running, true);
  assert.equal((await json(host("stop", {}))).running, false);
});
