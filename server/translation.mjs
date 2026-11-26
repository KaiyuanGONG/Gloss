import { chat, isCustomModel, isDirectModel } from "./llm.mjs";
import { apiKey } from "./config.mjs";
import { translationPromptFor } from "./prompts.mjs";
import {
  isRunawayTranslation,
  translationLimit,
  invalidTranslationMessage,
} from "../src/lib/translation-guard.mjs";

export async function translateStream({
  input,
  model,
  source = "en",
  target = "zh",
  /** Glossary and name instructions for this sentence (see glossaryInstructions). */
  extra = "",
  signal,
  send,
}) {
  const began = performance.now();
  // Local, custom, direct-Anthropic, or no-OpenRouter setups retry themselves.
  const fallback =
    model.startsWith("local/") ||
    isCustomModel(model) ||
    isDirectModel(model) ||
    !apiKey()
      ? model
      : model === "openai/gpt-4.1-mini"
        ? "google/gemini-2.5-flash-lite"
        : "openai/gpt-4.1-mini";
  for (const candidate of [model, fallback]) {
    signal?.throwIfAborted();
    let content = "";
    const attempt = new AbortController();
    const offset = performance.now() - began;
    try {
      const result = await chat({
        model: candidate,
        system: translationPromptFor(source, target) + extra,
        user: JSON.stringify({ source_text: input }),
        // Leave ample tokens; the character guard stops expansion before it is
        // sent. Ordinary translations still stream immediately.
        maxTokens: Math.min(
          4096,
          Math.max(96, translationLimit(input, target) * 2),
        ),
        signal: signal
          ? AbortSignal.any([signal, attempt.signal])
          : attempt.signal,
        onDelta(delta, info) {
          content += delta;
          if (isRunawayTranslation(input, content, target)) {
            const error = new Error(invalidTranslationMessage);
            error.code = "TRANSLATION_EXPANSION";
            throw error;
          }
          send({
            type: "delta",
            delta,
            ...info,
            firstTokenMs: Math.round(offset + info.firstTokenMs),
          });
        },
      });
      return {
        ...result,
        firstTokenMs: Math.round(offset + result.firstTokenMs),
        totalMs: Math.round(performance.now() - began),
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!["TRANSLATION_EXPANSION", "OUTPUT_LIMIT"].includes(error.code))
        throw error;
      // Clear even a prefix that was already displayed; never append a retry to it.
      send({ type: "reset" });
      if (candidate === fallback) throw new Error(invalidTranslationMessage);
    } finally {
      attempt.abort();
    }
  }
}
