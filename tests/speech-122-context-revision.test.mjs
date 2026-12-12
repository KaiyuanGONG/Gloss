import assert from "node:assert/strict";
import test from "node:test";
import { TranscriptAssembler, canReuseRowTranslation } from "../src/lib/speech/assembler.mjs";
import { TranslationService } from "../src/lib/speech/translation-service.mjs";

const source = "We do not want to go there at this time.";

test("an identical context-free quality retry is skipped without accepting or caching suspect output", async () => {
  for (const reply of ["我们现在不想去。", "短", "", "太长".repeat(300)]) {
    const calls = [];
    const service = new TranslationService({
      fallbackModel: "",
      transport: async request => { calls.push(request); return [reply]; },
    });
    const result = await service.translate({ sentences: [source], context: [" "] });
    assert.equal(calls.length, 1);
    assert.equal(result.status, "incomplete");
    assert.equal(result.guard.retried, false);
    assert.equal(result.text, reply.length > 100 ? "" : reply);
    assert.equal(service.cacheSize, 0);
    await service.translate({ sentences: [source] });
    assert.equal(calls.length, 2, "manual retry remains possible");
  }
});

test("a transport failure may try the configured fallback, but short output cannot repeat that model unchanged", async () => {
  const models = [];
  const service = new TranslationService({
    primaryModel: "one", fallbackModel: "two",
    transport: async ({ model }) => {
      models.push(model);
      if (model === "one") throw Error("offline");
      return ["短"];
    },
  });
  const result = await service.translate({ sentences: [source] });
  assert.deepEqual(models, ["one", "two"]);
  assert.equal(result.status, "incomplete");
});

const before = "The team agreed to deploy the blue module and not the green module during the next review on Thursday.";
const after = before.replace("blue module and not the green", "green module and not the blue");
function event(id, text, source = "stream", rev = 1) {
  const start = id * 4000;
  return { type: "final", segmentId: "test:mic:" + id, rev, source, text, span: { start, end: start + 3000 } };
}
function fixture(transport) {
  const calls = [];
  const a = new TranscriptAssembler({
    bus: null,
    translationService: new TranslationService({
      fallbackModel: "",
      transport: request => {
        calls.push(request);
        return transport(request.payload.sentences[0], request.payload.context?.at(-1));
      },
    }),
  });
  return { a, calls };
}

test("a negated edit cannot reuse opposite instructions even if the same negation remains", async () => {
  assert.equal(canReuseRowTranslation(before, after), false);
  assert.equal(canReuseRowTranslation("我们在下次会议中不批准绿色模块上线。", "我们在下次会议中不批准蓝色模块上线。"), false);
  assert.equal(canReuseRowTranslation(before, "Uh, " + before.toLowerCase()), true);
  const { a, calls } = fixture(text => [text === before
    ? "团队同意在下周四的下一次评审中部署蓝色模块并不部署绿色模块。"
    : "团队同意在下周四的下一次评审中部署绿色模块并不部署蓝色模块。"]);
  a.push(event(1, before));
  await a.drainTranslations();
  a.push(event(1, after, "refine"));
  await a.drainTranslations();
  assert.equal(calls.length, 2);
  assert.match(a.getRows()[0].translation.text, /不部署蓝色模块/);
});

const old = "The port is on the coast.";
const corrected = "The port is on the network.";
const pronoun = "It is closed.";
function model(text, previous) {
  return [text === pronoun ? (previous === old ? "港口已关闭。" : "端口已关闭。") : "这是测试译文。"];
}
for (const sameSegment of [false, true]) {
  test("one adjacent pronoun is corrected once after antecedent refinement, same segment = " + sameSegment, async () => {
    const { a, calls } = fixture(model);
    const join = text => sameSegment ? text + " " + pronoun : text;
    a.push(event(1, join(old)));
    if (!sameSegment) a.push(event(2, pronoun));
    a.push(event(3, "It is quiet."));
    await a.drainTranslations();
    assert.equal(a.getRows()[1].translation.text, "港口已关闭。");
    a.push(event(1, join(corrected), "refine"));
    a.push(event(1, join(corrected), "refine", 2));
    if (!sameSegment) a.push(event(2, pronoun, "refine"));
    await a.drainTranslations();
    assert.equal(a.getRows()[1].translation.text, "端口已关闭。");
    assert.deepEqual(calls.map(c => c.payload.sentences[0]), [old, pronoun, "It is quiet.", corrected, pronoun]);
    assert.deepEqual(calls.at(-1).payload.context, [corrected]);
  });
}

test("a revised antecedent cancels a stale pronoun result even when its source is unchanged", async () => {
  let release;
  const { a, calls } = fixture((text, prev) => text === pronoun && prev === old
    ? new Promise(resolve => { release = resolve; }) : model(text, prev));
  a.push(event(1, old));
  a.push(event(2, pronoun));
  a.push(event(1, corrected, "refine"));
  release(["港口已关闭。"]);
  await a.drainTranslations();
  assert.equal(calls[1].signal.aborted, true);
  assert.equal(a.getRows()[1].translation.text, "端口已关闭。");
});

test("live increments, cosmetic refinements, and unrelated adjacent sentences do not refresh translations", async () => {
  for (const [next, change, origin] of [
    [pronoun, corrected, "stream"], [pronoun, "Uh, the port is on the coast.", "refine"],
    ["Lunch is ready.", corrected, "refine"],
  ]) {
    const { a, calls } = fixture(model);
    a.push(event(1, old));
    a.push(event(2, next));
    await a.drainTranslations();
    a.push(event(1, change, origin, 2));
    await a.drainTranslations();
    assert.equal(calls.filter(c => c.payload.sentences[0] === next).length, 1);
  }
});

test("the ordinary sentence correction wins when both the reference and the preceding sentence change", async () => {
  const { a, calls } = fixture(model);
  a.push(event(1, old + " " + pronoun));
  await a.drainTranslations();
  a.push(event(1, corrected + " It is open.", "refine"));
  await a.drainTranslations();
  assert.deepEqual(calls.map(c => c.payload.sentences[0]), [old, pronoun, corrected, "It is open."]);
  assert.deepEqual(calls.at(-1).payload.context, [corrected]);
});

test("a failed translation remains available for manual retry when only its prior sentence changes", async () => {
  const { a, calls } = fixture((text, prev) => {
    if (text === pronoun) throw Error("offline");
    return model(text, prev);
  });
  a.push(event(1, old));
  a.push(event(2, pronoun));
  await a.drainTranslations();
  a.push(event(1, corrected, "refine"));
  await a.drainTranslations();
  assert.equal(a.getRows()[1].translation.status, "error");
  assert.equal(calls.filter(c => c.payload.sentences[0] === pronoun).length, 1);
});

test("a Chinese reference can follow an updated Chinese antecedent without touching subsequent rows", async () => {
  const calls = [];
  const a = new TranscriptAssembler({
    bus: null, sourceLang: "zh", targetLang: "en",
    translationService: new TranslationService({
      fallbackModel: "",
      transport: ({ payload }) => {
        calls.push(payload);
        return [payload.context?.at(-1)?.includes("网络") ? "The network port is closed." : "The harbor is closed."];
      },
    }),
  });
  a.push(event(1, "这个港口在海边。"));
  a.push(event(2, "它已经关闭。"));
  await a.drainTranslations();
  a.push(event(1, "这个端口在网络上。", "refine"));
  await a.drainTranslations();
  assert.equal(a.getRows()[1].translation.text, "The network port is closed.");
  assert.deepEqual(calls.at(-1).context, ["这个端口在网络上。"]);
  assert.equal(calls.length, 4);
});
