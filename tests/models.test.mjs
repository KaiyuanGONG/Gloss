import test from "node:test";
import assert from "node:assert/strict";
import { requestOptions } from "../server/openrouter.mjs";

test("Request parameters follow each model's catalog entry", () => {
  // Optional reasoning is switched off; temperature only where supported.
  assert.deepEqual(
    requestOptions(
      "google/gemini-2.5-flash-lite",
      { params: ["reasoning", "temperature"], reasoning: { mandatory: false } },
      96,
    ),
    { max_tokens: 96, temperature: 0, reasoning: { enabled: false } },
  );
  // Mandatory reasoning runs at the lowest effort, with room for thinking.
  assert.deepEqual(
    requestOptions(
      "anthropic/claude-opus-5.5",
      {
        params: ["reasoning"],
        reasoning: {
          mandatory: true,
          supported_efforts: ["max", "xhigh", "high", "medium", "low"],
        },
      },
      900,
    ),
    { max_tokens: 1924, reasoning: { effort: "low", exclude: true } },
  );
  assert.deepEqual(
    requestOptions(
      "openai/gpt-5-mini",
      {
        params: ["reasoning"],
        reasoning: {
          mandatory: true,
          supported_efforts: ["high", "medium", "low", "minimal"],
        },
      },
      900,
    ).reasoning,
    { effort: "minimal", exclude: true },
  );
  // No reasoning support: no reasoning switch and no extra tokens.
  assert.deepEqual(
    requestOptions(
      "meta-llama/llama-3.3-70b-instruct",
      { params: ["temperature", "top_p"] },
      500,
    ),
    { max_tokens: 500, temperature: 0 },
  );
});

test("Without catalog data the benchmarked defaults still apply", () => {
  assert.deepEqual(
    requestOptions("google/gemini-3.5-flash-lite", undefined, 900),
    {
      temperature: 0,
      max_tokens: 900,
      reasoning: { effort: "minimal", exclude: true },
    },
  );
  assert.deepEqual(
    requestOptions("google/gemini-2.5-flash-lite", undefined, 96).reasoning,
    { enabled: false },
  );
});

test("OpenRouter Sol always reserves reasoning space, even before catalog refresh", () => {
  for (const info of [undefined, { params: ["temperature"], reasoning: null }]) {
    assert.deepEqual(requestOptions("openai/gpt-6.2-sol", info, 400), {
      max_tokens: 2448, reasoning: { effort: "low", exclude: true },
    });
    assert.deepEqual(requestOptions("openai/gpt-6.2-sol", info, 400, "medium"), {
      max_tokens: 4496, reasoning: { effort: "medium", exclude: true },
    });
  }
});

test("Deep answers ask for the nearest supported effort, with room to think", () => {
  const claude = {
    params: ["reasoning", "temperature"],
    reasoning: { mandatory: true, supported_efforts: ["max", "xhigh", "high", "medium", "low"] },
  };
  assert.deepEqual(requestOptions("anthropic/claude-sonnet-5.5", claude, 900, "medium"), {
    max_tokens: 900 + 4096,
    reasoning: { effort: "medium", exclude: true },
  });
  // Only lower efforts available: step down, never up when a lower one exists.
  assert.deepEqual(
    requestOptions(
      "x/model",
      { params: ["reasoning"], reasoning: { mandatory: false, supported_efforts: ["low", "minimal"] } },
      500,
      "high",
    ).reasoning,
    { effort: "low", exclude: true },
  );
  // A model that cannot think just answers.
  assert.deepEqual(
    requestOptions("meta-llama/llama-3.3-70b-instruct", { params: ["temperature"] }, 500, "high"),
    { max_tokens: 500, temperature: 0 },
  );
  // Without catalog data the requested effort is passed through.
  assert.deepEqual(requestOptions("x/unknown", undefined, 500, "low"), {
    max_tokens: 500 + 2048,
    reasoning: { effort: "low", exclude: true },
  });
});
