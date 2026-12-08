import test from "node:test";
import assert from "node:assert/strict";
import { introducedName } from "../src/lib/introductions.mjs";
import { memoryLine } from "../src/lib/memory.mjs";
import { MeetingSpeakers } from "../src/lib/meeting-speakers.mjs";

test("speakers who introduce themselves are named; small talk is not a name", () => {
  assert.equal(introducedName("Hi everyone, I'm Marc from Acme logistics."), "Marc");
  assert.equal(introducedName("My name is Sarah Connor and I run procurement"), "Sarah Connor");
  assert.equal(introducedName("Bonjour, je m'appelle Hélène, je suis à la DSI."), "Hélène");
  assert.equal(introducedName("大家好，我叫王明，负责采购。"), "王明");
  assert.equal(introducedName("我是销售部的李经理"), "李经理");
  assert.equal(introducedName("I'm not sure that works."), null);
  assert.equal(introducedName("I'm Sorry, could you repeat?"), null);
  assert.equal(introducedName("This is a great question."), null);
  assert.equal(introducedName("我是说我们可以下周再谈"), null);
});

test("drugs, places and products after c'est / it's / this is are not taken for names", () => {
  for (const line of ["C'est Doliprane, deux fois par jour.", "Ici c'est Lyon, la boîte est à côté.", "Après le kit, c'est Estim.",
    "It's Paris in June.", "This is Ozempic, the weekly dose.", "This is Marc from Acme."])
    assert.equal(introducedName(line), null, line);
  assert.equal(introducedName("Moi c'est Julie, je gère le planning."), "Julie");
  assert.equal(introducedName("Mon prénom est Karim."), "Karim");
  // A term from the meeting's glossary is never a name, even after a real introduction phrase.
  assert.equal(introducedName("Je suis Estim, enfin le kit Estim.", ["estim"]), null);
  assert.equal(introducedName("I'm Ozempic", ["Ozempic (semaglutide)", "Ozempic"]), null);
  assert.equal(introducedName("我是王总", ["鸿蒙"]), "王总");
});

test("memory lines hide unconfirmed voiceprint labels while keeping confirmed names", () => {
  assert.match(memoryLine({ at: 0, kind: "speech", who: "them", spk: "B", text: "Hi" }), /THEM: Hi$/);
  assert.match(memoryLine({ at: 0, kind: "speech", spk: "A", text: "Hi" }), /THEM: Hi$/);
  assert.match(
    memoryLine({ at: 0, kind: "speech", who: "them", speakerRef: { id: "S1", confirmed: true, name: "Marc", source: "user" }, text: "Hi" }),
    /Marc: Hi$/,
  );
});
import {
  SpeakerTracker,
  to16k,
  voiceDistance,
  voiceprint,
  wavSamples,
} from "../src/lib/voiceprint.mjs";

// A synthetic voice: a pulse train at `f0` through two resonances (formants),
// with a syllable rhythm that changes with `seed` (different "words").
function voice({ f0, formants, seconds = 2.5, seed = 1 }) {
  const rate = 16000,
    n = Math.floor(rate * seconds);
  const out = new Float32Array(n);
  const states = formants.map(() => [0, 0]);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const pitch = f0 * (1 + 0.04 * Math.sin(2 * Math.PI * (0.7 + seed * 0.13) * t));
    phase += pitch / rate;
    let x = phase >= 1 ? 1 : 0;
    if (phase >= 1) phase -= 1;
    let y = 0;
    formants.forEach(([freq, bw], k) => {
      const r = Math.exp((-Math.PI * bw) / rate);
      const c = 2 * r * Math.cos((2 * Math.PI * freq) / rate);
      const s = states[k];
      const v = x + c * s[0] - r * r * s[1];
      s[1] = s[0];
      s[0] = v;
      y += v;
    });
    const syllable = 0.55 + 0.45 * Math.sin(2 * Math.PI * (3 + seed * 0.4) * t + seed);
    out[i] = 0.02 * y * Math.max(0.05, syllable);
  }
  return out;
}

test("the same voice saying different things stays one speaker; another voice is new", () => {
  const low = [1, 2, 3].map((seed) => voiceprint(voice({ f0: 105, formants: [[500, 90], [1500, 120]], seed })));
  const high = [1, 2, 3].map((seed) => voiceprint(voice({ f0: 215, formants: [[850, 110], [2300, 150]], seed })));
  assert.ok([...low, ...high].every(Boolean), "2.5 s of voice is enough");
  assert.ok(voiceDistance(low[0].vector, low[1].vector) < voiceDistance(low[0].vector, high[0].vector));
  const tracker = new SpeakerTracker();
  const ids = [low[0], high[0], low[1], high[1], low[2], high[2]].map((v, i, all) =>
    tracker.assign(v.vector, i ? undefined : undefined).id,
  );
  assert.deepEqual(ids, ["A", "B", "A", "B", "A", "B"]);
  assert.equal(tracker.snapshot().length, 2);
});

test("short or silent segments are not judged", () => {
  assert.equal(voiceprint(new Float32Array(16000 * 0.4)), null);
  assert.equal(voiceprint(new Float32Array(16000 * 3)), null, "silence has no voice frames");
  assert.equal(new SpeakerTracker().assign(null), null);
});

test("16-bit WAV files are read and resampled", () => {
  const rate = 24000,
    count = 2400;
  const buffer = new ArrayBuffer(44 + count * 2);
  const v = new DataView(buffer);
  const put = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  put(0, "RIFF");
  v.setUint32(4, 36 + count * 2, true);
  put(8, "WAVE");
  put(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  put(36, "data");
  v.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) v.setInt16(44 + i * 2, i % 2 ? 16384 : -16384, true);
  const wav = wavSamples(buffer);
  assert.equal(wav.rate, rate);
  assert.equal(wav.samples.length, count);
  assert.equal(wav.samples[0], -0.5);
  assert.equal(to16k(wav.samples, rate).length, 1600);
  assert.equal(wavSamples(new ArrayBuffer(10)), null);
});

test("a saved meeting's speakers are restored", () => {
  const a = voiceprint(voice({ f0: 105, formants: [[500, 90], [1500, 120]] }));
  const first = new SpeakerTracker();
  first.assign(a.vector);
  const again = new SpeakerTracker();
  again.restore(first.snapshot());
  assert.equal(again.assign(a.vector).id, "A");
});

test("MeetingSpeakers marks unconfirmed sub-0.65s segments uncertain while keeping high-confidence shortMatch certain", () => {
  const mk = (value, seconds) => ({ vector: Array.from({ length: 25 }, () => value), seconds });
  const voices = new MeetingSpeakers();
  const a1 = voices.observe(mk(0, 2.4));
  assert.equal(a1.uncertain, undefined);
  voices.observe(mk(0, 2.4), "A");
  voices.observe(mk(8, 2.4), "A");
  voices.observe(mk(8, 2.4), "A");

  // High-confidence shortMatch (0.40s <= seconds < 0.65s) is NOT uncertain.
  const matched = voices.observe(mk(0.1, 0.48), "B");
  assert.equal(matched.id, "A");
  assert.equal(matched.shortMatch, true);
  assert.notEqual(matched.uncertain, true);

  // Ambiguous 0.48s midpoint does not hit shortMatch -> inherits prior id and marks uncertain.
  const ambiguous = voices.observe(mk(4, 0.48), "A");
  assert.equal(ambiguous.id, "A");
  assert.notEqual(ambiguous.shortMatch, true);
  assert.equal(ambiguous.uncertain, true);

  // Too short (< 0.40s) -> inherits prior id and marks uncertain.
  const tooShort = voices.observe(mk(8, 0.2), "A");
  assert.equal(tooShort.id, "A");
  assert.equal(tooShort.uncertain, true);

  // Null / unvoiced print -> inherits prior id and marks uncertain.
  const unvoiced = voices.observe(null, "B");
  assert.equal(unvoiced.id, "B");
  assert.equal(unvoiced.uncertain, true);
});
