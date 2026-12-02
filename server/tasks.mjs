// Background jobs for chat models (glossary, summaries, minutes): the whole
// reply at once instead of a stream to the browser.
import { chat, kindOf } from "./llm.mjs";
import { modelInfo } from "./openrouter.mjs";
import { parseRef } from "../src/lib/providers.mjs";

/** Local models sometimes repeat the same short sequence of transcript rows. */
function repeatedRows(output) {
  const lines = output.slice(0, output.lastIndexOf("\n")).trimEnd().split(/\r?\n/).slice(-12);
  for (let width = 1; width <= Math.min(4, Math.floor(lines.length / 3)); width++) {
    const last = lines.slice(-width).join("\n").trim();
    if (last.length >= 5 && lines.slice(-2 * width, -width).join("\n").trim() === last &&
        lines.slice(-3 * width, -2 * width).join("\n").trim() === last) return true;
  }
  return false;
}

/** Keep local notes grounded when a small model exhausts its output or loops. */
export async function writeCheckpoint(options, entries, excerptTitle) {
  if (kindOf(options.model) !== "local") return chat(options);
  const start = performance.now();
  let output = "";
  let result;
  try {
    result = await chat({ ...options, onDelta(delta) {
      output += delta;
      if (delta.includes("\n") && repeatedRows(output))
        throw Object.assign(new Error("Repeated checkpoint rows"), { code: "REPEATED_ROWS" });
    } });
  } catch (error) {
    if (options.signal?.aborted || !["REPEATED_ROWS", "OUTPUT_LIMIT"].includes(error.code)) throw error;
    const points = entries.slice(-4).map(({ text }) => "- " + text.replace(/\s+/g, " ").trim().slice(0, 300));
    result = { text: ["TITLE: " + excerptTitle, ...points].join("\n"), model: options.model,
      totalMs: Math.round(performance.now() - start), usage: { cost: 0 } };
  }
  options.onDelta(result.text, { firstTokenMs: Math.round(performance.now() - start), model: result.model });
  return result;
}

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
  const kind = kindOf(options.model);
  const jsonMode = json && (kind === "local" || (kind === "openrouter" &&
    modelInfo(parseRef(options.model).model)?.params?.includes("response_format")));
  let tail = "";
  const request = {
    priority: "background",
    ...options,
    ...(json && kind === "local" ? { onDelta(delta, info) {
      // A small model can repeatedly emit the same JSON fields until its entire
      // output allowance is gone. Stop while the user's original draft is intact.
      tail = (tail + delta).slice(-800);
      if (/(.{32,200})\1\1/s.test(tail))
        throw Object.assign(new Error("本机模型重复生成相同内容。可以重试或更换本机模型。"), { code: "REPEATED_OUTPUT" });
      return options.onDelta?.(delta, info);
    } } : {}),
  };
  if (!jsonMode) return chat(request);
  try {
    return await chat({ ...request, extra: { response_format: { type: "json_object" } } });
  } catch (error) {
    // Older local servers can still return JSON from the prompt alone.
    if (kind !== "local" || options.signal?.aborted || ![400, 422].includes(error.status) ||
        !/response[_ ]format|json[_ ]object/i.test(error.message)) throw error;
    tail = "";
    return chat(request);
  }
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
