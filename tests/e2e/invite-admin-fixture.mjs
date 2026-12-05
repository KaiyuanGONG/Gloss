// An invitation gateway with administration on a local port, for the admin
// page tests and screenshots: a clock the test can move, fakes for every
// outside service (models, OpenRouter's key check, the mail service), and
// optionally invitations in every state with applications and an alert.
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openAdminAuth } from "../../server/invite-admin-auth.mjs";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { tempDir } from "./helpers.mjs";

export const DAY = 86_400_000;
const MAIL_FROM = "trial@meetgloss.test";
const TRIAL_PAGE = "https://try.meetgloss.test/v1";

/**
 * @param {{ applications?: boolean, mainland?: boolean, router?: object | null, failMail?: number, mailStatusError?: number }} [options]
 *   `router`: what OpenRouter's key check answers (null: it fails); `failMail`: how many mails to applicants fail first.
 *   `mailStatusError`: rejection status for Resend delivery lookups.
 */
export async function adminFixture({ applications = true, mainland = true, router = { limit: 10, limit_remaining: 6.4 }, failMail = 0, mailStatusError = 0 } = {}) {
  let now = Date.now();
  const file = path.join(tempDir("invite-admin"), "access.sqlite");
  const store = openInviteStore(file, { now: () => now });
  const auth = openAdminAuth(":memory:");
  const outbox = [];
  const mailStatusRequests = [];
  const mailEvents = new Map();
  let mailFailures = failMail;
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  server.on("request", createInviteGateway({
    store,
    upstreamKey: "fixture-openrouter",
    upstreams: { openai: "fixture-openai", gemini: "fixture-gemini", anthropic: "fixture-anthropic" },
    directModels: { stt: "openai::gpt-transcribe", chat: "gemini::gemini-3.5-flash-lite", deep: "anthropic::claude-sonnet-5-5" },
    mainlandEnabled: mainland,
    async upstreamFetch(url) {
      if (String(url).endsWith("/key")) return router ? Response.json({ data: router }) : new Response("unavailable", { status: 503 });
      return Response.json({ error: { message: "This fixture has no model behind it." } }, { status: 500 });
    },
    admin: { auth, publicAddress: origin + "/v1" },
    ...(applications ? {
      applications: {
        publicAddress: TRIAL_PAGE, sender: MAIL_FROM, signingKey: "a".repeat(64), resendKey: "fixture-resend",
        async fetch(url, init) {
          if (init?.method !== "POST") {
            const id = decodeURIComponent(new URL(url).pathname.split("/").at(-1));
            mailStatusRequests.push(id);
            if (mailStatusError) return Response.json({ message: "Lookup is unavailable." }, { status: mailStatusError });
            if (!mailEvents.has(id)) return Response.json({ message: "Mail not found." }, { status: 404 });
            return Response.json({ id, last_event: mailEvents.get(id) });
          }
          const mail = JSON.parse(init.body);
          mail.idempotencyKey = new Headers(init.headers).get("Idempotency-Key");
          outbox.push(mail);
          if (mailFailures > 0 && !mail.to.includes(MAIL_FROM)) {
            mailFailures--;
            return Response.json({ message: "The fixture mail service is down." }, { status: 503 });
          }
          mail.id = "message-" + outbox.length;
          mailEvents.set(mail.id, "sent");
          return Response.json({ id: mail.id });
        },
      },
    } : {}),
  }));

  let cookie = "";
  const request = (route, body) => fetch(origin + route, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { Origin: origin, "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  async function signIn() {
    if (cookie) return;
    const response = await request("/v1/admin/api/login", { password: auth.issueLogin().code });
    if (!response.ok) throw new Error("The fixture could not sign in: " + response.status);
    cookie = response.headers.get("set-cookie").split(";", 1)[0];
  }
  /** Issues through the admin API, so policies and limits are the real ones. */
  async function issue({ label = "", profile, limits, count = 1 } = {}) {
    await signIn();
    const response = await request("/v1/admin/api/invitations", { label, profile, limits, count, requestId: randomUUID() });
    if (response.status !== 201) throw new Error("The fixture could not issue: " + (await response.text()));
    const body = await response.json();
    return body.items ?? [body];
  }
  /** Activates an invitation as if its user had opened it `ago` milliseconds back. */
  async function activate(invite, ago = 0) {
    const was = now;
    now -= ago;
    try {
      const response = await request("/v1/invites/redeem", { code: invite.code, token: "gls_" + randomUUID().replaceAll("-", "").repeat(2) });
      if (!response.ok) throw new Error("The fixture could not activate: " + (await response.text()));
    } finally { now = was; }
  }
  const db = new DatabaseSync(file);
  const setUsage = db.prepare(`UPDATE invitations SET speech_ms=?, answers=?, deep_answers=?, requests=?,
    reported_micros=?, estimated_micros=?, priced_requests=?, reserved_micros=? WHERE id=?`);
  /** Sets what an invitation has used. */
  function use(invite, { minutes = 0, answers = 0, deep = 0, requests = 0, reported = 0, estimated = 0, priced = 0, reserved = 0 } = {}) {
    setUsage.run(Math.round(minutes * 60_000), answers, deep, requests, reported, estimated, priced, reserved, invite.id);
  }
  const revoke = async (invite) => {
    await signIn();
    const response = await request(`/v1/admin/api/invitations/${invite.id}/revoke`, {});
    if (!response.ok) throw new Error("The fixture could not revoke.");
  };
  const apply = (email, region = "other") => fetch(origin + "/v1/invites/apply", {
    method: "POST", headers: { Origin: new URL(TRIAL_PAGE).origin, "Content-Type": "application/json" }, body: JSON.stringify({ email, region }),
  });

  /** Invitations in every state, applications in every state, and a payment alert. */
  async function populate() {
    // Issued before invitations had their own limits: no policy, only the request cap.
    const legacy = store.issue("升级前签发的老邀请");
    await activate(legacy, 5 * DAY);
    use(legacy, { minutes: 12.5, answers: 7, requests: 64, reported: 41_000, estimated: 3_000, priced: 20 });
    const [revoked] = await issue({ label: "已离职的同事" });
    await activate(revoked, 2 * DAY);
    use(revoked, { minutes: 8, answers: 4, requests: 31, reported: 18_200, priced: 12 });
    await revoke(revoked);
    const [ended] = await issue({ label: "上周的客户演示" });
    await activate(ended, 9 * DAY);
    use(ended, { minutes: 96, answers: 41, deep: 6, requests: 812, reported: 1_412_000, estimated: 96_000, priced: 655 });
    if (mainland) {
      const [shanghai] = await issue({ label: "上海办公室 · 王老师", profile: "mainland" });
      await activate(shanghai, 2.2 * DAY);
      use(shanghai, { minutes: 51, answers: 23, deep: 2, requests: 340, reserved: 71_000, estimated: 52_000, priced: 300 });
    }
    const [busy] = await issue({ label: "Charlotte · 法语周会" });
    await activate(busy, 4.4 * DAY);
    use(busy, { minutes: 104, answers: 50, deep: 9, requests: 1_206, reported: 2_310_000, estimated: 180_000, priced: 1_100 });
    const [ending] = await issue({ label: "Benoît · 季度复盘" });
    await activate(ending, 6.7 * DAY);
    use(ending, { minutes: 37, answers: 12, deep: 1, requests: 402, reported: 512_000, priced: 380 });
    const [fresh] = await issue({ label: "市场部 · 周一产品评审会试用 · 需要给两位同事各开一个账号，方便对比直连和大陆两条路线的延迟和效果", limits: { speechMinutes: 240, answers: 120, deepAnswers: 20 } });
    await activate(fresh, 0.3 * DAY);
    use(fresh, { minutes: 6, answers: 3, requests: 48, reported: 61_000, priced: 40 });
    await issue({ label: "", count: 2 });
    await issue({ label: "小陈 · 面试练习" });
    if (applications) {
      await apply("wang.lei@example.cn", "mainland");
      await apply("sophie.martin@example.fr", "other");
      await apply("a.very.long.address.for.testing.wrapping@department.example-university.edu", "other");
      await apply("li.na@example.cn", "mainland");
      const list = store.listApplications();
      const sent = list.find((item) => item.email === "li.na@example.cn");
      await request(`/v1/admin/api/applications/${sent.id}/approve`, { profile: mainland ? "mainland" : "direct" });
    }
    store.noteUpstreamPayment("openrouter");
  }

  return {
    origin,
    store,
    auth,
    outbox,
    mailStatusRequests,
    setMailEvent(id, event) {
      if (!mailEvents.has(id)) throw new Error("Unknown fixture mail: " + id);
      mailEvents.set(id, event);
    },
    clock: { now: () => now, advance(ms) { now += ms; } },
    issue, activate, use, revoke, apply, populate,
    /** The address the launcher opens: the admin page with a fresh one-time login code. */
    launcherUrl: () => origin + "/v1/admin#login=" + auth.issueLogin().code,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
      auth.close();
      store.close();
    },
  };
}
