import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as diff from "../src/lib/frame-diff.mjs";

// Run the actual TS classes with per-test browser and transport doubles. No
// system screen picker, application store, meeting files or network required.
const compiled = new Map();
function load(path, imports, globals = {}) {
  if (!compiled.has(path)) {
    const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
    compiled.set(path, ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText);
  }
  const exports = {};
  const require = name => {
    assert.ok(Object.hasOwn(imports, name), "unexpected import " + name);
    return imports[name];
  };
  compileFunction(compiled.get(path), ["exports", "require", ...Object.keys(globals)], { filename: path })(
    exports, require, ...Object.values(globals));
  return exports;
}

const i18n = { tr: (_, en) => en };
const sample = () => new Uint8Array(diff.SAMPLE_W * diff.SAMPLE_H);
function store(initial) {
  let state = initial;
  return {
    getState: () => state,
    setState: patch => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; },
    subscribe: () => () => {},
  };
}

function fixture() {
  const calls = [], revoked = [], saved = new Set(), bitmaps = [];
  const video = { videoWidth: 32, videoHeight: 24, readyState: 2, play: async () => {}, pixel: 1 };
  const track = Object.assign(new EventTarget(), { readyState: "live", enabled: true });
  const control = { autoStore: true, encodes: 0, inspections: 0, prompts: 0, deletes: 0 };
  const app = store({
    meetingId: "first", screens: [], thumbs: {}, config: { screenMode: "image" },
    addScreen: card => app.setState(s => ({ screens: [...s.screens, card] })),
    updateScreen: (id, patch) => app.setState(s => ({
      screens: s.screens.map(card => card.id === id ? { ...card, ...patch } : card),
    })),
  });
  const globals = {
    MediaStream: class {},
    document: { createElement: () => video },
    navigator: { mediaDevices: { getDisplayMedia() { control.prompts++; throw Error("picker"); } } },
    createImageBitmap: async source => {
      const bitmap = {
        pixel: source.pixel ?? source.data[0], closed: 0,
        close() { this.closed++; },
      };
      bitmaps.push(bitmap);
      return bitmap;
    },
    URL: {
      createObjectURL: () => "blob:thumb-" + calls.length + "-" + app.getState().screens.length,
      revokeObjectURL: url => revoked.push(url),
    },
    setInterval: () => 1, clearInterval() {},
    setTimeout: (callback, ms) => {
      if (ms === 12_000) control.timeout = callback;
      return setTimeout(callback, ms);
    },
  };
  const image = {
    sampleOf: sample, // Even a single changed pixel must defeat an identical luma sample.
    pixelsOf: (source, x, y, width = 32, height = 24) => {
      control.region = [x, y, width, height];
      const data = new Uint8ClampedArray(width * height * 4);
      data[0] = source.pixel;
      return { data, width, height };
    },
    async shotFromBitmap(bitmap) {
      control.encodes++;
      if (control.encode) await control.encode.promise;
      return {
        full: new Blob([Uint8Array.of(bitmap.pixel)]), thumb: new Blob(["thumb"]),
        at: Date.now(), sample: sample(), colors: Uint8Array.of(1, 2),
      };
    },
    async blobToBase64(blob) {
      if (control.upload) await control.upload.promise;
      if (blob.size > 1024) return "large-test-image";
      return Buffer.from(await blob.arrayBuffer()).toString("base64");
    },
    fitInviteImage: async blob => blob,
    shotFromFile: async full => ({ full, thumb: new Blob(["thumb"]), at: Date.now(), sample: sample(), colors: Uint8Array.of(0) }),
  };
  const transport = {
    async api(route, options) {
      if (route === "/api/screens/inspect") {
        control.inspections++;
        if (control.inspect) await control.inspect.promise;
        return { text: "Slide " + control.inspections, boxes: [] };
      }
      assert.equal(route, "/api/screens");
      assert.equal(options.method, "DELETE");
      control.deletes++;
      if (control.cleanup) await control.cleanup.promise;
      saved.clear();
    },
    streamRequest(route, body, send, signal) {
      assert.equal(route, "/api/screens");
      const stream = Promise.withResolvers();
      const call = {
        body, signal, send,
        stored() { saved.add(body.id); send({ type: "stored" }); },
        done(delta) { send({ type: "delta", delta }); send({ type: "done" }); stream.resolve(); },
        fail() { stream.reject(Error("transport")); },
      };
      calls.push(call);
      signal.addEventListener("abort", stream.resolve, { once: true });
      if (control.fail) call.fail();
      else if (control.autoStore) call.stored();
      return stream.promise;
    },
  };
  const watcher = load("src/lib/screen-capture.ts", { "./image": image, "./frame-diff.mjs": diff }, globals);
  let id = 0;
  const { ScreenController } = load("src/lib/screen-controller.ts", {
    sonner: { toast: { message() {} } }, "./ai": transport, "./frame-diff.mjs": diff,
    "./i18n": i18n, "./image": image, "./screen-capture": watcher,
    "./shared-audio": { MacAccessError: class MacAccessError extends Error {}, screenAccessError: async (e) => e },
    "./screen-content.mjs": { shouldSkipAutoScreenText: () => false },
    "./screen-format.mjs": { parseScreen: raw => ({ title: raw, summary: "", points: [] }), screenMemoryText: s => s.title },
    "./screen-prefs": { useScreenPrefs: store({ manual: false }), cropKey: async () => null, rememberedCrop: () => null, rememberCrop() {} },
    "./store": { useGlossStore: app }, "./utils": { uid: () => "scr_00" + ++id },
  }, globals);
  const controller = new ScreenController();
  async function share(c = controller) {
    await c.start({ getVideoTracks: () => [track] });
    app.setState({ cropOpen: false });
  }
  return { app, bitmaps, calls, control, controller, revoked, saved, share, track, video, ScreenController };
}

test("no active track or unconfirmed crop never opens a picker or uploads", async () => {
  const { controller, share, control, app, track, calls } = fixture();
  assert.equal(await controller.snapForAsk(), null);
  await share();
  app.setState({ cropOpen: true });
  assert.equal(await controller.snapForAsk(), null);
  app.setState({ cropOpen: false });
  track.readyState = "ended";
  assert.equal(await controller.snapForAsk(), null);
  assert.equal(control.prompts, 0);
  assert.equal(calls.length, 0);
});

test("third snap stores before either slow summary finishes, late A updates only A", { timeout: 3000 }, async () => {
  const { controller, calls, share, video, app, control } = fixture();
  await share();
  const a = await controller.snapForAsk();
  assert.ok(a.stored);
  assert.equal(a.card.status, "pending");
  assert.equal((await controller.snapForAsk()).card.id, a.card.id);
  assert.equal(control.encodes, 1);
  video.pixel++;
  const b = await controller.snapForAsk({ forceFresh: true });
  assert.notEqual(a.card.id, b.card.id);
  assert.equal(controller.getAssetState(b.card.id), "stored");
  video.pixel++;
  const c = await controller.snapForAsk();
  assert.ok(c.stored);
  assert.deepEqual(calls.map(call => call.body.image), ["AQ==", "Ag==", "Aw=="]);
  assert.deepEqual(app.getState().screens.map(s => s.status), ["pending", "pending", "pending"]);
  calls[1].done("B");
  calls[0].done("A");
  assert.deepEqual(app.getState().screens.map(s => s.title), ["A", "B", ""]);
  assert.equal((await controller.snapForAsk({ forceFresh: false })).card.id, c.card.id);
  calls[2].fail();
  await tick();
  assert.equal(app.getState().screens[2].status, "error");
  assert.equal(await controller.waitForStored(c.card.id), true);
  assert.equal((await controller.snapForAsk()).card.id, c.card.id);
  assert.equal(calls.length, 3);
});

test("automatic settlement and two simultaneous asks use one encode and one storage request", async () => {
  const { controller, share, video, calls, control, app, bitmaps } = fixture();
  await share();
  control.encode = Promise.withResolvers();
  control.autoStore = false;
  const watcher = controller.watcher;
  watcher.tracker.push(sample(), performance.now() - 1500);
  const auto = watcher.handle(video, 32, 24);
  const first = controller.snapForAsk();
  const second = controller.snapForAsk();
  control.encode.resolve();
  await auto;
  await tick();
  assert.equal(control.encodes, 1);
  assert.equal(calls.length, 1);
  assert.equal(app.getState().screens.length, 1);
  assert.equal(controller.getAssetState(calls[0].body.id), "storing");
  calls[0].stored();
  const [a, b] = await Promise.all([first, second]);
  assert.ok(a.stored && b.stored);
  assert.equal(a.card.id, b.card.id);
  assert.equal(a.card.n, 1);
  assert.deepEqual(bitmaps.map(b => b.closed), [1]);
});

test("a manual ask overtakes slow automatic OCR without a duplicate on OCR completion", async () => {
  const { controller, share, calls, control, video, app } = fixture();
  await share();
  control.inspect = Promise.withResolvers();
  const watcher = controller.watcher;
  watcher.tracker.push(sample(), performance.now() - 1500);
  await watcher.handle(video, 32, 24);
  await tick();
  assert.equal(control.inspections, 1);
  const result = await controller.snapForAsk();
  assert.equal(result.stored, true);
  control.inspect.resolve();
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(app.getState().screens.length, 1);
  assert.equal(control.encodes, 1);
});

test("aborting or timing out one waiter leaves the upload and other waiters intact", async () => {
  const { controller, calls, control, share } = fixture();
  await share();
  control.autoStore = false;
  const snap = controller.snapForAsk();
  await tick();
  const id = calls[0].body.id;
  const abort = new AbortController();
  const first = controller.waitForStored(id, abort.signal);
  abort.abort();
  assert.equal(await first, false);
  const timed = controller.waitForStored(id);
  control.timeout();
  assert.equal(await timed, false);
  assert.equal(await controller.waitForStored("unknown"), false);
  calls[0].stored();
  assert.ok((await snap).stored);
  assert.equal(await controller.waitForStored(id), true);
  assert.equal(controller.waiters.size, 0);
});

for (const stage of ["encode", "upload"]) {
  for (const change of ["crop", "meeting", "stop"]) {
    test(change + " during " + stage + " invalidates the authorized crop before POST", async () => {
      const { controller, control, calls, share, bitmaps, app } = fixture();
      await share();
      controller.setCrop({ x: 0.25, y: 0, w: 0.5, h: 1 });
      control[stage] = Promise.withResolvers();
      const snap = controller.snapForAsk();
      await tick();
      assert.deepEqual(control.region, [8, 0, 16, 24]);
      if (change === "crop") controller.setCrop({ x: 0.5, y: 0, w: 0.5, h: 1 });
      if (change === "meeting") app.setState({ meetingId: "other" });
      if (change === "stop") controller.stop();
      control[stage].resolve();
      assert.equal(await snap, null);
      await tick();
      assert.equal(calls.length, 0);
      assert.deepEqual(bitmaps.map(b => b.closed), [1]);
    });
  }
}

test("reset drains the old DELETE before another controller can store, and releases thumbnails", async () => {
  const { controller, share, app, calls, control, revoked, saved, ScreenController } = fixture();
  await share();
  const first = await controller.snapForAsk();
  control.cleanup = Promise.withResolvers();
  control.autoStore = false;
  const old = calls[0];
  const url = app.getState().thumbs[first.card.id];
  controller.reset();
  assert.ok(old.signal.aborted);
  assert.deepEqual(revoked, [url]);
  app.setState({ meetingId: "second", screens: [] });
  const next = new ScreenController();
  await share(next);
  const snap = next.snapForAsk();
  await tick();
  assert.equal(control.deletes, 1);
  assert.equal(calls.length, 1);
  const id = app.getState().screens[0].id;
  assert.equal(next.getAssetState(id), "capturing");
  control.cleanup.resolve();
  await tick();
  assert.equal(calls.length, 2);
  calls[1].stored();
  assert.ok((await snap).stored);
  old.done("old");
  assert.deepEqual([...saved], [id]);
  assert.equal(app.getState().screens[0].title, "");
  assert.equal(await controller.waitForStored(first.card.id), false);
});

test("reset wakes storage waiters even before the first stored event", async () => {
  const { controller, share, calls, control } = fixture();
  await share();
  control.autoStore = false;
  const snap = controller.snapForAsk();
  await tick();
  const waiting = controller.waitForStored(calls[0].body.id);
  controller.reset();
  assert.equal(await waiting, false);
  assert.equal(await snap, null);
  calls[0].stored();
  assert.equal(await controller.waitForStored(calls[0].body.id), false);
});

test("failed retry data is bounded by bytes and evicted previews are revoked", async () => {
  const { controller, control, app, revoked, calls } = fixture();
  control.fail = true;
  const full = new Blob([new Uint8Array(2 * 1024 * 1024)]);
  for (let i = 0; i < 13; i++) {
    await controller.addImage(full);
    await tick();
  }
  const cards = app.getState().screens;
  assert.ok(controller.retryBytes <= 24 * 1024 * 1024);
  assert.equal(controller.canRetry(cards[0].id), false);
  assert.equal(controller.canRetry(cards[12].id), true);
  assert.equal(controller.getAssetState(cards[12].id), "failed");
  assert.equal(revoked.length, 2);
  control.fail = false;
  assert.ok(controller.retry(cards[12].id));
  assert.ok(await controller.waitForStored(cards[12].id));
  assert.equal(calls.length, 14);
  controller.reset();
  assert.equal(revoked.length, 13);
  assert.equal(controller.retryBytes, 0);
});

test("failed encode closes the bitmap and a repeated frame can be retried", async () => {
  const { controller, share, control, bitmaps } = fixture();
  await share();
  control.encode = Promise.withResolvers();
  const snap = controller.snapForAsk();
  control.encode.reject(Error("encode"));
  await assert.rejects(snap, /encode/);
  control.encode = null;
  assert.ok((await controller.snapForAsk()).stored);
  assert.deepEqual(bitmaps.map(b => b.closed), [1, 1]);
});

test("processor closes skipped, failed and terminal frames exactly once", async () => {
  const { controller, share } = fixture();
  await share();
  const watcher = controller.watcher;
  const frames = Array.from({ length: 3 }, () => ({
    displayWidth: 32, displayHeight: 24, closed: 0, close() { this.closed++; },
  }));
  let index = 0;
  watcher.reader = { read: async () => ({ done: index === 2, value: frames[index++] }) };
  watcher.lastSample = -Infinity;
  watcher.automatic = () => true;
  watcher.tracker.push = () => { throw Error("sampling"); };
  let errors = 0;
  watcher.onError = () => errors++;
  await watcher.pump();
  assert.equal(errors, 1);
  assert.deepEqual(frames.map(f => f.closed), [1, 1, 1]);
});

test("server cleanup is limited to the JPEG snapshot even if a new file arrives", () => {
  const names = new Set(["scr_old.jpg", "scr_old-thumb.jpg", "other.txt"]);
  const fs = {
    readdirSync() {
      const snapshot = [...names];
      names.add("scr_new.jpg");
      return snapshot;
    },
    rmSync: (name, options) => {
      assert.ok(!options.recursive);
      names.delete(name.split("/").pop());
    },
  };
  const { clearScreens } = load("server/screens.mjs", {
    "node:fs": fs, "node:path": { default: { join: (...parts) => parts.join("/") } },
    "./config.mjs": { dataDir: "memory" }, "../src/lib/ocr-text.mjs": {},
  });
  clearScreens();
  assert.deepEqual([...names], ["other.txt", "scr_new.jpg"]);
});

test("both upload and browser vision reduce quality before scaling and honor the same hard limit", async () => {
  const attempts = [];
  let closes = 0;
  class Canvas {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() { return { drawImage() {}, fillRect() {} }; }
    async convertToBlob({ quality }) {
      attempts.push([this.width, quality]);
      return { size: this.width > 1100 ? diff.INVITE_IMAGE_BYTES + 1 : 310_000 };
    }
  }
  const image = load("src/lib/image.ts", {
    "./frame-diff.mjs": diff, "./ocr-text.mjs": {}, "./i18n": i18n,
  }, {
    OffscreenCanvas: Canvas,
    createImageBitmap: async () => ({ width: 2000, height: 1000, close() { closes++; } }),
  });
  const blob = { size: diff.INVITE_IMAGE_BYTES + 1 };
  const small = { size: diff.INVITE_IMAGE_BYTES };
  assert.equal(await image.fitInviteImage(small), small);
  assert.equal((await image.fitInviteImage(blob)).size, 310_000);
  const expected = [[2000, 0.92], [2000, 0.85], [2000, 0.78], [1568, 0.78], [1254, 0.78], [1003, 0.78]];
  assert.deepEqual(attempts, expected);
  attempts.length = 0;
  let sent;
  const pwa = load("src/web-runtime/ai-screens.ts", {
    "../lib/frame-diff.mjs": diff, "../lib/image.ts": image, "../lib/ocr-text.mjs": {},
    "../lib/providers.mjs": { parseRef: () => ({ id: "invite" }) },
    "../../server/prompts.mjs": { screenSystem: () => "", screenUser: () => "" },
    "./http.ts": { apiError: message => Error(message) },
    "./ai-shared.ts": {
      localized: (_, zh, en) => en, imageContent: value => value,
      blobToBase64: async data => String(data.size),
      runChat: async (_, config, role, system, content) => { sent = content[0]; return {}; },
    },
  });
  await pwa.describeScreen({}, { screenMode: "image", providers: [{ id: "invite", inviteExpiresAt: 1 }], resolved: {} },
    { image: "original" }, blob, () => {}, new AbortController().signal, "model");
  assert.equal(sent, "310000");
  assert.deepEqual(attempts, expected);
  assert.equal(closes, 2);
});

test("a tiny crop at the right edge never expands outside the selected area", async () => {
  const { controller, share, calls, control } = fixture();
  await share();
  controller.setCrop({ x: 31 / 32, y: 0.75, w: 1 / 32, h: 0.125 });
  assert.ok((await controller.snapForAsk()).stored);
  assert.deepEqual(control.region, [31, 18, 1, 3]);
  controller.setCrop({ x: 1, y: 0, w: 0.01, h: 1 });
  assert.equal(await controller.snapForAsk(), null);
  assert.equal(calls.length, 1);
});

test("reopening the crop picker before POST discards the pending card and its preview", async () => {
  const { controller, share, calls, control, app, revoked } = fixture();
  await share();
  control.upload = Promise.withResolvers();
  const snap = controller.snapForAsk();
  await tick();
  const id = app.getState().screens[0].id;
  app.setState({ cropOpen: true });
  control.upload.resolve();
  assert.equal(await snap, null);
  assert.equal(controller.getAssetState(id), "released");
  assert.deepEqual(app.getState().screens, []);
  assert.deepEqual(app.getState().thumbs, {});
  assert.equal(revoked.length, 1);
  assert.equal(calls.length, 0);
});

test("old automatic OCR cannot publish A after a manual B has stored", async () => {
  const { controller, share, calls, control, video, app } = fixture();
  await share();
  control.inspect = Promise.withResolvers();
  const watcher = controller.watcher;
  watcher.tracker.push(sample(), performance.now() - 1500);
  await watcher.handle(video, 32, 24);
  await tick();
  assert.equal(control.inspections, 1);
  video.pixel = 2;
  const b = await controller.snapForAsk();
  control.inspect.resolve();
  await tick();
  assert.equal((await controller.snapForAsk({ forceFresh: false })).card.id, b.card.id);
  assert.equal(app.getState().screens.length, 1);
  assert.deepEqual(calls.map(call => call.body.image), ["Ag=="]);
});

test("a screen that is no longer authorized cannot be retried after a crop change or stop", async () => {
  const { controller, control, share, revoked } = fixture();
  await share();
  control.fail = true;
  const first = await controller.snapForAsk();
  assert.equal(first.stored, false);
  assert.ok(controller.canRetry(first.card.id));
  controller.setCrop({ x: 0.25, y: 0, w: 0.5, h: 1 });
  assert.equal(controller.retry(first.card.id), false);
  const second = await controller.snapForAsk();
  controller.stop();
  assert.equal(controller.retry(second.card.id), false);
  assert.equal(controller.retryBytes, 0);
  assert.equal(revoked.length, 2);
});

test("a paste still decoding when the meeting changes does not attach to the next meeting", async () => {
  const { controller, app, calls } = fixture();
  const decode = controller.addImage(new Blob(["example"]));
  app.setState({ meetingId: "other" });
  await decode;
  await tick();
  assert.equal(calls.length, 0);
  assert.deepEqual(app.getState().screens, []);
});
