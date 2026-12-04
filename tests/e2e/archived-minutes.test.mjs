import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);
test("archive precedes minutes, failed background work is retryable from replay, duplicate clicks share one job", {
  skip: !browser && "browser unavailable", timeout: 60000,
}, async () => {
  const provider = await fakeProvider();
  let gate = Promise.withResolvers(), entered = Promise.withResolvers(), calls = 0;
  const proxy = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (req.url.endsWith("/chat/completions") && body.includes("minutes of a meeting")) {
      calls++;
      entered.resolve();
      const succeed = await gate.promise;
      if (!succeed) { res.writeHead(400, { "Content-Type":"application/json" }); res.end(JSON.stringify({error:{message:"fixture failure"}})); return; }
    }
    const upstream = await fetch(provider.url.replace(/\/v1$/, "") + req.url, {
      method:req.method, headers:{"Content-Type":"application/json"}, ...(body && {body}) });
    res.writeHead(upstream.status, {"Content-Type":upstream.headers.get("content-type")});
    res.end(Buffer.from(await upstream.arrayBuffer()));
  }).listen(0,"127.0.0.1");
  await once(proxy,"listening");
  const id = "mtg_archive_minutes_01";
  const now = Date.now();
  const session = { meetingId:id, source:"mic", title:"Archive-first fixture", screens:[],
    utterances:[{id:"u1",at:now,en:"We will start Monday.",zh:"下周一开始。",status:"final"},
      {id:"u2",at:now+1000,en:"Tell the project lead.",zh:"通知项目负责人。",status:"final"}],
    speakers:{B:{name:"Lin"}}, checkpoints:[{status:"ready", from:now,to:now+1000,title:"THEM-B 开工",points:["THEM-C 跟进"]}], answers:[] };
  const local = await startGloss({ url:"http://127.0.0.1:"+proxy.address().port+"/v1" },
    { autoMinutes:true }, {extraFiles:{"session.json":session} });
  const { page, close } = await openApp(browser, local.url);
  try {
    await page.locator("header").getByRole("button",{name:"结束",exact:true}).click();
    await page.locator("[data-end-meeting] [data-action=save-meeting]").click();
    await page.locator("[data-end-meeting]").waitFor({state:"hidden"});
    await entered.promise;
    const [saved] = await local.api("/api/meetings");
    const folder = path.join(local.library,saved.folder);
    const transcript = readFileSync(path.join(folder,"transcript.md"),"utf8");
    assert.match(transcript,/Lin 开工/);
    assert.match(transcript,/说话人 C 跟进/);
    assert.equal((await local.api("/api/meetings/"+id)).minutes,null);
    assert.equal((await local.api("/api/meetings/"+id+"/minutes")).state,"pending");
    gate.resolve(false);
    await page.locator("header").getByRole("radio",{name:"会议库"}).click();
    await page.locator("[data-library-row="+id+"] [data-action=open-meeting]").click();
    await page.getByRole("tab",{name:"会后整理"}).click();
    const retry=page.getByRole("button",{name:"重试会后整理"});
    await retry.waitFor();
    gate=Promise.withResolvers(); entered=Promise.withResolvers();
    await retry.click();
    await entered.promise;
    const duplicate=await fetch(local.url+"/api/meetings/"+id+"/minutes",{method:"POST"});
    assert.equal(duplicate.status,202);
    assert.equal(calls,2);
    gate.resolve(true);
    await page.getByText("对方有 140 名坐席，预算上限每年 19 万美元。").first().waitFor();
    const finished=await local.api("/api/meetings/"+id);
    assert.equal(finished.utterances.length,2);
    assert.equal(finished.minutes.title,"Northline 企业版洽谈");
    assert.equal(readFileSync(path.join(folder,"transcript.md"),"utf8"),transcript);
    assert.match(readFileSync(path.join(folder,"minutes.md"),"utf8"),/行动项/);
    assert.equal((await fetch(local.url+"/api/meetings/"+id+"/minutes",{method:"POST"})).status,200);
    assert.equal(calls,2);
  } finally { gate.resolve(false); await close(); await local.stop(); proxy.closeAllConnections(); await new Promise(resolve=>proxy.close(resolve)); }
});
