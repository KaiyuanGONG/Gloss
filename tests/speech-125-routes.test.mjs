import assert from "node:assert/strict";
import test from "node:test";
import { resolveV2SpeechPlan, v2SpeechRoutes } from "../src/lib/speech/v2-pipeline.mjs";

function trial({ speech, source = "OpenAI", usable = true, profile = "direct",
    expires = "2099-01-01", ...options } = {}) {
  const grant = { id: "trial", name: "Trial", usable, inviteExpiresAt: expires,
    defaults: { stt: "gpt-transcribe" }, invite: { profile, sources: { stt: source }, speech } };
  return {
    meetingLang: "en", sttPlan: "auto", inviteService: "trial", providers: [grant],
    resolved: { stt: { provider: "trial", model: "gpt-transcribe" } }, ...options,
  };
}

test("explicit speech mode controls trial realtime independently of provider labels and batch support", () => {
  const chunk = trial({ speech: { mode: "chunked", provider: "openai" }, sttPlan: "openai-only" });
  assert.equal(resolveV2SpeechPlan(chunk, { hasOpenAI: true }).mode, "chunked");
  assert.equal(v2SpeechRoutes(chunk).primary.model, "gpt-transcribe");
  const live = trial({ speech: { mode: "realtime", provider: "openai" }, source: "New label" });
  assert.equal(v2SpeechRoutes(live).plan.mode, "dual");
  assert.equal(v2SpeechRoutes(live).primary.model, "gpt-live-transcribe");
  assert.equal(v2SpeechRoutes(live).refine.model, "gpt-transcribe");
  assert.equal(v2SpeechRoutes({ ...live, sttPlan: "chunked" }).plan.mode, "chunked");
});

test("realtime capability never bypasses privacy, mainland, missing, expired or unusable grants", () => {
  const speech = { mode: "realtime", provider: "openai" };
  assert.equal(v2SpeechRoutes(trial({ speech, privacy: true })).plan.mode, "local");
  for (const options of [{ profile: "mainland" }, { usable: false }, { expires: "2001-01-01" }, { providers: [] }]) {
    const config = trial({ ...options, speech, sttPlan: "mai-hybrid" });
    assert.equal(resolveV2SpeechPlan(config, { hasOpenAI: true, mainland: false }).mode, "chunked");
    assert.equal(v2SpeechRoutes(config).plan.streamingEngine, null);
  }
});

test("old and unknown modes fall back to stable provider or the old invitation source", () => {
  const mode = opts => v2SpeechRoutes(trial(opts)).plan.mode;
  assert.equal(mode({ source: "OpenAI" }), "dual");
  assert.equal(mode({ source: " OPENAI " }), "dual");
  assert.equal(mode({ source: "", speech: {} }), "dual");
  assert.equal(mode({ source: "OpenRouter" }), "chunked");
  assert.equal(mode({ source: "custom", speech: { mode: "future", provider: "openai" } }), "dual");
  assert.equal(mode({ source: "OpenAI", speech: { mode: "future", provider: "openrouter" } }), "chunked");
  assert.equal(mode({ source: "custom", speech: { mode: "future" } }), "chunked");
});
