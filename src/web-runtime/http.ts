import type { ErrorKind, StreamPacket } from "../lib/ai.ts";

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export function apiError(message: string, status = 400, kind: ErrorKind = "input") {
  return Object.assign(new Error(message), { status, kind });
}

export function errorBody(error: unknown) {
  const failure = error && typeof error === "object"
    ? error as { message?: string; error?: string; status?: number; kind?: ErrorKind; detail?: string; name?: string; code?: string; retryAfterMs?: number }
    : {};
  const storage = /^(QuotaExceededError|UnknownError|InvalidStateError|SecurityError)$/.test(failure.name ?? "");
  const message = storage
    ? "浏览器本地存储不可写，请检查存储空间和权限。 / Browser storage is not writable. Check storage space and permissions."
    : failure.message || failure.error || "请求失败。 / Request failed.";
  const status = failure.status && failure.status >= 400 && failure.status <= 599 ? failure.status : storage ? 507 : 500;
  return {
    status,
    error: message,
    kind: failure.kind ?? (status < 500 ? "input" : "internal") as ErrorKind,
    ...(failure.detail ? { detail: failure.detail } : {}),
    // Forward only the gateway's public machine codes, never a provider body.
    ...(typeof failure.code === "string" && /^INVITE_[A-Z_]{1,65}$/.test(failure.code) ? { code: failure.code } : {}),
    ...(Number.isFinite(failure.retryAfterMs) && Number(failure.retryAfterMs) > 0 ? { retryAfterMs: failure.retryAfterMs } : {}),
  };
}

export function isEventStream(request: Request) {
  return (request.headers.get("Accept") ?? "").includes("text/event-stream");
}

export function stream(
  signal: AbortSignal,
  work: (send: (packet: StreamPacket) => void, signal: AbortSignal) => Promise<void>,
) {
  const encoder = new TextEncoder();
  const controller = new AbortController();
  const upstream = AbortSignal.any([signal, controller.signal]);
  const body = new ReadableStream<Uint8Array>({
    start(output) {
      const abort = () => output.error(upstream.reason);
      if (upstream.aborted) { abort(); return; }
      upstream.addEventListener("abort", abort, { once: true });
      const send = (packet: StreamPacket) => {
        if (!upstream.aborted) output.enqueue(encoder.encode(`data: ${JSON.stringify(packet)}\n\n`));
      };
      void Promise.resolve().then(() => work(send, upstream)).catch((error: unknown) => {
        const { status: _, ...failure } = errorBody(error);
        send({ type: "error", ...failure });
      }).finally(() => {
        upstream.removeEventListener("abort", abort);
        if (!upstream.aborted) output.close();
      });
    },
    cancel(reason) { controller.abort(reason); },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}
