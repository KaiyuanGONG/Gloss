import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
const root = mkdtempSync(path.join(tmpdir(), "gloss-minutes-test-"));
process.env.GLOSS_DATA_DIR = root;
process.env.GLOSS_LIBRARY_DIR = path.join(root, "library");
const { writeMeetingMinutes, writeMinutesEmail, minutesFailureReason } = await import("../server/archived-minutes.mjs");
const { meetingMarkdown, meetingFiles } = await import("../src/lib/meeting-markdown.mjs");
test.after(() => rmSync(root, { recursive: true, force: true }));

test("archived failures distinguish length, connectivity, access, allowance, throttling and disk errors", () => {
  for (const [error, reason] of [[{ code:"OUTPUT_LIMIT" }, "length"], [{ name:"TimeoutError" }, "network"],
    [{ kind:"config", status:401 }, "access"], [{ status:402 }, "quota"], [{ status:429 }, "rate"],
    [{ code:"ENOSPC" }, "storage"], [{ status:502 }, "model"]]) assert.equal(minutesFailureReason(error),reason);
});

const shortMeeting = { entries: [{ at: 1000, kind: "speech", who: "me", text: "Ship on Monday." },
  { at: 2000, kind: "speech", who: "them", spk: "B", text: "Agreed." }],
  config: { minutesModel: "fixture", meetingLang: "en", targetLang: "zh", deepEffort: "high", myNames: [], scene: "general" } };
const cutoff = () => Object.assign(new Error("limited"), { code: "OUTPUT_LIMIT" });

test("a full JSON response hitting its output limit is regenerated as separate notes and email", async () => {
  const requests = [];
  const result = await writeMeetingMinutes(shortMeeting, { async completeJson(request) {
    requests.push(request);
    if (requests.length === 1) throw cutoff();
    assert.equal(request.effort, "none");
    assert.match(request.user, /Ship on Monday.*Agreed/s);
    if (requests.length === 2) {
      assert.doesNotMatch(request.system, /email/i);
      return { data: { summary: ["周一发布"], actions: [{owner: "THEM-B", task: "准备发布"}] }, model: "fixture" };
    }
    assert.match(request.system, /only the follow-up email/);
    return { data: { email: {body:"Let's ship on Monday."}, emailTranslation: {body:"周一发布。"} }, model:"fixture" };
  } });
  assert.equal(requests.length, 3);
  assert.equal(result.data.summary[0], "周一发布");
  assert.equal(result.data.actions[0].owner, "", "an unconfirmed voice is not an assigned owner");
  assert.equal(result.data.email.body, "Let's ship on Monday.");
  assert.equal(result.data.emailTranslation.body, "周一发布。");
  assert.equal(result.usage, undefined);
});

test("persistent truncation and access or quota errors surface without retry loops", async () => {
  for (const [failures, reason] of [[[cutoff(), cutoff()], "length"], [[{status:403}], "access"],
    [[cutoff(), {status:402}], "quota"]]) {
    let calls = 0;
    await assert.rejects(writeMeetingMinutes(shortMeeting, { async completeJson() { throw failures[calls++]; } }),
      error => minutesFailureReason(error) === reason);
    assert.equal(calls, failures.length);
  }
});

test("long minutes use checkpoints and summarize every uncovered block in order before final synthesis", async () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({ at: 1000 + i, kind:"speech", spk: "B", who: "them",
    text: "M" + String(i).padStart(2, "0") + " " + "长".repeat(900) }));
  const notes = [{ from:1000, to:1011, title:"Early decisions", points:["Launch on Monday."] }];
  const batches = [];
  let final = "";
  const result = await writeMeetingMinutes({ entries, notes, participants:[{ id:"B", name:"Lin" }],
    config:{ minutesModel:"fixture", meetingLang:"en", targetLang:"zh", deepEffort:"none", myNames:[], scene:"general" } }, {
    complete: async ({user}) => { batches.push(user); return { text:(user.match(/M\d\d|Launch on Monday\./g) ?? []).join(" "), usage:{ input:1, output:2, cost:0 } }; },
    completeJson: async ({user}) => { final=user; return {data:{summary:["Meeting"]}, model:"fixture", usage:{ input:1, output:2, cost:0 }}; },
  });
  assert.ok(batches.length > 1);
  assert.ok(batches.every(p => p.length <= 12000));
  assert.match(final, /Launch on Monday\..*M12.*M59/s);
  assert.match(final, /B = Lin/);
  assert.doesNotMatch(batches.join(" "), /M01 /);
  for (let i=12;i<60;i++) assert.match(final,new RegExp("M"+i));
  assert.equal(result.usage.input, 1 + batches.length);
});

test("exports resolve speaker references in notes, actions and email, keeping both utterances of a joined translation", () => {
  const m = { title:"Trial", startedAt:0, endedAt:1, speakers:{B:{name:"Lin"}}, screens:[], answers:[],
    utterances:[{at:0,en:"no company",zh:"旧译文",translatedWithNext:true},{at:1,en:"sorry, a nonprofit",zh:"合译后的完整句"}],
    checkpoints:[{from:0,to:1,title:"THEM-B发言",points:["SPEAKER-C 记录"]}],
    minutes:{ summary:["THEM-B认为可行"], actions:[{owner:"THEM-B",task:"联络 SPEAKER-C"}],
      email:{subject:"THEM-B 的建议",body:"SPEAKER-C 会回复。"} } };
  for (const text of [meetingMarkdown(m), Object.values(meetingFiles(m)).join("\n")]) {
    assert.match(text,/Lin发言/);
    assert.match(text,/对方 记录/);
    assert.match(text,/no company.*sorry, a nonprofit.*合译后的完整句/s);
    assert.doesNotMatch(text,/旧译文|THEM-B|SPEAKER-C|说话人 [A-H]/);
  }
});

test("generated minutes, intermediate summaries and email use only confirmed participant names", async () => {
  const participants = [{ id:"B", name:"Lin", confirmed:true }, { id:"C", name:"unused", confirmed:false }];
  const notes = [{ from:1, to:2, title:"THEM-B", points:["说话人 C"] }];
  const entries = Array.from({ length:8 }, (_, i) => ({
    at:100 + i, kind:"speech", who:"them", spk:"B", text:"Hello " + "x".repeat(2500),
  }));
  const data = { title:"THEM-B", summary:["今天说话人 C同意"], decisions:["SPEAKER-B"], open:["SPEAKER-C"],
    actions:[{ owner:"THEM-B", task:"SPEAKER-C review", dueText:"THEM-A" }, { owner:"SPEAKER-C", task:"Review" }],
    email:{ subject:"THEM-B", body:"SPEAKER-C replies" }, emailTranslation:{ body:"说话人 B" } };
  const prompts = [];
  const run = {
    async complete({ user }) { prompts.push(user); return { text:"THEM-B condensed, SPEAKER-C" }; },
    async completeJson({ user }) { prompts.push(user); return { data }; },
  };
  const result = await writeMeetingMinutes({ ...shortMeeting, entries, participants, notes }, run);
  const mail = await writeMinutesEmail({ config:shortMeeting.config, minutes:data, participants, notes }, run);
  assert.ok(prompts.length >= 4);
  assert.match(prompts.at(-2), /Lin condensed/);
  assert.equal(result.data.actions[0].owner, "Lin");
  assert.equal(result.data.actions[1].owner, "");
  assert.equal(mail.email.subject, "Lin");
  assert.equal(mail.emailTranslation.body, "Lin");
  assert.doesNotMatch(JSON.stringify({ prompts, result, mail }), /THEM-[A-H]|SPEAKER-[A-H]|说话人\s*[A-H]|unused/);
});
