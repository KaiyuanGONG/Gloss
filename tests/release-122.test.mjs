import assert from "node:assert/strict";
import test from "node:test";
import { simultaneousEcho } from "../src/lib/echo.mjs";
import { dataRoutes, describeRoute } from "../src/lib/data-routes.mjs";

test("Dual capture suppresses exact simultaneous cross-channel echoes only", () => {
  const prior = { id: "mic1", channel: "mic", at: 1000, heardAt: 4000, en: "Total cost is 15 dollars.", captionStatus: "final" };
  const draft = { id: "sys1", text: "Total cost is 15 dollars!", wall: { start: 1300, end: 4050 } };
  const find = (row, old = prior, ch = "system") => simultaneousEcho([old], row, ch);
  assert.equal(find(draft), prior);
  assert.equal(find(draft, prior, "mic"), undefined);
  assert.equal(find(draft, { ...prior, captionStatus: "partial" }), undefined);
  assert.equal(find({ ...draft, text: "Total cost is 50 dollars." }), undefined);
  assert.equal(find({ ...draft, text: "Total cost is not 15 dollars." }), undefined);
  assert.equal(find({ ...draft, text: "Yes." }, { ...prior, en: "Yes!" }), undefined);
  assert.equal(find({ ...draft, wall: { start: 4100, end: 6000 } }), undefined);
  assert.equal(find({ ...draft, wall: { start: 2500, end: 5500 } }), undefined);
  assert.ok(find({ ...draft, text: "我们下周继续讨论" }, { ...prior, en: "我们下周继续讨论。" }));
});

test("Speech disclosure follows explicit browser, fallback, dual channel, and privacy preflight", () => {
  const provider = { id: "inv", name: "Trial", kind: "openai", inviteExpiresAt: "2030-10-10",
    invite: { profile: "direct", sources: { stt: "openai" } } };
  const config = {
    providers: [provider], inviteService: "inv", resolved: { stt: { provider: "inv", model: "gpt-transcribe" } },
    speechPipeline: "v2", sttEngine: "browser", meetingLang: "en", targetLang: "zh",
  };
  const route = (over = {}, env = {}) => dataRoutes({ ...config, ...over }, { browserSpeech: true, ...env }).routes[0];
  assert.equal(route().place, "browser");
  assert.equal(route({ sttEngine: "auto", inviteService: null, providers: [], resolved: {} }).place, "browser");
  assert.equal(route({}, { desktop: true }).place, "none");
  assert.equal(route({ meetingLang: "en-fr" }).place, "none");
  assert.match(describeRoute(route({ meetingLang: "auto" }), "en"), /unavailable/);
  assert.equal(route({ privacy: true }).place, "device");
  assert.equal(route({}, { source: "tab" }).how, "v2Hybrid");
  const dual = route({}, { source: "both" });
  assert.deepEqual(dual.parts.map(p => [p.channel, p.how]), [["mic", "browser"], ["system", "v2Hybrid"]]);
  assert.match(describeRoute(dual, "en"), /Microphone.*Google.*Computer audio.*WebSocket.*gpt-transcribe/);
});
