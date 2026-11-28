// Background jobs for chat models (glossary, summaries, minutes): the whole
// reply at once instead of a stream to the browser.
import { chat, kindOf } from "./llm.mjs";
import { modelInfo } from "./openrouter.mjs";
import { parseRef } from "../src/lib/providers.mjs";

/** The first JSON object in a model's reply, tolerating code fences and stray text. */
export function parseJsonLoose(text) {
  const body = String(text).replace(/```(?:json)?/gi, "");
  const start = body.indexOf("{"),
    end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("模型没有返回有效的 JSON。");
  const raw = body.slice(start, end + 1);
  try {
    return JSON.parse(raw);
  } catch {
    // Trailing commas are the usual slip.
    try {
      return JSON.parse(raw.replace(/,\s*([}\]])/g, "$1"));
    } catch {
      throw new Error("模型返回的 JSON 无法解析，请重试或换一个模型。");
    }
  }
}

/**
 * Runs a chat model to the end. `json` asks OpenRouter models that support
 * it for a JSON object; the prompt must still describe the shape.
 * @param {Parameters<typeof chat>[0] & { json?: boolean }} options
 */
export async function complete({ json = false, ...options }) {
  const jsonMode =
    json &&
    kindOf(options.model) === "openrouter" &&
    modelInfo(parseRef(options.model).model)?.params?.includes("response_format");
  return chat({
    ...options,
    ...(jsonMode ? { extra: { response_format: { type: "json_object" } } } : {}),
  });
}

/** `complete` plus parsing, with one retry when the JSON is broken. */
export async function completeJson(options) {
  let result = await complete({ ...options, json: true });
  try {
    return { ...result, data: parseJsonLoose(result.text) };
  } catch {
    options.signal?.throwIfAborted();
    const first = result.usage;
    result = await complete({ ...options, json: true });
    const usage =
      first && result.usage
        ? {
            ...result.usage,
            input: first.input + result.usage.input,
            output: first.output + result.usage.output,
            cost:
              first.cost !== undefined && result.usage.cost !== undefined
                ? first.cost + result.usage.cost
                : result.usage.cost,
          }
        : result.usage;
    return { ...result, usage, data: parseJsonLoose(result.text) };
  }
}
