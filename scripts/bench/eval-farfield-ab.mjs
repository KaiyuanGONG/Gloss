// Gloss v1.2.0 — Far-field dual-track (raw NS/AGC off vs processed NS/AGC on) A/B evaluator (Track 8).
// Reads T1 dual-track WAV recordings, runs speech gating & recognition on each track,
// compares segment coverage & WER/Del%, and outputs calibration recommendations.

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { rmsOfFloat } from "../../src/lib/speech/silero-vad.mjs";
import { computeShortLineRate, computeWer, stripReferenceTags } from "./eval-metrics.mjs";
import { loadGlossary, loadReference } from "./eval-pipeline.mjs";
import { generateGateEvents, readPcm16k, replayAudio } from "./replay.mjs";

const RATE = 16_000;
const FRAME_SAMPLES = 512; // 32 ms analysis frame matching Silero window

function toDbfs(rms) {
  return +(20 * Math.log10(Math.max(rms, 1e-9))).toFixed(2);
}

/**
 * Analyze RMS level, peak, noise floor, and estimated SNR (dB) for a 16 kHz track.
 * @param {Float32Array} samples
 */
export function analyzeTrackAcoustics(samples) {
  if (!samples || samples.length === 0) {
    return {
      durationSec: 0,
      rmsDbfs: -180,
      peakDbfs: -180,
      noiseFloorDbfs: -180,
      speechLevelDbfs: -180,
      estimatedSnrDb: 0,
    };
  }
  let sumSq = 0;
  let peak = 0;
  const frameRms = [];
  for (let offset = 0; offset + FRAME_SAMPLES <= samples.length; offset += FRAME_SAMPLES) {
    const win = samples.subarray(offset, offset + FRAME_SAMPLES);
    frameRms.push(rmsOfFloat(win));
  }
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sumSq += v * v;
    const abs = Math.abs(v);
    if (abs > peak) peak = abs;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  frameRms.sort((a, b) => a - b);
  const p10 = frameRms.length ? frameRms[Math.floor(frameRms.length * 0.1)] : rms;
  const p90 = frameRms.length ? frameRms[Math.floor((frameRms.length - 1) * 0.9)] : rms;
  const noiseFloorDbfs = toDbfs(p10);
  const speechLevelDbfs = toDbfs(p90);

  return {
    durationSec: +(samples.length / RATE).toFixed(3),
    rmsDbfs: toDbfs(rms),
    peakDbfs: toDbfs(peak),
    noiseFloorDbfs,
    speechLevelDbfs,
    estimatedSnrDb: +(speechLevelDbfs - noiseFloorDbfs).toFixed(2),
  };
}

function mergeIntervals(intervals) {
  if (!intervals.length) return [];
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const out = [{ start: sorted[0].start, end: sorted[0].end }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = out[out.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      out.push({ start: curr.start, end: curr.end });
    }
  }
  return out;
}

function overlapMs(a, b) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

/**
 * Compute gating coverage against total duration and timed reference speech intervals.
 * @param {readonly { startAt: number, endAt: number }[]} gateSegments
 * @param {number} durationMs
 * @param {readonly { startSec?: number, start?: number, endSec?: number, end?: number, text?: string }[]} refTurns
 */
export function computeSegmentationCoverage(gateSegments, durationMs, refTurns = []) {
  const gatedIntervals = mergeIntervals(
    gateSegments.map((s) => ({ start: s.startAt, end: s.endAt })),
  );
  const gatedSpeechMs = gatedIntervals.reduce((sum, iv) => sum + Math.max(0, iv.end - iv.start), 0);
  const gatedCoverageRatio = durationMs > 0 ? gatedSpeechMs / durationMs : 0;

  const timedRef = refTurns
    .map((t) => ({
      start: Number(t?.startSec ?? t?.start) * 1000,
      end: Number(t?.endSec ?? t?.end) * 1000,
      text: stripReferenceTags(t?.text ?? t?.en ?? t?.ref_text ?? ""),
    }))
    .filter((t) => Number.isFinite(t.start) && Number.isFinite(t.end) && t.end > t.start);

  if (!timedRef.length) {
    return {
      segmentCount: gateSegments.length,
      gatedSpeechSec: +(gatedSpeechMs / 1000).toFixed(3),
      gatedCoverageRatio: +gatedCoverageRatio.toFixed(4),
      refTurnsCount: 0,
      refSpeechSec: null,
      refIntervalCoverage: null,
      refTurnHitRate: null,
      missedTurns: null,
      falseTriggerSec: null,
    };
  }

  const refUnion = mergeIntervals(timedRef.map((t) => ({ start: t.start, end: t.end })));
  const refSpeechMs = refUnion.reduce((sum, iv) => sum + (iv.end - iv.start), 0);

  let coveredRefMs = 0;
  for (const r of refUnion) {
    for (const g of gatedIntervals) {
      coveredRefMs += overlapMs(r, g);
    }
  }

  let hitTurns = 0;
  for (const turn of timedRef) {
    const turnDur = turn.end - turn.start;
    let ov = 0;
    for (const g of gatedIntervals) ov += overlapMs(turn, g);
    if (ov >= Math.min(200, turnDur * 0.25)) hitTurns++;
  }

  const paddedRef = mergeIntervals(
    refUnion.map((r) => ({ start: Math.max(0, r.start - 250), end: r.end + 250 })),
  );
  let insidePaddedMs = 0;
  for (const g of gatedIntervals) {
    for (const p of paddedRef) insidePaddedMs += overlapMs(g, p);
  }
  const falseTriggerMs = Math.max(0, gatedSpeechMs - insidePaddedMs);

  return {
    segmentCount: gateSegments.length,
    gatedSpeechSec: +(gatedSpeechMs / 1000).toFixed(3),
    gatedCoverageRatio: +gatedCoverageRatio.toFixed(4),
    refTurnsCount: timedRef.length,
    refSpeechSec: +(refSpeechMs / 1000).toFixed(3),
    refIntervalCoverage: refSpeechMs > 0 ? +(coveredRefMs / refSpeechMs).toFixed(4) : 1,
    refTurnHitRate: +(hitTurns / timedRef.length).toFixed(4),
    missedTurns: timedRef.length - hitTurns,
    falseTriggerSec: +(falseTriggerMs / 1000).toFixed(3),
  };
}

function resolveDualTrackPaths({ dir, raw, processed }) {
  if (raw && processed) return { rawPath: raw, processedPath: processed };
  if (!dir) {
    throw new Error("Provide either `--raw <path> --processed <path>` or `--dir <directory>`.");
  }
  const files = readdirSync(dir);
  const wavs = files.filter((f) => /\.(?:wav|pcm)$/i.test(f));
  const pick = (pattern) => wavs.find((f) => pattern.test(f));
  const rawFile = raw || (pick(/^raw\.(?:wav|pcm)$/i) ?? pick(/raw/i));
  const procFile = processed || (pick(/^processed\.(?:wav|pcm)$/i) ?? pick(/processed|proc/i));
  if (!rawFile || !procFile) {
    throw new Error(`Could not locate raw and processed dual-track files in ${dir}.`);
  }
  return {
    rawPath: raw ? raw : path.join(dir, rawFile),
    processedPath: processed ? processed : path.join(dir, procFile),
  };
}

async function evaluateSingleTrack({
  trackName,
  samples,
  reference,
  glossary,
  engine,
  transcribe,
  gatePolicy,
  vadProbs,
  vadOptions,
  lang,
  targetLang,
}) {
  const acoustics = analyzeTrackAcoustics(samples);
  const gateResult = await generateGateEvents({
    samples,
    sampleRate: RATE,
    channel: "mic",
    gatePolicy,
    vadProbs,
    vadOptions,
  });

  const coverage = computeSegmentationCoverage(
    gateResult.segments,
    samples.length > 0 ? (samples.length / RATE) * 1000 : 0,
    reference.turns,
  );

  let utterances = [];
  if (typeof transcribe === "function") {
    for (let i = 0; i < gateResult.segments.length; i++) {
      const seg = gateResult.segments[i];
      const from = Math.max(0, Math.floor((seg.startAt / 1000) * RATE));
      const to = Math.min(samples.length, Math.ceil((seg.endAt / 1000) * RATE));
      const slice = samples.subarray(from, to);
      const res = await transcribe({
        track: trackName,
        index: i,
        segmentId: `${trackName}:mic:${i + 1}`,
        startSec: seg.startAt / 1000,
        endSec: seg.endAt / 1000,
        pcm: slice,
      });
      const text = String(typeof res === "string" ? res : (res?.text ?? res?.en ?? "")).trim();
      if (text) {
        utterances.push({
          id: `${trackName}_u${i + 1}`,
          spokenAt: Math.round(seg.startAt),
          at: Math.round(seg.endAt),
          en: text,
          segmentIds: [`${trackName}:mic:${i + 1}`],
        });
      }
    }
  } else if (engine && engine !== "dry-run") {
    const run = await replayAudio({
      samples,
      engine,
      channel: "mic",
      lang,
      targetLang,
      languages: [lang],
      keywords: glossary.map((g) => g.term),
      gatePolicy,
      gateEvents: gateResult.gateEvents,
      transcripts: reference.turns,
      meetingId: `mtg_farfield_${trackName}`,
    });
    utterances = run.meeting.utterances;
  } else if (reference.turns.length > 0) {
    // Gate-aware dry-run mapping: only reference turns covered by gated segments are emitted,
    // so missed far-field speech turns accurately show up as Del% / WER increases.
    const gatedIntervals = gateResult.segments.map((s) => ({ start: s.startAt, end: s.endAt }));
    for (let i = 0; i < reference.turns.length; i++) {
      const turn = reference.turns[i];
      const text = stripReferenceTags(turn?.text ?? turn?.en ?? turn?.ref_text ?? "");
      if (!text) continue;
      const tStart = Number(turn?.startSec ?? turn?.start) * 1000;
      const tEnd = Number(turn?.endSec ?? turn?.end) * 1000;
      if (Number.isFinite(tStart) && Number.isFinite(tEnd) && tEnd > tStart) {
        let ov = 0;
        for (const g of gatedIntervals) ov += overlapMs({ start: tStart, end: tEnd }, g);
        if (ov < Math.min(200, (tEnd - tStart) * 0.25)) continue;
      } else if (!gatedIntervals[i]) {
        continue;
      }
      utterances.push({
        id: `${trackName}_u${utterances.length + 1}`,
        spokenAt: Number.isFinite(tStart) ? Math.round(tStart) : 0,
        at: Number.isFinite(tEnd) ? Math.round(tEnd) : 0,
        en: text,
        segmentIds: [`${trackName}:mic:${i + 1}`],
      });
    }
  }

  const transcript = utterances.map((u) => u.en).join(" ").trim();
  const asr = reference.hasReference ? computeWer(reference.text, transcript) : null;
  const shortLines = computeShortLineRate(utterances, { maxWords: 3 });

  return {
    track: trackName,
    vadMode: gateResult.vadMode,
    acoustics,
    coverage,
    asr,
    shortLines,
    utterances,
    transcript,
  };
}

/**
 * Calibrate far-field browser preprocessing defaults from raw vs processed A/B evaluation.
 * @param {Awaited<ReturnType<typeof evaluateSingleTrack>>} rawRes
 * @param {Awaited<ReturnType<typeof evaluateSingleTrack>>} procRes
 */
export function recommendFarfieldPreprocessing(rawRes, procRes) {
  const rawCov = rawRes.coverage.refIntervalCoverage ?? rawRes.coverage.gatedCoverageRatio;
  const procCov = procRes.coverage.refIntervalCoverage ?? procRes.coverage.gatedCoverageRatio;
  const coverageDelta = +(rawCov - procCov).toFixed(4);

  const rawWer = rawRes.asr?.wer ?? null;
  const procWer = procRes.asr?.wer ?? null;
  const werDelta =
    rawWer !== null && procWer !== null ? +(procWer - rawWer).toFixed(4) : null;
  const delDelta =
    rawRes.asr && procRes.asr
      ? +(procRes.asr.delRate - rawRes.asr.delRate).toFixed(4)
      : null;

  let recommendedTrack = "tie";
  const reasons = [];

  if (werDelta !== null) {
    if (werDelta >= 0.01 && coverageDelta >= -0.02) {
      recommendedTrack = "raw";
      reasons.push(`raw track lowers WER by ${(werDelta * 100).toFixed(2)} pp`);
    } else if (werDelta <= -0.01 && coverageDelta <= 0.02) {
      recommendedTrack = "processed";
      reasons.push(`processed track lowers WER by ${(-werDelta * 100).toFixed(2)} pp`);
    } else if (coverageDelta >= 0.03 && werDelta >= -0.01) {
      recommendedTrack = "raw";
      reasons.push(`raw track improves speech segment coverage by ${(coverageDelta * 100).toFixed(2)} pp without harming WER`);
    } else if (coverageDelta <= -0.03 && werDelta <= 0.01) {
      recommendedTrack = "processed";
      reasons.push(`processed track improves speech segment coverage by ${(-coverageDelta * 100).toFixed(2)} pp without harming WER`);
    }
  } else if (coverageDelta >= 0.03) {
    recommendedTrack = "raw";
    reasons.push(`raw track improves segment coverage by ${(coverageDelta * 100).toFixed(2)} pp`);
  } else if (coverageDelta <= -0.03) {
    recommendedTrack = "processed";
    reasons.push(`processed track improves segment coverage by ${(-coverageDelta * 100).toFixed(2)} pp`);
  }

  if (delDelta !== null && Math.abs(delDelta) >= 0.01) {
    reasons.push(
      delDelta > 0
        ? `raw track cuts deletion rate by ${(delDelta * 100).toFixed(2)} pp`
        : `processed track cuts deletion rate by ${(-delDelta * 100).toFixed(2)} pp`,
    );
  }
  if (!reasons.length) {
    reasons.push("both tracks performed within 1 pp WER and 3 pp coverage");
  }

  const useRaw = recommendedTrack === "raw";
  const recommendedConstraints = useRaw
    ? { noiseSuppression: false, autoGainControl: false, echoCancellation: false }
    : { noiseSuppression: true, autoGainControl: true, echoCancellation: true };

  return {
    recommendedTrack,
    recommendedConstraints,
    deltas: {
      werDeltaProcessedMinusRaw: werDelta,
      delDeltaProcessedMinusRaw: delDelta,
      coverageDeltaRawMinusProcessed: coverageDelta,
      snrDeltaRawMinusProcessedDb: +(rawRes.acoustics.estimatedSnrDb - procRes.acoustics.estimatedSnrDb).toFixed(2),
    },
    rationale: reasons.join("; "),
  };
}

/**
 * Evaluate T1 dual-track far-field recording (`raw` without NS/AGC vs `processed` with NS/AGC).
 * @param {{
 *   dir?: string,
 *   raw?: string,
 *   processed?: string,
 *   rawSamples?: Float32Array,
 *   processedSamples?: Float32Array,
 *   ref?: string | any[] | Record<string, any>,
 *   reference?: string | any[] | Record<string, any>,
 *   glossary?: string | any[],
 *   engine?: string,
 *   transcribe?: (ctx: any) => Promise<any> | any,
 *   gatePolicy?: Partial<import("../../src/lib/speech/contracts.ts").GatePolicy>,
 *   vadProbs?: { raw?: any[], processed?: any[] },
 *   vadOptions?: Record<string, any>,
 *   lang?: string,
 *   targetLang?: string,
 * }} [options]
 */
export async function evaluateFarfieldAB(options = {}) {
  const {
    dir,
    raw,
    processed,
    rawSamples: givenRaw,
    processedSamples: givenProc,
    ref: rawRef,
    reference: rawReference,
    glossary: rawGlossary,
    engine = "dry-run",
    transcribe,
    gatePolicy,
    vadProbs,
    vadOptions,
    lang = "en",
    targetLang = "zh",
  } = options;

  let rawSamples = givenRaw;
  let processedSamples = givenProc;

  if (!(rawSamples instanceof Float32Array) || !(processedSamples instanceof Float32Array)) {
    const paths = resolveDualTrackPaths({ dir, raw, processed });
    rawSamples = readPcm16k(paths.rawPath).samples;
    processedSamples = readPcm16k(paths.processedPath).samples;
  }

  const reference = loadReference(rawReference ?? rawRef);
  const glossary = loadGlossary(rawGlossary);

  const [rawTrack, processedTrack] = await Promise.all([
    evaluateSingleTrack({
      trackName: "raw",
      samples: rawSamples,
      reference,
      glossary,
      engine,
      transcribe,
      gatePolicy,
      vadProbs: vadProbs?.raw,
      vadOptions,
      lang,
      targetLang,
    }),
    evaluateSingleTrack({
      trackName: "processed",
      samples: processedSamples,
      reference,
      glossary,
      engine,
      transcribe,
      gatePolicy,
      vadProbs: vadProbs?.processed,
      vadOptions,
      lang,
      targetLang,
    }),
  ]);

  const recommendation = recommendFarfieldPreprocessing(rawTrack, processedTrack);

  const report = {
    schema: "gloss-bench-farfield-ab-v1",
    timestamp: new Date().toISOString(),
    config: {
      engine,
      lang,
      hasReference: reference.hasReference,
      refTurnsCount: reference.turns.length,
    },
    tracks: {
      raw: {
        vadMode: rawTrack.vadMode,
        acoustics: rawTrack.acoustics,
        coverage: rawTrack.coverage,
        asr: rawTrack.asr,
        shortLines: rawTrack.shortLines,
      },
      processed: {
        vadMode: processedTrack.vadMode,
        acoustics: processedTrack.acoustics,
        coverage: processedTrack.coverage,
        asr: processedTrack.asr,
        shortLines: processedTrack.shortLines,
      },
    },
    recommendation,
  };

  const markdown = formatFarfieldAbMarkdown(report);
  return { report, markdown, rawTrack, processedTrack };
}

function fmtPct(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${(v * 100).toFixed(2)}%` : "N/A";
}

/**
 * Format dual-track A/B comparison as Markdown.
 * @param {Record<string, any>} report
 */
export function formatFarfieldAbMarkdown(report) {
  const r = report.tracks.raw;
  const p = report.tracks.processed;
  const rec = report.recommendation;
  const lines = [
    `# Gloss v1.2.0 Far-Field Dual-Track A/B Calibration`,
    ``,
    `- Recommendation: **${rec.recommendedTrack.toUpperCase()}** (\`noiseSuppression: ${rec.recommendedConstraints.noiseSuppression}\`, \`autoGainControl: ${rec.recommendedConstraints.autoGainControl}\`)`,
    `- Rationale: ${rec.rationale}`,
    ``,
    `| Metric | Raw (NS/AGC Off) | Processed (NS/AGC On) |`,
    `|---|---:|---:|`,
    `| Duration | ${r.acoustics.durationSec} s | ${p.acoustics.durationSec} s |`,
    `| RMS / Noise Floor / Est. SNR | ${r.acoustics.rmsDbfs} dBFS / ${r.acoustics.noiseFloorDbfs} dBFS / ${r.acoustics.estimatedSnrDb} dB | ${p.acoustics.rmsDbfs} dBFS / ${p.acoustics.noiseFloorDbfs} dBFS / ${p.acoustics.estimatedSnrDb} dB |`,
    `| Gated segments / Gated speech | ${r.coverage.segmentCount} / ${r.coverage.gatedSpeechSec} s (${fmtPct(r.coverage.gatedCoverageRatio)}) | ${p.coverage.segmentCount} / ${p.coverage.gatedSpeechSec} s (${fmtPct(p.coverage.gatedCoverageRatio)}) |`,
    `| Ref speech coverage / Turn hit rate | ${fmtPct(r.coverage.refIntervalCoverage)} / ${fmtPct(r.coverage.refTurnHitRate)} | ${fmtPct(p.coverage.refIntervalCoverage)} / ${fmtPct(p.coverage.refTurnHitRate)} |`,
    `| WER (Del%) | ${fmtPct(r.asr?.wer)} (${fmtPct(r.asr?.delRate)}) | ${fmtPct(p.asr?.wer)} (${fmtPct(p.asr?.delRate)}) |`,
  ];
  return `${lines.join("\n")}\n`;
}

const HELP = `Usage: node scripts/bench/eval-farfield-ab.mjs (--raw <raw.wav> --processed <processed.wav> | --dir <dir>) [options]

Options:
  --raw <path>              16 kHz mono WAV/PCM with NS/AGC disabled
  --processed <path>        16 kHz mono WAV/PCM with NS/AGC enabled
  --dir <path>              Directory containing raw.wav and processed.wav
  --ref <path>              Reference transcript (.txt / .json / .jsonl)
  --glossary <path>         Glossary (.json / .md)
  --engine <id>             Engine id (default: dry-run)
  --lang <code>             Source language (default: en)
  --out <path>              Write JSON A/B report
  --report <path>           Write Markdown summary
  --help, -h                Show help
`;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values: opt } = parseArgs({
    options: {
      raw: { type: "string" },
      processed: { type: "string" },
      dir: { type: "string" },
      ref: { type: "string" },
      glossary: { type: "string" },
      engine: { type: "string", default: "dry-run" },
      lang: { type: "string", default: "en" },
      out: { type: "string" },
      report: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (opt.help || (!opt.dir && (!opt.raw || !opt.processed))) {
    process.stdout.write(HELP);
    process.exit(opt.help ? 0 : 1);
  }

  const { report, markdown } = await evaluateFarfieldAB({
    dir: opt.dir,
    raw: opt.raw,
    processed: opt.processed,
    ref: opt.ref,
    glossary: opt.glossary,
    engine: opt.engine,
    lang: opt.lang,
  });

  if (opt.out) {
    const outPath = path.resolve(opt.out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2));
  }
  if (opt.report) {
    const mdPath = path.resolve(opt.report);
    mkdirSync(path.dirname(mdPath), { recursive: true });
    writeFileSync(mdPath, markdown);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
