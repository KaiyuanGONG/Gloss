import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";
import { createMeetings } from "../src/web-runtime/meetings.ts";
import { sourceStamp } from "../src/lib/transcript-revision.mjs";
import { meetingMarkdown, transcriptMarkdown } from "../src/lib/meeting-markdown.mjs";

const temp = await mkdtemp(join(tmpdir(), "gloss-archive-revision-"));
process.env.GLOSS_DATA_DIR = temp;
process.env.GLOSS_LIBRARY_DIR = join(temp, "library");
const history = await import("../server/history.mjs");
const { attachArchivedMinutesRoutes } = await import("../server/archived-minutes.mjs");
test.after(async () => { await rm(temp, { recursive: true, force: true, maxRetries: 3 }); });
const at = Date.UTC(2026, 11, 12, 12);
const old = { id: "spoken", at, en: "Ship Tuesday.", revision: 1, captionStatus: "final" };
const revised = { ...old, en: "Ship Thursday.", revision: 2 };
const minutes = { title: "Shipping", decisions: ["Tuesday is booked."], summary: ["Tuesday was accepted."] };

function fixture(web, id) {
  const db = createMemoryStorage();
  const runtime = createWebRuntime({ db, fetcher() { assert.fail("unexpected provider"); } });
  const api = async (path, body) => {
    const result = await runtime.request("/api/meetings" + path, body && { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(result.ok, await result.clone().text());
    return result.json();
  };
  return {
    save: session => web ? api("", { id, session }) : history.archiveMeeting(session, id, { ui: "en" }),
    open: () => web ? api("/" + id) : history.getMeeting(id),
    async status() {
      if (web) return (await api("/" + id + "/minutes")).state;
      let state;
      attachArchivedMinutesRoutes({
        post() {},
        get(path, handler) { if (path.endsWith("/minutes")) handler({ params: { id } }, { json(data) { state = data.state; } }); },
      });
      return state;
    },
    hits: async query => (web ? await api("/search?q=" + query) : history.searchMeetings(query)).filter(h => h.meetingId === id),
    summary: async () => (web ? await api("") : history.listMeetings()).find(m => m.id === id),
    async draft(draftEmail) {
      if (web) {
        const path = "/api/meetings/" + id + "/minutes/email";
        const req = new Request("https://example.test" + path, { method: "POST" });
        const result = await createMeetings(db, {}).route(req, path, { writeMinutesEmail: draftEmail });
        return result.json();
      }
      let handler;
      attachArchivedMinutesRoutes({
        get() {},
        post(path, callback) { if (path.endsWith("/minutes/email")) handler = callback; },
      }, { draftEmail });
      let response, code = 200;
      await handler({ params: { id } }, {
        locals: { english: true }, on() {},
        status(status) { code = status; return this; },
        json(data) { response = data; },
      });
      if (code !== 200) throw Object.assign(new Error(response.error), { status: code });
      return response;
    },
    async writePostMeetingMinutes() {
      // Preserve the established JSON key order for archive signatures on both runtimes.
      const source = { entries: [{ at, kind: "speech", text: old.en }], notes: [], answers: [],
        ...(web ? { template: "meeting", participants: [] } : { participants: [], template: "meeting" }) };
      const minutesSource = createHash("sha256").update(JSON.stringify(source)).digest("hex");
      const patch = { minutes, minutesSource, minutesCoveredTo: at };
      if (!web) return history.updateArchivedMinutes(id, patch, "en");
      await db.update(["meetings"], async tx => tx.put("meetings", id, { ...await tx.get("meetings", id), ...patch }));
    },
  };
}

for (const web of [false, true]) {
  const label = web ? "PWA" : "local";
  test(label + " • provisional text is retained for review, labeled in export, never a search or prompt hit", async () => {
    const f = fixture(web, "mtg_draft_review");
    const rows = [
      { id: "partial", at: at - 2, en: "widgetomega", captionStatus: "partial" },
      { id: "closed", at: at - 1, en: "budgetzeta", captionStatus: "closed" },
      { id: "legacy", at, en: "legacyshipment" },
    ];
    await f.save({ utterances: rows });
    const data = await f.open();
    assert.equal(data.utterances.length, 3);
    for (const word of ["widgetomega", "budgetzeta"]) assert.equal((await f.hits(word)).length, 0);
    assert.equal((await f.hits("legacyshipment")).length, 1);
    assert.doesNotMatch(data.title, /widgetomega|budgetzeta/);
    const docs = meetingMarkdown(data, "en");
    assert.equal(docs.match(/Unconfirmed transcript/g)?.length, 2);
    assert.equal(transcriptMarkdown(rows, {}, "zh").match(/待确认转写/g)?.length, 2);
  });

  for (const post of [false, true]) {
    const id = "mtg_old_" + (post ? "job" : "live");
    test(label + " • a correction excludes old " + (post ? "post-meeting" : "live") + " decisions without deleting their source", async () => {
      const f = fixture(web, id);
      const scene = "meeting";
      const live = { status: "ready", data: minutes, sourceStamp: sourceStamp([old], {}, at), coveredTo: at };
      await f.save({ scene, utterances: [old], ...(!post && { minutes: live }) });
      if (post) await f.writePostMeetingMinutes();
      assert.equal(await f.status(), "ready");
      assert.ok((await f.hits("Tuesday")).some(h => h.kind === "decision"));
      assert.match(meetingMarkdown(await f.open(), "en"), /Tuesday is booked/);
      const result = await f.save({ scene, utterances: [revised] });
      const data = await f.open();
      assert.equal(data.minutes.decisions[0], minutes.decisions[0]);
      assert.equal(await f.status(), "idle");
      assert.equal((await f.hits("Tuesday")).length, 0);
      assert.ok((await f.hits("Thursday")).some(h => h.kind === "speech"));
      assert.doesNotMatch((await f.summary()).summary, /Tuesday/);
      assert.doesNotMatch(meetingMarkdown(data, "en"), /Tuesday is booked/);
      if (!web) {
        const exported = await readFile(join(process.env.GLOSS_LIBRARY_DIR, result.folder, "minutes.md"), "utf8");
        assert.doesNotMatch(exported, /Tuesday is booked/);
        const liveMeeting = history.includeCurrentMeeting([data], { meetingId: id, utterances: [revised], scene });
        assert.ok(!history.searchMeetings("Tuesday", { meetings: liveMeeting }).some(h => h.kind === "decision"));
      }
      const refreshed = { ...minutes, decisions: ["Thursday is booked."], summary: ["Thursday was accepted."] };
      await f.save({ scene, utterances: [revised], minutes: { ...live, data: refreshed, sourceStamp: sourceStamp([revised], {}, at) } });
      assert.ok((await f.hits("Thursday")).some(h => h.kind === "decision"));
    });
  }

  test(label + " • a stale email draft is rejected before generation and after in-flight edits", async () => {
    const f = fixture(web, "mtg_email_revision");
    const live = { status: "ready", data: minutes, sourceStamp: sourceStamp([old], {}, at), coveredTo: at };
    const changed = { status: 409, message: /content changed/i };
    const email = { subject: "Tuesday", body: "Booked" };
    await f.save({ utterances: [old], minutes: live });
    await assert.rejects(f.draft(async () => {
      await f.save({ utterances: [revised] });
      return { email };
    }), changed);
    await assert.rejects(f.draft(async () => assert.fail("stale draft reached provider")), changed);
    assert.equal((await f.open()).minutes.email, undefined);
    const current = { ...live, data: { ...minutes, decisions: ["Ship Thursday."] }, sourceStamp: sourceStamp([revised], {}, at) };
    await f.save({ utterances: [revised], minutes: current });
    await assert.rejects(f.draft(async () => {
      await f.save({ utterances: [revised], minutes: { ...current, data: { ...current.data, title: "Edited by user" } } });
      return { email };
    }), changed);
    const saved = await f.open();
    assert.equal(saved.minutes.title, "Edited by user");
    assert.equal(saved.minutes.email, undefined);
    const result = await f.draft(async () => ({ email: { subject: "Thursday", body: "Booked" } }));
    assert.equal(result.minutes.email.subject, "Thursday");
  });

  test(label + " • legacy minutes without provenance remain available", async () => {
    const f = fixture(web, "mtg_review_legacy");
    await f.save({ utterances: [{ en: old.en, at }], minutes: { data: minutes } });
    assert.ok((await f.hits("Tuesday")).some(h => h.kind === "decision"));
    assert.match(meetingMarkdown(await f.open(), "en"), /Tuesday is booked/);
  });

  test(label + " • an uncovered last decision requires refreshed minutes before drafting email", async () => {
    const f = fixture(web, "mtg_email_late");
    const live = { status: "ready", data: minutes, sourceStamp: sourceStamp([old], {}, at), coveredTo: at };
    const tail = { id: "tail", at: at + 100, en: "Correction: cancel that." };
    await f.save({ utterances: [old, { ...tail, captionStatus: "partial" }], minutes: live });
    assert.equal(await f.status(), "ready");
    await f.save({ utterances: [old, { ...tail, captionStatus: "final" }], minutes: live });
    assert.equal(await f.status(), "idle");
    await assert.rejects(f.draft(async () => assert.fail("stale draft reached provider")), { status: 409 });
    assert.ok(!(await f.hits("Tuesday")).some(h => h.kind === "decision"));
  });
}

test("A live export catches stale covered speech even before archiving", () => {
  const exportText = meetingMarkdown({ utterances: [revised],
    minutes: { data: minutes, coveredTo: at, sourceStamp: sourceStamp([old], {}, at) } }, "en");
  assert.doesNotMatch(exportText, /Tuesday/);
  assert.match(exportText, /Thursday/);
});
