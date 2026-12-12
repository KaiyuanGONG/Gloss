// Only the gateway's per-minute limit is shared across live operations.
// A provider 429 or an exhausted role quota must not silence another route.
export function retrySeconds(response, error) {
  const raw = response.headers.get("Retry-After")?.trim();
  const seconds = raw && /^\d+$/.test(raw) ? Number(raw)
    : raw && /GMT$/i.test(raw) ? (Date.parse(raw) - Date.now()) / 1000
    : error?.retryAfterSeconds;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0;
}

export function rateLimitMessage(invitation, seconds, lang = "zh") {
  if (lang === "en") {
    const reason = invitation ? "This invitation reached its per-minute request limit." : "The service rate limit was reached.";
    return reason + (seconds ? ` Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.` : " Try again shortly.");
  }
  const reason = invitation ? "这份邀请已达到每分钟请求上限。" : "服务暂时限流。";
  return reason + (seconds ? `请在 ${seconds} 秒后重试。` : "请稍后重试。");
}

export function createInviteFetch() {
  // Store only a one-way fingerprint and a deadline. Never hold the token or request.
  const deadlines = new Map();
  return async function inviteFetch(fetcher, url, init) {
    const gateway = init.method === "POST" && url.match(/^(.*\/v1)\/(?:chat\/completions|audio\/transcriptions|search|realtime\/session)$/)?.[1];
    const auth = gateway && new Headers(init.headers).get("Authorization");
    if (!auth || !/^Bearer gls_[a-f0-9]{64}$/.test(auth) || !globalThis.crypto?.subtle) return fetcher(url, init);
    const fingerprint = async () => {
      const bytes = new TextEncoder().encode(gateway + "\n" + auth);
      return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).join(".");
    };
    for (const [id, until] of deadlines) if (until <= Date.now()) deadlines.delete(id);
    const key = deadlines.size ? await fingerprint() : undefined;
    init.signal?.throwIfAborted();
    const remaining = (deadlines.get(key) ?? 0) - Date.now();
    if (remaining > 0) {
      return Response.json({ error: { code: "INVITE_RATE_LIMITED" } }, {
        status: 429, headers: { "Retry-After": String(Math.ceil(remaining / 1000)) },
      });
    }
    const response = await fetcher(url, init);
    if (response.status === 429) {
      const body = await response.clone().json().catch(() => null);
      if (body?.error?.code === "INVITE_RATE_LIMITED") {
        const seconds = retrySeconds(response, body.error);
        if (seconds > 0 && seconds <= 60) deadlines.set(key ?? await fingerprint(), Date.now() + seconds * 1000);
      }
    }
    return response;
  };
}
