// What went wrong, sorted by what the user can do about it. Every error
// response and every SSE error event carries a `kind`:
//   config    a key is missing or invalid, credit ran out, no such model
//   network   the service cannot be reached, or took too long
//   provider  the service answered with a failure (rate limit, 5xx, bad output)
//   input     the request itself is not acceptable
//   internal  a bug in Gloss; logged, and never shown as it is
import { appendFileSync, fstatSync, statSync } from "node:fs";
import path from "node:path";
import { dataDir, knownKeys } from "./config.mjs";

export const INTERNAL_MESSAGE = "Gloss 内部出错了，已记录。";
const KINDS = new Set(["config", "network", "provider", "input", "internal"]);

const HIDDEN = "***";
/**
 * Text that came from a service or an error, with keys blanked out. A service
 * may echo the key it was sent ("Invalid key sk-…"), and such text goes to
 * the page and to the log; both may end up in a screenshot or a bug report.
 * @param {unknown} text
 */
export function redact(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  try {
    for (const key of knownKeys()) out = out.split(key).join(HIDDEN);
  } catch {
    /* secrets.json unreadable: the patterns below still apply */
  }
  return out
    .replace(/\b(Bearer)\s+[^\s"',;]+/gi, `$1 ${HIDDEN}`)
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, HIDDEN);
}

/** An error of a known kind. */
export function fail(kind, message, extra = {}) {
  return Object.assign(new Error(message), { kind }, extra);
}

/** A mistake in the program, not something a person or a service did. */
function isBug(error) {
  return (
    error instanceof ReferenceError ||
    error instanceof SyntaxError ||
    error instanceof RangeError ||
    (error instanceof TypeError && error.message !== "fetch failed") ||
    // File system and process failures (ENOSPC, EACCES, …).
    typeof error?.syscall === "string"
  );
}

/** `fallback` is the kind of an error that says nothing else about itself. */
export function errorKind(error, fallback = "input") {
  if (KINDS.has(error?.kind)) return error.kind;
  // A request body that could not be read (express.json, multer).
  if (typeof error?.type === "string" && error.type.startsWith("entity.")) return "input";
  if (isBug(error)) return "internal";
  if (error?.name === "TimeoutError" || error?.name === "AbortError" || error?.message === "fetch failed")
    return "network";
  const status = Number(error?.status);
  if (status >= 400) {
    if ([401, 402, 403, 404].includes(status)) return "config";
    if (status === 400 && /model/i.test(error.message) && /not (a )?(valid|found)|no such|does not exist|unknown/i.test(error.message))
      return "config";
    return "provider";
  }
  return fallback;
}

/** Marks an error with its kind where the context is known (a model call, OCR). */
export function withKind(error, fallback) {
  if (error && typeof error === "object" && !KINDS.has(error.kind)) {
    try {
      error.kind = errorKind(error, fallback);
    } catch {
      /* a frozen error keeps the default */
    }
  }
  return error;
}

function message(error) {
  if (error.name === "TimeoutError") {
    if (error.stalled === "first") return "模型 25 秒内没有开始回答，自动重试一次后仍无响应。请稍后再试，或在模型设置中切换。";
    if (error.stalled === "gap") return "模型回答到一半停住了，请重试。";
    return "模型响应超时，请重试或在模型设置中切换。";
  }
  if (error.message === "fetch failed") return "无法连接模型服务，请检查网络或代理后重试。";
  return error.message || "请求失败";
}

// The start scripts send stderr to this same file; a second handle appending
// to it would be overwritten by the first, so then stderr is the way in.
function record(entry) {
  const file = path.join(dataDir, "server-error.log");
  try {
    const out = fstatSync(2),
      log = statSync(file);
    if (out.isFile() && out.ino === log.ino && out.dev === log.dev) return void process.stderr.write(entry);
  } catch {
    /* no log yet, or stderr is not a file */
  }
  try {
    appendFileSync(file, entry, "utf8");
  } catch {
    process.stderr.write(entry);
  }
}

/**
 * What to tell the browser about an error: the HTTP status and the body
 * (also the fields of an SSE error event). Bugs are logged with their stack.
 * @param {string} where e.g. "POST /api/transcribe"
 */
export function describeError(error, where = "") {
  const kind = errorKind(error);
  const code = typeof error?.code === "string" && /^INVITE_[A-Z_]{1,65}$/.test(error.code) ? error.code : undefined;
  if (kind !== "internal") return { status: 400, body: { error: redact(message(error)), kind, ...(code ? { code } : {}) } };
  const stack = redact(String(error?.stack || error));
  record(`[${new Date().toISOString()}] ${where}\n${stack}\n\n`);
  return {
    status: 500,
    body: {
      error: INTERNAL_MESSAGE,
      kind,
      detail: [where, ...stack.split("\n").slice(0, 6)].filter(Boolean).join("\n"),
    },
  };
}
