import assert from "node:assert/strict";
import test from "node:test";
import { createV2SpeechPipeline } from "../src/lib/speech/v2-pipeline.mjs";

const full = "This is the main point of the lecture. Imagine what would happen if we reversed the order.";
const fragment = "This.";

async function paired(t, { meetingLang = "en", translationService } = {}) {
  const send = {};
  let segmentId;
  const pipeline = createV2SpeechPipeline({
    meetingId: "test", channel: "mic", startedAt: 0,
    config: { meetingLang, sttPlan: "mai-hybrid" }, env: { hasOpenAI: true },
    translationService,
    createEngine: (id, { role }) => ({
      id,
      async start(config, emit) {
        segmentId = config.captureId + ":mic:1";
        send[role] = emit;
      },
      gate() {}, push() {}, async stop() {},
    }),
  });
  await pipeline.start();
  t.after(() => pipeline.stop("user"));
  const common = { segmentId, span: { start: 0, end: 8700 } };
  return {
    pipeline,
    segmentId,
    live: (text = full, extra) => send.streaming({ ...common, type: "final", source: "stream", text, rev: 2, ...extra }),
    partial: (text = full, stableChars = text.length) => send.streaming({ ...common, type: "partial", text, rev: 1, stableChars }),
    batch: (text = fragment, extra) => send.chunked({ ...common, type: "final", source: "refine", text, rev: 1, ...extra }),
    rows: () => pipeline.assembler.getRows(),
    raw: () => pipeline.getRawSegments()[0],
  };
}

for (const batchFirst of [true, false]) {
  const order = batchFirst ? "refinement first" : "live first";
  test("a one-word prefix cannot erase two live sentences, " + order, async t => {
    const mic = await paired(t);
    if (batchFirst) mic.batch();
    mic.live();
    if (!batchFirst) mic.batch();
    assert.equal(mic.raw().text, full);
    assert.equal(mic.raw().source, "stream");
    assert.equal(mic.rows().map(row => row.text).join(" "), full);
    assert.ok(mic.rows().every(row => row.status === "final" && row.textSource === "stream"));
  });

  test("mixed English and French retain a long live turn when the batch stops at its opening, " + order, async t => {
    for (const [live, prefix, liveLang, batchLang] of [
      ["Pour continuer. We need to compare both versions before the next meeting. Ne validez pas la version finale.", "Pour continuer."],
      ["L’équipe travaille sur une nouvelle approche. We need to test the results.", "L'équipe.", "fr-CA", "fr"],
      ["Écoutez les deux extraits avant de répondre à la question.", "Écoutez.", "fr", undefined],
      ["This is our last review before the vote. Nous devons garder les deux versions.", "This.", "en", "en-US"],
    ]) {
      const mic = await paired(t, { meetingLang: "en-fr" });
      if (batchFirst) mic.batch(prefix, { language: batchLang });
      mic.live(live, { language: liveLang });
      if (!batchFirst) mic.batch(prefix, { language: batchLang });
      assert.equal(mic.raw().text, live);
      assert.equal(mic.rows().map(row => row.text).join(" "), live);
      assert.ok(mic.rows().every(row => row.status === "final" && row.textSource === "stream"));
    }
  });

  test("bilingual repair preserves answers, numbers, negation, and conflicting evidence, " + order, async t => {
    for (const [live, batch, liveLang, batchLang] of [
      ["D'accord pour faire une dernière vérification avant le lancement.", "D’accord."],
      ["Oui nous devons vérifier cette information ensemble avant lundi.", "Oui."],
      ["Oui merci de ne pas interrompre la présentation avant la pause.", "Oui merci."],
      ["Pas encore de résultats disponibles pour la deuxième série.", "Pas encore."],
      ["Douze participants ont confirmé leur présence à la réunion.", "Douze."],
      ["42 dossiers sont arrivés au cours de cette journée.", "42."],
      ["Le comité approuvera cette proposition demain après la réunion.", "Refusé."],
      ["Le comité doit valider les changements cette semaine.", "Le comité.", "fr", "en"],
      ["Le comité doit valider les changements cette semaine.", "Le comité.", "es", "es"],
      ["This 其他部分完全使用不同的语言表达了新的想法。", "This."],
      ["Le comité doit valider les changements cette semaine. ".repeat(2).trim(), "Le comité."],
    ]) {
      const mic = await paired(t, { meetingLang: "en-fr" });
      if (batchFirst) mic.batch(batch, { language: batchLang });
      mic.live(live, { language: liveLang });
      if (!batchFirst) mic.batch(batch, { language: batchLang });
      assert.equal(mic.raw().text, batch, live);
      assert.equal(mic.raw().source, "refine", live);
    }
  });

  test("short answers, conflicting content and unreliable live text keep the refinement, " + order, async t => {
    for (const [live, batch, details] of [
      [full, "No."],
      [full, "This is different."],
      [full, fragment, { language: "fr" }],
      [full, fragment, { span: { start: 0, end: 1500 } }],
      ["I would be delighted to attend your meeting next month.", "I would."],
      ["I don't know how we can solve this problem.", "I don't."],
      ["Five people are expected to attend the conference on Monday.", "Five."],
      ["This is an example of a long phrase. This is an example of a long phrase.", fragment],
      ["This is fine. This is fine. This is fine.", fragment],
    ]) {
      const mic = await paired(t);
      if (batchFirst) mic.batch(batch);
      mic.live(live, details);
      if (!batchFirst) mic.batch(batch);
      assert.equal(mic.raw().text, batch, live);
      assert.equal(mic.raw().source, "refine", live);
    }
  });
}

test("a stable live draft can outlast a short refinement but still waits for the live final", async t => {
  const mic = await paired(t);
  mic.partial();
  mic.batch();
  assert.equal(mic.rows().map(row => row.text).join(" "), full);
  assert.ok(mic.rows().every(row => row.status !== "final"));
  assert.equal(mic.raw(), undefined);
  mic.live();
  assert.equal(mic.raw().text, full);
  assert.ok(mic.rows().every(row => row.status === "final"));
});

test("unstable or repeated drafts cannot veto the batch answer", async t => {
  for (const [text, stable] of [[full, 4], ["This is a test. ".repeat(5)]]) {
    const mic = await paired(t);
    mic.partial(text, stable);
    mic.batch();
    assert.equal(mic.raw().text, fragment);
    assert.equal(mic.rows().map(row => row.text).join(" "), fragment);
  }
});

test("a missing live final leaves the stable draft for the regular stop and drain", async t => {
  const mic = await paired(t);
  mic.partial();
  mic.batch();
  await mic.pipeline.stop("user");
  assert.equal(mic.rows().map(row => row.text).join(" "), full);
  assert.ok(mic.rows().every(row => row.status === "final"));
});

test("overlapping audio from another turn cannot repair a refinement", async t => {
  for (const meetingLang of ["en", "en-fr"]) {
    const mic = await paired(t, { meetingLang });
    mic.batch();
    mic.live(full, { segmentId: mic.segmentId.replace(/:1$/, ":2") });
    assert.deepEqual(mic.pipeline.getRawSegments().map(s => s.text), [fragment, full]);
    assert.equal(mic.rows().find(row => row.segmentIds.includes(mic.segmentId))?.text, fragment);
  }
});

test("a late translation of a two-word prefix cannot overwrite the recovered sentence", async t => {
  const short = "Imagine what.";
  const sentence = "Imagine what would happen if we reversed the order.";
  const old = Promise.withResolvers();
  const requests = [];
  const mic = await paired(t, {
    translationService: {
      async translate({ sentences: [sourceText] }) {
        requests.push(sourceText);
        if (sourceText === short) await old.promise;
        return { sourceText, status: "done", text: sourceText === short ? "old" : "updated" };
      },
    },
  });
  mic.batch(short);
  mic.live(sentence, { rev: 1 });
  old.resolve();
  await mic.pipeline.assembler.drainTranslations();
  assert.deepEqual(requests, [short, sentence]);
  assert.equal(mic.raw().text, sentence);
  assert.equal(mic.rows()[0].translation?.text, "updated");
});
