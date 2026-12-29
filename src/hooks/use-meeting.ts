import { captureComputerAudio, clearAudioRepair, MacAccessError, missingInput, useSharedAudio } from "@/lib/shared-audio";
import { liveAudioTracks, sharePendingDrain } from "@/lib/mac-signal.mjs";
import { clearMacInputs, connectMacInput, macInputReceiving, requestMicrophone, sampleMonitor, showMacAccessError } from "@/lib/mac-audio";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  ApiError,
  appError,
  streamRequest,
  api,
  apiFetch,
  type AiConfig,
  type ErrorKind,
  type StreamPacket,
  type Timing,
} from "@/lib/ai";
import { availableSearch, refreshInvitationSearch } from "@/lib/search-client";
import type { HardWord } from "@/lib/hard-words.mjs";
import { tr } from "@/lib/i18n";
import { isLang, LANGUAGES, sttLanguage } from "@/lib/languages.mjs";
import { loadLocalStt, setLocalSttPrivacy, transcribeLocally } from "@/lib/local-stt";
import {
  describedScreen,
  isUtteranceDownstreamReady,
  useGlossStore,
  useTranslationDrafts,
  useInputLag,
  updateTranslationDraft,
  hydrateGlossStore,
  showAnswers,
  watchGlossStore,
  type AnswerMode,
  type ScreenCard,
  type CaptureSource,
  type Crop,
  type Minutes,
  type Origin,
  type PreflightItem,
  type Utterance,
} from "@/lib/store";
import { addressedTo } from "@/lib/addressed.mjs";
import { activeGlossaryEntries } from "@/lib/glossary.mjs";
import { raiseAlert } from "@/lib/attention";
import { interpreter } from "@/lib/interpreter";
import { findEcho, simultaneousEcho } from "@/lib/echo.mjs";
import { DEMO_SCRIPT } from "@/lib/demo-meeting";
import { DEMO_SLIDES } from "@/lib/demo-slides";
import { getSpeechRecognition, speechSupported } from "@/lib/speech";
import { captureAudio, captureAudioV2, audioBase64 } from "@/lib/audio-capture";
import { liveNotes, questionSpeech, sourceKey, sourceStamp, wordKey } from "@/lib/transcript-revision.mjs";
import { activeInvite } from "@/lib/data-routes.mjs";
import { ChunkedEngine, int16ToFloat32 } from "@/lib/speech/chunked-engine.mjs";
import { isDownstreamReady } from "@/lib/speech/defaults.mjs";
import { OpenAiLiveEngine, OPENAI_LIVE_ENGINE_ID } from "@/lib/speech/engines/openai-live.mjs";
import { createV2SpeechPipeline, finishSpeechCapture, resolveV2SpeechPlan, V2_ENGINE_RATES_PER_MIN } from "@/lib/speech/v2-pipeline.mjs";
import type { EngineConfig, EngineCredentials, SpeechEngineFactory, SpeechEngine } from "@/lib/speech/contracts.ts";
import { attachRecording, collectRecording, discardRecording, pauseRecording, pruneRecordings } from "@/lib/meeting-recorder";
import { adaptiveCapture, captureStrategy, SpeechDraft, splitConfirmedQuestions, trimSeamRepeat } from "@/lib/audio-segmenter.mjs";
import { canKeepUnchanged, confirmedName, hasNameMarker, isRunawayTranslation, retainedCompound } from "@/lib/translation-guard.mjs";
import { LiveTranslation, streamedTranslation } from "@/lib/live-translation";
import { finishesPriorQuestion, openQuestionFragment } from "@/lib/floating-questions";
import { LiveTranscriptSegmenter } from "@/lib/live-transcript.mjs";
import { buildMemory, participants } from "@/lib/meeting-memory";
import { saveMeetingAudio, saveMeetingToHistory, waitForMeeting } from "@/lib/history";
import { screenMemoryText } from "@/lib/screen-format.mjs";
import { questionScreen, referencesProblem, referencesVisual } from "@/lib/question-screen.mjs";
import { classifyAnswerIntent, decideAnswerPolicy } from "@/lib/answer-policy.mjs";
import { continueAnswerText, splitAnswer } from "@/lib/answer-format.mjs";
import { useScreenPrefs } from "@/lib/screen-prefs";
import { captionContext, formatPreceding } from "@/lib/caption-context.mjs";
import { recentStableLanguages, shouldDropForeignScriptClip } from "@/lib/speech-script-guard.mjs";
import { ScreenController } from "@/lib/screen-controller";
import { CheckpointRunner } from "@/lib/checkpoint-runner";
import { introducedName } from "@/lib/introductions.mjs";
import {
  to16k,
  voiceprint,
  wavSamples,
} from "@/lib/voiceprint.mjs";
import { MeetingSpeakers, SEGMENT_SEPARATION } from "@/lib/meeting-speakers.mjs";
import { isElectron, isMacDesktop, isWebOnly } from "@/lib/platform";
import { slideForQuestion, stepSlide } from "@/lib/presentation";
import { isLoopbackUrl, namedVision, pickSttEngine } from "@/lib/providers.mjs";
import { speechBus } from "@/lib/speech/bus.mjs";
import {
  createSpeechEngine,
  hasSpeechEngine,
  listSpeechEngines,
  registerSpeechEngine,
} from "@/lib/speech/registry.mjs";
import { isKnownScene, minutesHeadings, normalizeScene } from "@/lib/scenes.mjs";
import type { Email } from "@/lib/minutes.mjs";
import {
  translateOnDeviceIfReady,
  setTranslatorPrivacy,
  warmOnDeviceTranslator,
} from "@/lib/on-device-translate";

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : tr("请求失败，请重试。", "Request failed. Please retry.");
/** A check before listening that did not pass, with the place to fix it. */
class PreflightFailure extends Error {
  fix?: PreflightItem["fix"];
  constructor(message: string, fix?: PreflightItem["fix"]) {
    super(message);
    this.fix = fix;
  }
}
const settingsFix = (section: string, zh: string, en: string) => ({
  section,
  label: tr(`打开设置 → ${zh}`, `Open Settings → ${en}`),
});
const FIXES: Record<string, () => PreflightItem["fix"]> = {
  keys: () => settingsFix("ai", "AI 服务", "AI services"),
  models: () => settingsFix("ai", "AI 服务", "AI services"),
  engine: () => settingsFix("advanced", "高级", "Advanced"),
  privacy: () => settingsFix("privacy", "隐私", "Privacy"),
};
type Engine = "cloud" | "browser" | "local";
/** Keep pending speech tied to the services selected at capture start. */
function speechRouteKey(config: AiConfig | null) {
  if (!config) return "";
  const routes = [config.resolved.stt, config.resolved.translate].map(role => {
    const provider = role && config.providers.find(p => p.id === role.provider);
    return [role?.ref, provider?.baseUrl, provider?.key];
  });
  return JSON.stringify([config.privacy, config.inviteService, config.sttEngine, config.sttPlan, routes]);
}
/** How each audio stream of this meeting is recognized (see pickSttEngine). */
function sttEngines(config: AiConfig | null, source: CaptureSource) {
  return pickSttEngine({
    setting: config?.sttEngine,
    privacy: config?.privacy,
    cloud: !!config?.resolved.stt,
    browser: speechSupported(),
    desktop: isElectron,
    source,
    lang: config?.meetingLang ?? "en",
  });
}
/**
 * Whether speech recognition can work for this meeting, without sending any
 * audio: the local model loads (downloading it the first time), or a
 * service has its key and a model for the language.
 */
async function speechReady(config: AiConfig | null, engines: Engine[]) {
  if (engines.includes("local")) {
    try {
      await loadLocalStt(config?.localStt ?? "onnx-community/whisper-base", config?.hfMirror, config?.privacy);
    } catch (error) {
      throw new PreflightFailure(
        tr(
          `本机语音模型没有加载成功：${errorText(error)}`,
          `The local speech model did not load: ${errorText(error)}`,
        ),
        FIXES.privacy(),
      );
    }
  }
  if (!engines.includes("cloud")) return;
  const ready = await api<{ ok: boolean; reason?: string; fix?: string }>("/api/preflight");
  if (!ready.ok)
    throw new PreflightFailure(
      ready.reason || tr("语音识别还没有准备好。", "Speech recognition is not ready."),
      FIXES[ready.fix ?? ""]?.(),
    );
}
/** Whether what is said can be translated the way this meeting asks for. */
function translationReady(config: AiConfig | null) {
  if (!config || config.translateMode === "off" || config.resolved.translate || config.localTranslate) return;
  // A meeting in the user's own language needs no translation.
  if (config.meetingLang === config.targetLang) return;
  throw new PreflightFailure(
    config.privacy
      ? tr(
          "本地隐私模式还没有选本机模型，没法翻译。选一个本机模型，或在新会议页把翻译改成「不翻译」。",
          "Privacy mode has no local model yet, so nothing can be translated. Choose one, or set Translation to Off on the New meeting page.",
        )
      : tr(
          "还没有能翻译的 AI 服务。添加一个 AI 服务，或在新会议页把翻译改成「不翻译」。",
          "No AI service can translate yet. Add an AI service, or set Translation to Off on the New meeting page.",
        ),
    config.privacy ? FIXES.privacy() : FIXES.keys(),
  );
}

/** Why listening stopped after failed transcriptions, by what to do next. */
function stoppedMessage(kind: ErrorKind | undefined) {
  if (kind === "config")
    return tr(
      "语音识别用不了，已停止收音。请到设置里检查密钥和语音识别模型。",
      "Speech recognition is not usable; listening stopped. Check the key and the speech model in Settings.",
    );
  if (kind === "network")
    return tr(
      "连续几次连不上语音识别服务，已停止收音。请检查网络或代理后重试。",
      "The speech service could not be reached several times; listening stopped. Check your network or proxy and retry.",
    );
  if (kind === "provider")
    return tr(
      "语音识别服务连续出错，已停止收音。稍后重试，或在设置里换一个识别模型。",
      "The speech service kept failing; listening stopped. Retry shortly or choose another speech model in Settings.",
    );
  if (kind === "internal")
    return tr(
      "Gloss 内部出错，已停止收音。错误详情已记录，可以在顶部提示里复制。",
      "Gloss ran into an internal error; listening stopped. The details were logged and can be copied from the banner.",
    );
  return tr("连续转写失败，已停止收音。请重试。", "Transcription failed repeatedly; listening stopped. Please retry.");
}
const sameText = (a: string, b: string) =>
  a.replace(/[\s\p{P}]/gu, "").toLowerCase() ===
  b.replace(/[\s\p{P}]/gu, "").toLowerCase();

export type AskInput = {
  question: string;
  mode: AnswerMode;
  deep?: boolean;
  /** Send the screenshot, not only its description. */
  attach?: boolean;
  utteranceId?: string;
  asker?: "them" | "me" | "typed";
  automatic?: boolean;
  /** Screen the question is about; the current one when omitted. */
  screenId?: string;
  excludeScreen?: boolean;
  explicitSolve?: boolean;
  retryId?: string;
  continueId?: string;
  /** Search the web for this question first. */
  web?: boolean;
};

type LiveMeeting = ReturnType<typeof useGlossStore.getState>;
type AnswerIntent = "grounded" | "mixed" | "solve";
type CompanionAction =
  | { type: "snap_solve" }
  | { type: "ask"; mode: "reply" | "explain"; question: string; answerId?: string }
  | { type: "stop_answer"; answerId: string }
  | { type: "slide_step"; delta: -1 | 1 };
type CompanionBatch = {
  active: boolean;
  needsSnapshot?: boolean;
  actions: { actionId: string; sessionEpoch: string; action: CompanionAction }[];
};

function companionSnapshot(store: LiveMeeting) {
  const card = store.answers[0];
  const layers = splitAnswer(card?.raw ?? "");
  const cue = slideForQuestion(store);
  return {
    sessionEpoch: store.meetingId, uiLang: tr("zh", "en"),
    captions: store.utterances.slice(-40).map(row => ({
      speaker: row.spk && store.speakers[row.spk]?.confirmed !== false
        ? store.speakers[row.spk]?.name || row.spk : row.speaker,
      en: row.en, zh: row.zh,
    })),
    answer: card ? {
      id: card.id, reply: layers.reply || layers.notes, detail: layers.detail || (layers.reply && layers.notes),
      followups: layers.followups,
      status: card.status === "ready" ? "done" : card.status === "cancelled" ? "stopped"
        : card.status === "pending" && card.raw ? "streaming" : card.status,
    } : null,
    currentCue: cue ? {
      title: cue.title, text: cue.points.map(point => point.text).join("\n"),
      index: cue.n, total: cue.total,
    } : null,
  };
}

// Select by capture time even while the upload is in flight. A provisional
// match reserves only the ID. It never grants permission to read the asset.
function screenForQuestion(store: LiveMeeting, controller: ScreenController, question: string,
  at?: number, screenId?: string) {
  if (!store.screens.length) return;
  // Interviewers may refer to a visible problem just by asking for an approach.
  const implicit = !screenId && !referencesVisual(question) && !referencesProblem(question) &&
    classifyAnswerIntent({ question, scene: store.config?.scene, hasActiveScreen: true }).problemOrVisualRef;
  const input = { question: implicit ? "current screen" : question, at, screenId, allowPendingAsset: true };
  const stored = questionScreen(store.screens, input);
  if (stored) return stored;
  const candidates = store.screens.map(card => {
    if (card.status !== "pending" || card.stored) return card;
    const state = controller.getAssetState(card.id);
    return state === "capturing" || state === "storing" ? { ...card, stored: true } : card;
  });
  const selected = questionScreen(candidates, input);
  return selected && store.screens.find(card => card.id === selected.id);
}

function answerVision(config: AiConfig | null, deep: boolean) {
  const target = config?.resolved?.[deep ? "deep" : "answer"];
  const provider = config?.providers?.find(item => item.id === target?.provider);
  return {
    modelSupportsVision: !!(provider && target && (provider.defaults.vision === target.model ||
      (!provider.inviteExpiresAt && namedVision(target.model, provider.kind)))),
    localVisionAllowed: provider?.kind === "local" && isLoopbackUrl(provider.baseUrl),
  };
}

function questionMemory(store: LiveMeeting, automatic: boolean | undefined, picked: ScreenCard | undefined,
  solve: boolean, at: number) {
  const speech = questionSpeech(store.utterances, automatic);
  if (!solve) return buildMemory(speech, picked ? store.screens.filter(s => s.at <= picked.at) : []);
  // The chosen screen has its own prompt slot. Retrieval still sees the
  // question and recent words, without unrelated slides or old checkpoints.
  return buildMemory(speech.filter(row => row.at >= at - 90_000 && row.at <= at).slice(-8), [])
    .map(entry => ({ ...entry, text: entry.text.slice(-600) }));
}

export function useMeeting() {
  const wantListen = useRef(false),
    epoch = useRef(0),
    startAttempt = useRef(0),
    pausedAttempt = useRef(-1);
  const recognition = useRef<SpeechRecognition | null>(null);
  const stopSpeech = useRef<((abort?: boolean) => Promise<void>) | null>(null);
  const speechTimer = useRef<ReturnType<typeof setInterval> | undefined>(
    undefined,
  );
  const stopAudio = useRef(new Set<() => Promise<boolean>>());
  const draining = useRef<Promise<boolean> | null>(null);
  const saving = useRef(false);
  const saveAbort = useRef<AbortController | null>(null);
  const media = useRef<MediaStream[]>([]);
  const interruptedInputs = useRef(new Set<string>());
  const echoNoticed = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const translationQueue = useRef<string[]>([]);
  const translationRequests = useRef(new Map<string, AbortController>());
  const answers = useRef(new Map<string, AbortController>());
  const automaticAnswers = useRef(new Set<string>());
  const audioRequests = useRef(new Set<AbortController>());
  const previews = useMemo(() => {
    const translate = async (text: string, source: string, target: string, signal: AbortSignal) => {
      let result = "";
      await streamRequest("/api/translate", { text, source, target, preview: true }, packet => {
        if (packet.type === "reset") result = "";
        if (packet.type === "delta") result += packet.delta ?? "";
      }, signal);
      return hasNameMarker(result) ? "" : result;
    };
    const available = () => wantListen.current && !translationQueue.current.length && !translationRequests.current.size;
    return {
      mic: new LiveTranslation(translate, interimZh => useGlossStore.setState({ interimZh }), available),
      cloud: new LiveTranslation(translate, cloudDraftZh => useGlossStore.setState({ cloudDraftZh }), available),
    };
  }, []);
  const autoTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const screenRef = useRef<ScreenController | null>(null);
  screenRef.current ??= new ScreenController();
  const screen = screenRef.current;
  const notesRef = useRef<CheckpointRunner | null>(null);
  notesRef.current ??= new CheckpointRunner();
  const notes = notesRef.current;

  // v2 pipeline state (strictly active only when `speechPipeline === "v2"`).
  const v2Pipelines = useRef(new Set<ReturnType<typeof createV2SpeechPipeline>>());
  const lastV2Pipeline = useRef<ReturnType<typeof createV2SpeechPipeline> | null>(null);
  const v2DownstreamHandled = useRef(new Map<string, string>());

  // Voices on the other side, told apart by voiceprint (setting: diarize).
  const voices = useRef<MeetingSpeakers | null>(null);
  const applyVoiceChanges = useCallback(() => {
    const changes = voices.current?.drainChanges();
    if (!changes?.size) return;
    useGlossStore.setState(s => ({
      utterances: s.utterances.map(row => row.speakerRef?.source !== "user" && changes.has(row.id) ? { ...row, spk: changes.get(row.id) } : row),
    }));
  }, []);
  const refineVoices = useCallback(() => {
    const names = Object.entries(useGlossStore.getState().speakers)
      .filter(([, speaker]) => speaker.name).map(([id]) => id);
    voices.current?.refine(names);
    applyVoiceChanges();
  }, [applyVoiceChanges]);
  const whoIsSpeaking = useCallback((wav: ArrayBuffer, previous?: string) => {
    const { config, speakers } = useGlossStore.getState();
    if (!config?.diarize) return;
    if (!voices.current) {
      voices.current = new MeetingSpeakers();
      voices.current.restore(Object.entries(speakers).map(([id, s]) => ({ id, ...s })));
    }
    voices.current.threshold = SEGMENT_SEPARATION[config.separation];
    voices.current.max = config.speakerMax || 8;
    const wave = wavSamples(wav);
    const print = wave ? voiceprint(to16k(wave.samples, wave.rate)) : null;
    const ticket = voices.current.observe(print, previous);
    const snapshot = voices.current.snapshot();
    useGlossStore.setState(s => ({
      speakers: {
        ...s.speakers,
        ...Object.fromEntries(snapshot.map(v => [v.id, {
          ...s.speakers[v.id], count: v.count, featureVersion: v.featureVersion,
          centroid: v.centroid.map(x => Math.round(x * 1000) / 1000),
        }])),
      },
    }));
    applyVoiceChanges();
    return ticket;
  }, [applyVoiceChanges]);
  const pumpTranslations = useCallback(() => {
    while (
      translationRequests.current.size < 3 &&
      translationQueue.current.length
    ) {
      const id = translationQueue.current.shift()!;
      const state = useGlossStore.getState();
      const row = state.utterances.find((u) => u.id === id);
      if (!row || translationRequests.current.has(id)) continue;
      const source = row.lang ?? "en",
        target = row.tl ?? "zh";
      // A Chinese meeting translated into Chinese needs no translation, nor
      // does one the user chose not to translate, and privacy mode without a
      // local model (or the browser's translator) has nothing to translate with.
      const config = state.config;
      const mode = config?.translateMode ?? "full";
      const { preceding, joinedFrom, lead } = captionContext(state.utterances, id);
      const idx = state.utterances.findIndex((u) => u.id === id);
      const priorRow = idx > 0 ? state.utterances[idx - 1] : undefined;
      const labeledPreceding = joinedFrom ? undefined : formatPreceding(preceding, priorRow, row, state.speakers);
      const inputText = joinedFrom ? lead + " " + row.en : row.en;
      const entries = activeGlossaryEntries(state.glossary, config?.activePresetId);
      const compound = (output: string) => retainedCompound(inputText, target, output, entries, state.utterances);
      const keepEcho = (output: string) => canKeepUnchanged(inputText, target, output, entries, config?.myNames) || !!compound(output);
      const startedMode = mode;
      const controller = new AbortController();
      const ownsRow = () => {
        const latest = useGlossStore.getState();
        if (latest.meetingId !== state.meetingId || translationRequests.current.get(id) !== controller) return false;
        const current = latest.utterances.find(u => u.id === id);
        return current?.en === row.en && current.tl === row.tl && current.lang === row.lang;
      };
      const release = () => {
        if (translationRequests.current.get(id) !== controller) return;
        translationRequests.current.delete(id);
        pumpTranslations();
      };
      // Retrying a V2 caption uses the ordinary translation stream. Keep its
      // archived translation state in sync without adding V2 metadata to V1.
      const update = (patch: Partial<Utterance>) => {
        if (row.captionStatus && patch.status)
          patch.translationStatus = patch.status === "translating" ? "pending" : patch.status;
        state.updateUtterance(id, patch);
      };
      const staleConfig = () => {
        const cur = useGlossStore.getState().config;
        return (cur?.translateMode ?? "full") !== startedMode || (!!cur?.targetLang && cur.targetLang !== target);
      };
      const settleIfTranslating = () => {
        const latest = useGlossStore.getState();
        if (latest.utterances.find((u) => u.id === id)?.status === "translating")
          update({ status: "final", zh: undefined });
      };
      if (
        source === target ||
        mode === "off" ||
        (config?.privacy && !config.resolved.translate && !config.localTranslate)
      ) {
        update({ status: "final", zh: undefined });
        continue;
      }
      translationRequests.current.set(id, controller);
      // Glosses for the hard words only: the user chose that for this
      // meeting, or (when the language is detected per sentence) follows this
      // one. Not when they asked for this sentence's translation.
      if (
        row.glossed !== false &&
        isLang(source) &&
        (mode === "gloss" || (config?.meetingLang === "auto" && config.understood.includes(source)))
      ) {
        update({ glossed: true, status: "translating", error: undefined });
        void api<{ words: HardWord[] } & Timing>("/api/annotate", {
          method: "POST",
          signal: controller.signal,
          body: JSON.stringify({ text: row.en, lang: source }),
        })
          .then((r) => {
            if (!ownsRow()) return;
            if (controller.signal.aborted || staleConfig()) { settleIfTranslating(); return; }
            update({
              status: "final",
              notes: r.words,
              zh: undefined,
              model: r.model,
              usage: r.usage,
              cached: r.cached,
              firstTokenMs: r.totalMs,
              totalMs: r.totalMs,
            });
          })
          // A missing gloss is no loss: the sentence is still there.
          .catch(() => {
            if (!ownsRow()) return;
            if (controller.signal.aborted || staleConfig()) settleIfTranslating();
            else update({ status: "final", notes: [] });
          })
          .finally(release);
        continue;
      }
      update({
        status: "translating",
        error: undefined,
        firstTokenMs: undefined,
        totalMs: undefined,
      });
      // Joined to the row before: that row's translation moves under this one
      // at once and grows into the translation of the whole passage, so the
      // passage is translated once, in place, and never shown or spoken twice.
      const ownTranslation = row.zh;
      let draft = row.zh ?? "";
      if (joinedFrom) {
        const prior = state.utterances.find((u) => u.id === joinedFrom);
        const rejoined = row.joinedFrom === joinedFrom && row.translationLead === lead;
        if (!rejoined) draft = [prior?.zh, row.zh].filter(Boolean).join(LANGUAGES[target]?.cjk ? "" : " ");
        state.updateUtterance(joinedFrom, { translatedWithNext: true });
        state.updateUtterance(id, { joinedFrom, translationLead: lead, zh: draft || undefined });
        interpreter.continueIn(joinedFrom, id);
      }
      /** The request did not finish: the row before shows its own translation again. */
      const undoJoin = () => {
        if (!joinedFrom) return;
        const latest = useGlossStore.getState();
        latest.updateUtterance(joinedFrom, { translatedWithNext: undefined });
        latest.updateUtterance(id, { joinedFrom: undefined, translationLead: undefined, zh: ownTranslation });
      };
      void (async () => {
        try {
          if (state.config?.localTranslate && isLang(source) && !joinedFrom) {
            const began = performance.now();
            const local = await Promise.race([
              translateOnDeviceIfReady(row.en, source, target),
              new Promise<null>((resolve) =>
                setTimeout(() => resolve(null), 180),
              ),
            ]);
            if (!ownsRow()) return;
            if (controller.signal.aborted || staleConfig()) {
              controller.abort();
              settleIfTranslating();
              return;
            }
            if (local && !hasNameMarker(local) && !isRunawayTranslation(row.en, local, target) && (!sameText(local, inputText) || keepEcho(local))) {
              const ms = Math.round(performance.now() - began);
              const translation = compound(local) || local;
              interpreter.translationProgress(id, translation, true);
              update({
                zh: translation,
                status: "final",
                firstTokenMs: ms,
                totalMs: ms,
                model: tr("浏览器本地翻译", "Browser On-Device"),
              });
              return;
            }
          }
          let zh = "", visible = draft;
          await streamRequest(
            "/api/translate",
            // Keep the draft visible locally while the model translates the whole source.
            { text: inputText, source, target, preceding: labeledPreceding },
            (p) => {
              if (!ownsRow()) { controller.abort(); return; }
              if (controller.signal.aborted || staleConfig()) {
                controller.abort();
                undoJoin();
                settleIfTranslating();
                return;
              }
              if (p.type === "reset") {
                zh = "";
                state.updateUtterance(id, {
                  firstTokenMs: undefined,
                  totalMs: undefined,
                });
              }
              if (p.type === "delta") {
                zh += p.delta || "";
                if (hasNameMarker(zh) || (row.captionStatus && sameText(zh, inputText) && !keepEcho(zh))) return;
                interpreter.translationProgress(id, zh);
                visible = streamedTranslation(visible, zh);
                state.updateUtterance(id, {
                  zh: visible,
                  ...(row.captionStatus ? { translationStatus: "streaming" as const } : {}),
                  firstTokenMs: p.firstTokenMs,
                  model: p.model,
                });
              }
              if (p.type === "done") {
                zh = compound(zh) || zh;
                const untranslated = sameText(zh, inputText) && !keepEcho(zh);
                if (hasNameMarker(zh) || (row.captionStatus && (!zh.trim() || untranslated)))
                  throw new Error(tr("未收到译文，请重试。", "No translation received. Please retry."));
                interpreter.translationProgress(id, zh, true);
                // Already in the user's language (auto-detected meetings): nothing to join either.
                if (untranslated) undoJoin();
                update({
                  status: "final",
                  totalMs: p.totalMs,
                  cached: p.cached,
                  usage: p.usage,
                  zh: untranslated ? undefined : zh || draft || undefined,
                });
                // A server can keep the connection open after its terminal
                // packet. This stream no longer owns the row or a queue slot.
                release();
              }
            },
            controller.signal,
          );
          if (ownsRow() && (controller.signal.aborted || staleConfig())) { undoJoin(); settleIfTranslating(); }
        } catch (error) {
          if (!ownsRow()) return;
          undoJoin();
          if (controller.signal.aborted || staleConfig()) settleIfTranslating();
          else
            update({
              status: "error",
              error: errorText(error),
            });
        } finally {
          release();
        }
      })();
    }
  }, []);
  const retryTranslation = useCallback(
    (id: string) => {
      if (translationQueue.current.includes(id)) return;
      const active = translationRequests.current.get(id);
      if (active) {
        const row = useGlossStore.getState().utterances.find(u => u.id === id);
        if (!row || row.status === "translating") return;
        // A corrected caption can expose Retry while the previous input's
        // stream is draining. Its eventual finally must not release this one.
        translationRequests.current.delete(id);
        active.abort();
      }
      translationQueue.current.push(id);
      useGlossStore.getState().updateUtterance(id, { status: "translating" });
      pumpTranslations();
    },
    [pumpTranslations],
  );
  /** The full translation of a sentence that only had glosses. */
  const translateAnyway = useCallback(
    (id: string) => {
      useGlossStore.getState().updateUtterance(id, { glossed: false });
      retryTranslation(id);
    },
    [retryTranslation],
  );

  const stopAnswer = useCallback((id: string) => {
    answers.current.get(id)?.abort();
    answers.current.delete(id);
    automaticAnswers.current.delete(id);
    const store = useGlossStore.getState();
    const card = store.answers.find((a) => a.id === id);
    if (card?.status === "pending")
      store.updateAnswer(id, { status: "cancelled" });
    if (card?.utteranceId)
      store.updateUtterance(card.utteranceId, { answered: false });
  }, []);
  const stopAllAnswers = useCallback(() => {
    for (const id of [...answers.current.keys()]) stopAnswer(id);
  }, [stopAnswer]);

  useEffect(() => useGlossStore.subscribe((s, prev) => {
    if (s.answers === prev.answers || !answers.current.size) return;
    for (const card of s.answers) {
      if (card.status !== "pending" || !card.sourceRevised || !answers.current.has(card.id)) continue;
      stopAnswer(card.id);
    }
  }), [stopAnswer]);

  // Stopping a share cancels summaries and removes their pending cards before
  // save() runs. Keep the references, without retaining draft OCR or thumbnails.
  useEffect(() => useGlossStore.subscribe((s, prev) => {
    if (s.meetingId !== prev.meetingId || s.screenState !== "off" || s.screens.length >= prev.screens.length) return;
    const referenced = new Set(s.answers.filter(a => a.status === "ready" || a.status === "pending").map(a => a.screenId));
    const remaining = new Set(s.screens.map(card => card.id));
    const removed = prev.screens.filter(card => card.status === "pending" && card.stored &&
      !("summaryPending" in card && card.summaryPending) &&
      referenced.has(card.id) && !remaining.has(card.id) && screen.getAssetState(card.id) === "released");
    if (!removed.length) return;
    const references = removed.map(({ id, n, at, source }) => ({
      id, n, at, source, status: "pending" as const, stored: true, summaryPending: true,
      raw: "", title: "", summary: "", points: [],
    }));
    useGlossStore.setState({ screens: [...s.screens, ...references].sort((a, b) => a.at - b.at) });
  }), [screen]);

  /** Any question: heard in the meeting or typed, to answer or to explain. */
  const ask = useCallback(
    (input: AskInput): string | undefined => {
      const store = useGlossStore.getState();
      const utterance = input.utteranceId ? store.utterances.find(u => u.id === input.utteranceId) : undefined;
      if (input.utteranceId && !utterance && !input.continueId) return;
      const question = (utterance && !input.continueId && input.asker !== "typed" ? utterance.en : input.question).trim();
      if (!question || saving.current) return;
      const prior = input.continueId ? store.answers.find(a => a.id === input.continueId) : undefined;
      if (input.continueId && (!prior?.truncated || prior.sourceRevised || answers.current.has(prior.id))) return;
      const retry = input.retryId ? store.answers.find(a => a.id === input.retryId) : undefined;
      if (input.retryId && !retry) return;
      const original = prior ?? retry;
      const search = availableSearch(store.config);
      const at = utterance?.heardAt ?? utterance?.at;
      const screenId = original ? original.screenId : input.screenId;
      const excludeScreen = !!input.excludeScreen || (!!original && !screenId);
      const candidate = excludeScreen ? undefined : screenForQuestion(store, screen, question, at, screenId);
      const deep = input.deep ?? original?.deep ?? false;
      const vision = answerVision(store.config, deep);
      const explicitSolve = input.explicitSolve === true;
      // Until provider settings have hydrated, a text question must not
      // request an image or enable trial search by default.
      const policy = store.config?.resolved ? decideAnswerPolicy({
        question, scene: store.config?.scene, mode: input.mode, deep, automatic: input.automatic,
        explicitSolve, excludeScreen, candidateScreen: candidate,
        explicitAttach: original ? original.imageRequested === true && input.attach !== false : input.attach,
        screenOn: !!candidate && (store.screenState === "on" || store.source === "demo" ||
          (!input.automatic && (!!screenId || candidate.source === "paste"))),
        choosingCrop: store.cropOpen, manualScreenCapture: !!candidate && !!input.automatic && useScreenPrefs.getState().manual,
        screenMode: store.config?.screenMode, privacy: store.config?.privacy, ...vision,
        webRequested: !prior && search ? input.web : false,
        trialDefaultWeb: !input.automatic && search?.kind === "trial",
      }) : { intent: "grounded" as const, bindScreenId: null, attachImage: false, useWebSearch: false };
      const intent: AnswerIntent = original?.intent ?? policy.intent;
      const web = policy.useWebSearch;
      const picked = candidate && (policy.bindScreenId === candidate.id || (!input.automatic && screenId && !store.cropOpen))
        ? candidate : undefined;
      const attachImage = !!picked && policy.attachImage;
      const shown = picked?.status === "ready" ? describedScreen(store.screens, picked) : picked;
      if (!attachImage && !input.automatic && (explicitSolve || (picked && (input.attach || deep)))) {
        if (!vision.modelSupportsVision)
          toast.message(tr("所选问答模型无法看图。请选择支持图片的模型，或使用画面摘要。",
            "The selected model cannot read images. Choose a vision model or use the screen summary."));
        else if (explicitSolve && shown?.status !== "ready")
          toast.message(tr("暂时无法使用截图，请在画面摘要完成后重试。", "The screenshot is unavailable. Retry when the summary is ready."));
      }
      if (explicitSolve && !prior && !attachImage && shown?.status !== "ready") return;
      if (
        input.utteranceId &&
        store.answers.some(
          (a) => a.status === "pending" && a.utteranceId === input.utteranceId,
        )
      )
        return;
      if (answers.current.size >= 3) {
        const oldestAutomatic = automaticAnswers.current.values().next().value;
        if (oldestAutomatic) stopAnswer(oldestAutomatic);
        else if (input.automatic) return;
        else stopAnswer(answers.current.keys().next().value!);
      }
      const id = prior?.id ?? store.startAnswer({
        question,
        utteranceId: input.utteranceId,
        ...(utterance ? { sourceKey: sourceKey(utterance, store.speakers), sourceSegments: utterance.segmentIds } : {}),
        mode: input.mode,
        deep, intent, imageRequested: attachImage,
        typed: input.asker === "typed",
        screenId: picked?.id,
        screenN: picked?.n || undefined,
        screenLabel: picked && [shown?.title, new Date(picked.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })].filter(Boolean).join(" · "),
        searchKind: web ? search?.kind : undefined,
      });
      if (prior) store.updateAnswer(id, { status: "pending", error: undefined });
      const controller = new AbortController();
      answers.current.set(id, controller);
      if (input.automatic) automaticAnswers.current.add(id);
      if (input.utteranceId)
        store.updateUtterance(input.utteranceId, { answered: true });
      const previousText = prior?.raw ?? "";
      let requestedWeb = false;
      let streamed = "";
      let raw = previousText;
      // Some mobile connections neither close nor deliver an SSE error. Free
      // the slot even when the transport ignores abort. A continuation can
      // reuse this card id, so old packets and cleanup must check ownership.
      let idle: ReturnType<typeof setTimeout>;
      const active = () => answers.current.get(id) === controller && !controller.signal.aborted;
      const release = () => {
        clearTimeout(idle);
        if (answers.current.get(id) !== controller) return;
        answers.current.delete(id);
        automaticAnswers.current.delete(id);
      };
      const fail = (error: string) => {
        if (!active()) return;
        release();
        if (useGlossStore.getState().meetingId !== store.meetingId) return;
        store.updateAnswer(id, { status: "error", error });
        if (input.utteranceId) store.updateUtterance(input.utteranceId, { answered: false });
      };
      const watch = () => {
        clearTimeout(idle);
        idle = setTimeout(() => {
          fail(tr("回答超时，请重试。", "Answer timed out. Please try again."));
          controller.abort();
        }, deep ? 120_000 : 60_000);
      };
      controller.signal.addEventListener("abort", release, { once: true });
      watch();
      const request = async () => {
        let sendImage = attachImage;
        if (shown?.status === "pending" && sendImage) {
          const state = screen.getAssetState(shown.id);
          sendImage = state === "capturing" || state === "storing"
            ? await screen.waitForStored(shown.id, controller.signal)
            : state === "stored" || (!state && shown.stored === true);
        }
        const current = useGlossStore.getState();
        if (!active() || current.meetingId !== store.meetingId) return;
        if (sendImage) {
          const role = deep ? "deep" : "answer";
          const target = current.config?.resolved[role];
          const currentVision = answerVision(current.config, deep);
          if (!currentVision.modelSupportsVision || target?.ref !== store.config?.resolved[role]?.ref ||
              current.config?.screenMode === "local" || (current.config?.privacy && !currentVision.localVisionAllowed))
            sendImage = false;
        }
        const latest = shown && current.screens.find(card => card.id === shown.id);
        const summary = latest?.status === "ready" ? screenMemoryText(latest) : "";
        if (explicitSolve && !prior && !sendImage && !summary)
          throw new Error(tr("截图未保存，请重新抓屏。", "The screenshot was not saved. Capture it again."));
        const solve = intent === "solve" && !prior;
        requestedWeb = web && !current.config?.privacy;
        await streamRequest(
          "/api/ask",
          {
            question, intent,
            supportsContinuation: true,
            ...(prior && { continuation: { text: prior.raw, web: prior.web, sources: prior.sources, retrievalMode: prior.retrievalMode } }),
            mode: input.mode,
            deep,
            asker: input.asker,
            automatic: !!input.automatic,
            allowBuiltin: store.source === "demo" || store.sample,
            memory: questionMemory(store, input.automatic, picked, solve, utterance?.at ?? Date.now()),
            notes: solve ? [] : liveNotes(store),
            participants: participants(store.speakers),
            brief: !solve && store.brief?.status === "ready" ? store.brief.text : undefined,
            meetingId: store.meetingId,
            screen: shown
              ? { id: shown.id, n: picked?.n, text: summary }
              : undefined,
            attachImage: sendImage,
            web: requestedWeb,
            // Presenting: the slide on screen, so answers tie into it.
            slide: slideForQuestion(store),
          },
          (p: StreamPacket) => {
            if (!active()) return;
            if (p.type === "reset") {
              streamed = "";
              raw = previousText;
              store.updateAnswer(id, { raw });
            }
            if (p.type === "sources")
              store.updateAnswer(id, {
                sources: p.sources,
                retrievalMode: p.retrievalMode,
              });
            if (p.type === "notice") store.updateAnswer(id, { notice: p.notice });
            if (p.type === "web")
              store.updateAnswer(id, { web: { query: p.query ?? "", service: p.service ?? "", results: p.results ?? [] } });
            if (p.type === "delta") {
              if (p.delta) watch();
              streamed += p.delta ?? "";
              raw = previousText
                ? (typeof continueAnswerText === "function"
                  ? continueAnswerText(previousText, streamed)
                  : `${previousText}\n\n${streamed}`)
                : streamed;
              store.updateAnswer(id, {
                raw,
                firstTokenMs: p.firstTokenMs,
                model: p.model,
              });
            }
            if (p.type === "done") {
              release();
              store.updateAnswer(id, {
                status: "ready",
                truncated: p.truncated === true,
                totalMs: p.totalMs,
                firstTokenMs: p.firstTokenMs,
                usage: p.usage,
                imageAttached: p.imageAttached,
              });
            }
          },
          controller.signal,
        );
      };
      void request()
        .catch((error) => fail(errorText(error)))
        .finally(() => {
          release();
          if (requestedWeb && search?.kind === "trial" && !useGlossStore.getState().config?.privacy)
            void refreshInvitationSearch(store.config).catch(() => {});
        });
      return id;
    },
    [stopAnswer, screen],
  );

  const lastSnap = useRef(-Infinity);
  const snapping = useRef(false);
  const snapSolve = useCallback(async () => {
    const now = performance.now();
    if (snapping.current || now - lastSnap.current < 600 || saving.current) return;
    lastSnap.current = now;
    const store = useGlossStore.getState();
    if (store.screenState !== "on" || !screen.watching) {
      toast.message(tr("请先共享屏幕后再使用抓屏解题。", "Share a screen or window first to solve from screen."));
      return;
    }
    if (store.cropOpen) {
      toast.message(tr("请先确认共享区域。", "Confirm the shared area first."));
      return;
    }
    snapping.current = true;
    try {
      const snap = await screen.snapForAsk({ forceFresh: true });
      if (store.meetingId !== useGlossStore.getState().meetingId || saving.current) return;
      if (!snap) {
        toast.message(tr("未能抓取当前画面，请检查共享状态。", "Could not capture the screen. Check screen sharing."));
        return;
      }
      const { card, stored } = snap;
      ask({
        question: tr("请针对当前屏幕上的题目或问题，先用自然口语讲清解题思路，再给出完整代码或步骤。",
          "Walk through the approach for the problem on screen in natural spoken words, then give the complete code or steps."),
        mode: "reply", asker: "typed", screenId: card.id, attach: stored, explicitSolve: true, web: false,
      });
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      snapping.current = false;
    }
  }, [screen, ask]);

  useEffect(() => {
    if (isWebOnly) return;
    const host = "/api/companion/host";
    const hostId = crypto.randomUUID();
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let active = false;
    let previous: LiveMeeting | undefined;
    // One request at a time. Coalesce streaming tokens and poll with only the
    // meeting ID while the displayed content is unchanged.
    const sync = async () => {
      try {
        if (!active) active = (await api<{ active: boolean }>(host + "/active", { signal })).active;
        if (!active || signal.aborted) return;
        const store = useGlossStore.getState();
        if (!store.loaded || !store.config || !store.meetingId) return;
        const dirty = !previous || previous.meetingId !== store.meetingId ||
          previous.answers !== store.answers || previous.utterances !== store.utterances ||
          previous.speakers !== store.speakers || previous.presentation !== store.presentation ||
          previous.config !== store.config;
        const batch = await api<CompanionBatch>(host + (dirty ? "/snapshot" : "/actions"), {
          method: "POST", signal,
          body: JSON.stringify({
            hostId, sharing: screen.watching, listening: store.listening,
            ...(dirty ? companionSnapshot(store) : { sessionEpoch: store.meetingId }),
          }),
        });
        active = batch.active;
        previous = active && !batch.needsSnapshot ? store : undefined;
        for (const { action, sessionEpoch } of batch.actions) {
          const current = useGlossStore.getState();
          if (signal.aborted || saving.current || current.meetingId !== sessionEpoch) continue;
          if ("answerId" in action && action.answerId && action.answerId !== current.answers[0]?.id) continue;
          switch (action.type) {
            case "snap_solve": void snapSolve(); break;
            case "stop_answer":
              if (current.answers[0]?.status === "pending") stopAnswer(action.answerId);
              break;
            case "slide_step": stepSlide(action.delta); break;
            case "ask": ask({ question: action.question, mode: action.mode, asker: "typed" }); break;
          }
        }
      } catch {
        active = false;
        previous = undefined;
      } finally {
        if (!signal.aborted) timer = setTimeout(sync, active ? 150 : 2000);
      }
    };
    void sync();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [ask, screen, snapSolve, stopAnswer]);

  // Someone turned to the user: flash, then a recap of the last 45 seconds
  // and a reply. Returns whether it did (the reply replaces the auto answer).
  const lastAlert = useRef(0);
  const maybeAlert = useCallback(
    (row: Utterance) => {
      const store = useGlossStore.getState();
      const config = store.config;
      if (!config?.alertOn || row.speaker === "me") return false;
      // With one microphone the user's own words are in the mix too, so only
      // their name counts; computer audio and the demo are the other side.
      const remote =
        row.speaker === "them" || store.source === "tab" || store.source === "demo";
      const hit = addressedTo(row.en, {
        names: config.myNames,
        // "What do you think, Marc?" is for Marc.
        others: Object.values(store.speakers).flatMap((s) => (s.name ? [s.name] : [])),
        scope: remote ? config.alertScope : "name",
      });
      if (!hit || Date.now() - lastAlert.current < 20_000) return false;
      lastAlert.current = Date.now();
      store.updateUtterance(row.id, { addressed: true });
      const answerId = ask({
        question: row.en,
        mode: "addressed",
        utteranceId: row.id,
        asker: "them",
        automatic: true,
      });
      if (!answerId) return false;
      const name = hit.by === "name" ? hit.name : undefined;
      if (name) store.updateAnswer(answerId, { name });
      raiseAlert({ at: Date.now(), answerId, name });
      return true;
    },
    [ask],
  );
  /** Reply to a question heard in the meeting (auto answer or a row's button). */
  const runAnswer = useCallback(
    (question: string, utteranceId?: string, automatic = false, boundScreenId?: string | null) => {
      const row = utteranceId
        ? useGlossStore.getState().utterances.find((u) => u.id === utteranceId)
        : undefined;
      ask({
        question,
        mode: "reply",
        utteranceId,
        asker: row?.speaker === "me" ? "me" : "them",
        automatic,
        screenId: boundScreenId ?? undefined,
        excludeScreen: boundScreenId === null,
      });
    },
    [ask],
  );

  const autoAnswer = useCallback(
    (id: string, question: string) => {
      const store = useGlossStore.getState();
      const { qaMode, meetingId } = store;
      if (!qaMode) return;
      const utterance = store.utterances.find(row => row.id === id);
      const boundScreenId = utterance && screenForQuestion(store, screen, question, utterance.heardAt ?? utterance.at)?.id;
      clearTimeout(autoTimers.current.get(id));
      autoTimers.current.set(
        id,
        setTimeout(() => {
          autoTimers.current.delete(id);
          const current = useGlossStore.getState();
          if (!current.qaMode || current.meetingId !== meetingId || saving.current) return;
          const index = current.utterances.findIndex(u => u.id === id);
          const row = current.utterances[index];
          if (!row || row.speaker === "me" || row.answered || !isUtteranceDownstreamReady(row)) return;
          if (!row.isQuestion && !finishesPriorQuestion(current.utterances[index - 1], row)) return;
          if (current.answers.some(a => a.utteranceId === id && (a.status === "pending" || a.raw.trim()))) return;
          runAnswer(row.en, id, true, boundScreenId ?? null);
        }, openQuestionFragment(question) ? 4000 : 100),
      );
    },
    [runAnswer, screen],
  );
  const ingestFinal = useCallback(
    (input: string, origin?: Origin, voice?: string, cloudTranslation?: string, heardAt?: number, spokenAt?: number, speakerUncertain?: boolean) => {
      const text = input.replace(/\s+/g, " ").trim();
      if (!text) return;
      // Our own interpretation in the headphones, heard back through computer audio.
      if (
        origin?.channel === "system" &&
        interpreter.isOwnVoice(text, useGlossStore.getState().config?.meetingLang ?? "en")
      )
        return;
      // The live caption belongs to the microphone; computer audio leaves it alone.
      const ownsInterim = cloudTranslation === undefined && origin?.channel !== "system";
      const previous = cloudTranslation ?? (ownsInterim ? previews.mic.finalText(text) : "");
      if (ownsInterim) previews.mic.reset();
      const store = useGlossStore.getState(),
        last = store.utterances.at(-1),
        now = Date.now();
      if (
        last?.en.toLowerCase() === text.toLowerCase() &&
        last.channel === origin?.channel &&
        now - last.at < 2500
      ) {
        if (ownsInterim) store.setInterim("");
        return;
      }
      if (origin) {
        const echo = findEcho(store.utterances, text, origin.channel, now);
        if (echo) {
          // Computer audio only carries the remote side, so a sentence both
          // channels heard was said by them.
          if (origin.speaker === "them" && echo.speaker === "me") {
            store.updateUtterance(echo.id, { speaker: "them" });
            if (
              !maybeAlert({ ...echo, speaker: "them" }) &&
              echo.isQuestion &&
              !echo.answered
            )
              autoAnswer(echo.id, echo.en);
          }
          if (!echoNoticed.current) {
            echoNoticed.current = true;
            toast.message(
              tr(
                "麦克风收到了扬声器的声音，重复的句子已自动合并。戴耳机效果更好。",
                "Speaker echo picked up by mic was merged automatically. Headphones work best.",
              ),
            );
          }
          return;
        }
      }
      const row = store.addFinal(text, origin, voice, previous, heardAt, spokenAt);
      if (speakerUncertain) store.updateUtterance(row.id, { speakerUncertain: true });
      const continued = finishesPriorQuestion(last, row);
      if (continued && last) {
        clearTimeout(autoTimers.current.get(last.id));
        autoTimers.current.delete(last.id);
      }
      retryTranslation(row.id);
      // "Hi, I'm Marc": offer the name for the voice, unless the user already
      // named it. Only a confirmed name labels the voice (and reaches notes,
      // answers and minutes); glossary terms are never taken for names.
      if (voice && !speakerUncertain && !store.speakers[voice]?.name) {
        const activeTerms = activeGlossaryEntries(store.glossary, store.config?.activePresetId);
        const name = introducedName(text, activeTerms.flatMap((g) => [g.term, ...(g.aliases ?? [])]));
        if (name && store.suggestSpeakerName(voice, name, row.id)) {
          toast.message(
            tr(`说话人 ${voice} 可能叫「${name}」`, `Speaker ${voice} may be "${name}"`),
            {
              description: tr("确认后才会用这个名字。", "The name is used only once you confirm it."),
              action: { label: tr("确认", "Confirm"), onClick: () => useGlossStore.getState().acceptSpeakerName(voice) },
            },
          );
        }
      }
      if (saving.current || maybeAlert(row)) return row.id;
      // Questions you ask yourself are not answered automatically.
      if ((row.isQuestion || continued) && row.speaker !== "me" && !(continued && last?.answered)) autoAnswer(row.id, text);
      return row.id;
    },
    [retryTranslation, autoAnswer, maybeAlert, previews],
  );

  const updateInterim = useCallback((text: string, lane: "mic" | "cloud" = "mic", recognitionEvent = true) => {
    if (!wantListen.current) return;
    const store = useGlossStore.getState();
    const current = lane === "cloud" ? store.cloudDraft : store.interim;
    if (text === current && !recognitionEvent) return;
    if (text !== current) {
      if (lane === "cloud") useGlossStore.setState({ cloudDraft: text });
      else store.setInterim(text);
    }
    const config = store.config;
    const eligible = config && config.translateMode === "full" && config.meetingLang !== config.targetLang &&
      config.resolved.translate;
    previews[lane].observe(eligible ? text : "", config?.meetingLang ?? "en", config?.targetLang ?? "zh", recognitionEvent);
  }, [previews]);

  // Minutes and a follow-up email. Automatic after a real meeting (enough new
  // speech since the last minutes), or on demand from the minutes dialog.
  const minutesRequest = useRef<AbortController | null>(null);
  const makeMinutes = useCallback(async (auto = false, archiving = false) => {
    const store = useGlossStore.getState();
    const readyUtterances = store.utterances.filter(isUtteranceDownstreamReady);
    const last = readyUtterances.at(-1);
    if (minutesRequest.current || !last) return;
    const previous = store.minutes;
    if (auto) {
      if (!store.config?.autoMinutes) return;
      const covered = previous?.status === "ready" ? previous.coveredTo : -Infinity;
      const fresh = readyUtterances.filter((u) => u.at > covered);
      const revised = previous?.status === "ready" && previous.sourceStamp &&
        previous.sourceStamp !== sourceStamp(readyUtterances, store.speakers, covered);
      const updateExisting = revised || (archiving && previous?.status === "ready" && fresh.length > 0);
      const retryFailed = archiving && previous?.status === "error" && previous.coveredTo === last.at;
      if (!updateExisting && !retryFailed && (fresh.length < 8 || last.at - fresh[0].at < 120_000)) return;
    }
    const controller = new AbortController();
    minutesRequest.current = controller;
    // The mode they are written for: the template chosen in the dialog, else the meeting's.
    const scene = normalizeScene(isKnownScene(store.minutesTemplate) ? store.minutesTemplate : store.config?.scene);
    const stamp = sourceStamp(readyUtterances, store.speakers, last.at);
    const base = { at: Date.now(), coveredTo: last.at, data: previous?.data, scene: previous?.scene };
    useGlossStore.setState({ minutes: { ...base, status: "pending" } });
    try {
      const result = await api<Minutes>("/api/minutes", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({
          memory: buildMemory(readyUtterances, store.screens),
          template: store.minutesTemplate,
          notes: liveNotes(store),
          participants: participants(store.speakers),
        }),
      });
      const current = useGlossStore.getState();
      if (controller.signal.aborted || current.meetingId !== store.meetingId) return;
      if (sourceStamp(current.utterances, current.speakers, last.at) !== stamp)
        throw new Error(tr("原文已修订，请重新生成会后整理。", "The transcript changed. Generate minutes again."));
      useGlossStore.setState({
        minutes: { ...base, ...result, status: "ready", at: Date.now(), scene, sourceStamp: stamp },
      });
      const heads = (ui: "zh" | "en") => minutesHeadings(scene, ui);
      toast.success(scene === "general"
        ? tr("会后整理已生成：概要、行动项和跟进邮件", "Minutes ready: summary, action items & follow-up email")
        : tr(`${heads("zh").title}已生成`, `${heads("en").title} ready`), {
        action: {
          label: tr("查看", "View"),
          onClick: () => useGlossStore.setState({ minutesOpen: true }),
        },
      });
      return true;
    } catch (error) {
      if (!controller.signal.aborted)
        useGlossStore.setState({
          minutes: { ...base, status: "error", error: errorText(error) },
        });
      return false;
    } finally {
      if (minutesRequest.current === controller) minutesRequest.current = null;
    }
  }, []);

  // Lecture notes come without an email; one to the lecturer or TA is drafted
  // when asked for, and kept with the minutes.
  const draftMinutesEmail = useCallback(async () => {
    const store = useGlossStore.getState();
    const minutes = store.minutes;
    if (!minutes?.data || minutes.status === "pending") return false;
    try {
      const result = await api<{ email: Email; emailTranslation: Email; usage?: Minutes["usage"] }>("/api/minutes/email", {
        method: "POST",
        body: JSON.stringify({
          minutes: minutes.data,
          participants: participants(store.speakers),
          template: minutes.scene ?? store.minutesTemplate,
          notes: liveNotes(store),
        }),
      });
      useGlossStore.setState((s) =>
        s.minutes?.data && s.minutes.at === minutes.at
          ? {
              minutes: {
                ...s.minutes,
                data: { ...s.minutes.data, email: result.email, emailTranslation: result.emailTranslation },
                ...(result.usage && {
                  usage: s.minutes.usage
                    ? { ...s.minutes.usage, cost: (s.minutes.usage.cost ?? 0) + (result.usage.cost ?? 0) }
                    : result.usage,
                }),
              },
            }
          : {},
      );
      return true;
    } catch (error) {
      toast.error(errorText(error));
      return false;
    }
  }, []);

  const stop = useCallback((): Promise<boolean> => {
    clearAudioRepair();
    if (isMacDesktop) clearMacInputs();
    if (draining.current) return draining.current;
    const store = useGlossStore.getState();
    const id = store.meetingId;
    const wasListening = store.listening;
    wantListen.current = false;
    clearInterval(speechTimer.current);
    const interrupted = pausedAttempt.current === startAttempt.current;
    const attempt = ++startAttempt.current;
    if (interrupted) audioRequests.current.forEach(controller => controller.abort());
    const browserEnd = stopSpeech.current?.(interrupted);
    const channels = Array.from(stopAudio.current, (finish) => finish());
    // The recording pauses with the meeting: the paused stretch is not in it.
    pauseRecording();
    screen.stop();
    media.current.forEach((m) => m.getTracks().forEach((t) => t.stop()));
    media.current = [];
    timers.current.forEach(clearTimeout);
    timers.current = [];
    previews.mic.reset();
    previews.cloud.reset();
    // Don't offer a restart that would be discarded, or queue microphone
    // access that could take effect long after the user's gesture.
    if (wasListening) useGlossStore.setState({ captureDraining: true });
    store.setListening(false);
    store.setInterim("");
    useGlossStore.setState({ cloudDraft: "", cloudDraftZh: "", speechNotices: {} });
    useTranslationDrafts.setState({}, true);
    // A failed check stays on screen; checks that were only interrupted go.
    if (!store.preflight?.some((item) => item.status === "failed"))
      useGlossStore.setState({ preflight: null });
    void notes.stop();
    const drained = Promise.all([browserEnd, ...channels])
      .then(results => {
        if (id === useGlossStore.getState().meetingId && !isV2SpeechPipeline(useGlossStore.getState().config)) refineVoices();
        return !interrupted && !results.includes(false);
      })
      .catch((error) => {
        if (id === useGlossStore.getState().meetingId) store.setError(appError(error));
        return false;
      });
    draining.current = drained;
    void drained.then(async (ok) => {
      if (draining.current === drained) {
        draining.current = null;
        if (wasListening) useGlossStore.setState({ captureDraining: false });
      }
      if (!ok || !wasListening || saving.current || id !== useGlossStore.getState().meetingId || attempt !== startAttempt.current) return;
      await notes.stop(true);
      if (!saving.current && id === useGlossStore.getState().meetingId && attempt === startAttempt.current)
        await makeMinutes(true);
    });
    return drained;
  }, [screen, notes, makeMinutes, refineVoices]);
  useEffect(() => {
    if (!isWebOnly) return;
    const disconnected = () => {
      const current = useGlossStore.getState();
      if (!(current.listening || current.starting) || current.source === "demo") return;
      if (!Object.values(sttEngines(current.config, current.source)).includes("cloud")) return;
      void stop();
      toast.message(tr("网络已断开，云端听写已暂停。连接恢复后可继续聆听。", "Connection lost. Cloud transcription paused. Resume listening when you reconnect."));
    };
    window.addEventListener("offline", disconnected);
    return () => window.removeEventListener("offline", disconnected);
  }, [stop]);

  const cancelSave = useCallback(() => {
    saveAbort.current?.abort();
  }, []);
  const save = useCallback(async (saveScreens: boolean, skipMinutes = false, forcePartial = false, saveAudio = false) => {
    if (saving.current) return false;
    saving.current = true;
    const controller = new AbortController();
    saveAbort.current = controller;
    const before = useGlossStore.getState();
    const id = before.meetingId;
    const saveSignal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]);
    const archive = (checkpointOnly = false, audioStartAt?: number) => saveMeetingToHistory({
      saveScreens, checkpointOnly, audioStartAt, generateMinutes: !checkpointOnly && !skipMinutes, signal: saveSignal(),
    });
    try {
      minutesRequest.current?.abort();
      const receiving = before.listening || !!draining.current;
      const drained = stop();
      let snapshotSaved = false;
      if (receiving && !forcePartial) {
        const snapshot = await archive(true);
        if (snapshot.status === "pictures") return snapshot;
        if (snapshot.status === "failed") return false;
        snapshotSaved = snapshot.status === "saved";
      }
      if (forcePartial) {
        notes.abort();
        translationQueue.current = [];
        translationRequests.current.forEach((c) => c.abort());
        answers.current.forEach((c) => c.abort());
        audioRequests.current.forEach((c) => c.abort());
      } else {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
        const ok = await Promise.race([
          drained,
          new Promise<false>(resolve => signal.addEventListener("abort", () => resolve(false), { once: true })),
        ]);
        if (!ok) {
          toast.error(snapshotSaved
            ? tr("已收到的记录已存入会议库。最后一段听写尚未完成，可以重试。", "The received material is saved in the library. Retry to include the last speech segment.")
            : tr("听写仍有未完成的发言。可以重试，或只保留已收到的内容。", "Some speech is still unfinished. Retry or keep the material already received."));
          return false;
        }
      }
      if (id !== useGlossStore.getState().meetingId || controller.signal.aborted) return false;
      if (!forcePartial && !skipMinutes && before.config?.checkpoints) {
        const abort = () => notes.abort();
        controller.signal.addEventListener("abort", abort, { once: true });
        try { await notes.stop(true); }
        finally { controller.signal.removeEventListener("abort", abort); }
        if (id !== useGlossStore.getState().meetingId || controller.signal.aborted) return false;
      }
      const recording = saveAudio ? await collectRecording(id) : null;
      if (saveAudio && !recording) return { status: "audio" as const };
      if (id !== useGlossStore.getState().meetingId || controller.signal.aborted) return false;
      const result = await archive(false, recording?.segments[0]?.fromAt);
      if (result.status === "empty") return saveAudio ? { status: "audio" as const } : "saved" as const;
      if (result.status !== "saved") return result.status === "pictures" ? result : false;
      // The recording goes into the saved meeting only when asked for; otherwise
      // it is deleted with the meeting's other temporary data when it is cleared.
      if (recording && !await saveMeetingAudio(id, recording, AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)])))
        return { status: "audio" as const };
      return "saved" as const;
    } catch (error) {
      toast.error(errorText(error));
      return false;
    } finally {
      if (saveAbort.current === controller) saveAbort.current = null;
      saving.current = false;
    }
  }, [stop, notes]);
  const clear = useCallback(() => {
    // Saved with the meeting, or not wanted: the temporary recording goes now.
    void discardRecording(useGlossStore.getState().meetingId);
    v2DownstreamHandled.current.clear();
    for (const p of v2Pipelines.current) void p.stop("error");
    v2Pipelines.current.clear();
    lastV2Pipeline.current = null;
    notes.reset();
    minutesRequest.current?.abort();
    minutesRequest.current = null;
    voices.current = null;
    epoch.current++;
    void stop();
    stopAudio.current.clear();
    draining.current = null;
    translationQueue.current = [];
    translationRequests.current.forEach((c) => c.abort());
    answers.current.forEach((c) => c.abort());
    answers.current.clear();
    automaticAnswers.current.clear();
    audioRequests.current.forEach((c) => c.abort());
    autoTimers.current.forEach(clearTimeout);
    autoTimers.current.clear();
    screen.reset();
    useGlossStore.getState().clearSession();
  }, [stop, screen, notes]);

  // Chrome / Edge speech recognition: live captions while someone speaks.
  const listenInBrowser = useCallback(
    (origin: Origin | undefined, attempt: number) => {
      const store = useGlossStore.getState();
      const rec = getSpeechRecognition(store.config?.meetingLang ?? "en");
      if (!rec)
        throw new Error(
          tr(
            "浏览器不支持内置识别。请用 Chrome / Edge，或在 设置 → 高级 里换一种听写方式。",
            "Browser speech recognition is unavailable. Use Chrome/Edge, or choose another way to listen under Settings → Advanced.",
          ),
        );
      recognition.current = rec;
      const recordingEpoch = epoch.current;
      const segmenter = new LiveTranscriptSegmenter((text: string) => {
        if (recordingEpoch === epoch.current) ingestFinal(text, origin);
      });
      let running = true;
      let ending = false;
      let endTimer: ReturnType<typeof setTimeout> | undefined;
      let resolveEnd!: () => void;
      const ended = new Promise<void>((resolve) => { resolveEnd = resolve; });
      const finish = () => {
        clearTimeout(endTimer);
        rec.onend = rec.onresult = rec.onerror = null;
        if (pausedAttempt.current !== attempt) segmenter.flush();
        if (recognition.current === rec) {
          recognition.current = null;
          stopSpeech.current = null;
          useGlossStore.getState().setInterim("");
        }
        resolveEnd();
      };
      stopSpeech.current = (abort = false) => {
        if (abort) {
          ending = true;
          try { rec.abort(); } catch { /* already closed */ }
          finish();
        } else if (!ending) {
          ending = true;
          if (!running) finish();
          else {
            // Chrome sends its last result after stop(), before its end event.
            // A broken recognition service may never send end; keep its last interim.
            endTimer = setTimeout(() => {
              toast.message(tr("浏览器听写未返回结束信号，已保留最后收到的字幕。", "The browser recognizer did not finish. Its last available transcript was kept."));
              try { rec.abort(); } catch { /* already closed */ }
              finish();
            }, 4000);
            try { rec.stop(); } catch { finish(); }
          }
        }
        return ended;
      };
      speechTimer.current = setInterval(() => {
        if (attempt === startAttempt.current) updateInterim(segmenter.tick(), "mic", false);
      }, 200);
      let failures = 0;
      rec.onresult = (event) => {
        if (rec !== recognition.current || recordingEpoch !== epoch.current) return;
        failures = 0;
        updateInterim(
          segmenter.update(
            Array.from(event.results, (result) => ({
              text: result[0]?.transcript || "",
              final: result.isFinal,
            })),
          ),
        );
      };
      rec.onerror = (event) => {
        if (ending || event.error === "aborted" || event.error === "no-speech") return;
        failures++;
        if (
          event.error === "not-allowed" ||
          event.error === "audio-capture" ||
          event.error === "language-not-supported" ||
          failures >= 3
        ) {
          stop();
          const message =
            event.error === "not-allowed"
              ? tr(
                  "麦克风权限被拒绝，请在浏览器地址栏允许麦克风访问。",
                  "Microphone permission denied. Allow mic access in the browser address bar.",
                )
              : event.error === "language-not-supported"
                ? tr(
                    "浏览器识别不支持这种会议语言。请在设置中切换到云端麦克风识别。",
                    "Browser speech recognition does not support this language. Switch to Cloud STT in Settings.",
                  )
                : tr(
                    "浏览器语音识别连接失败。请在设置中切换到云端麦克风识别。",
                    "Browser speech recognition failed to connect. Switch to Cloud STT in Settings.",
                  );
          store.setError(message);
          toast.error(message);
        }
      };
      rec.onend = () => {
        running = false;
        if (ending || !wantListen.current || recognition.current !== rec) { finish(); return; }
        segmenter.flush();
        updateInterim("");
        timers.current.push(
          setTimeout(
            () => {
              if (wantListen.current && recognition.current === rec)
                try {
                  running = true;
                  rec.start();
                } catch {
                  running = false;
                  stop();
                }
            },
            failures ? 1000 : 180,
          ),
        );
      };
      try { rec.start(); } catch (error) { finish(); throw error; }
    },
    [ingestFinal, stop, updateInterim],
  );
  const inputLost = useCallback((origin: Origin | undefined, attempt: number, currentEpoch: number, restored = false) => {
    const state = useGlossStore.getState();
    if (attempt !== startAttempt.current || epoch.current !== currentEpoch || !state.listening) return;
    const channel = origin?.channel ?? "mic";
    const lost = interruptedInputs.current;
    if (restored) {
      if (lost.delete(channel)) toast.dismiss(`${channel}-signal-lost`);
      return;
    }
    lost.add(channel);
    // A Mac lane may have been denied, ended or replaced since the last
    // interruption. Only a current stream with real samples counts as a peer.
    const other = channel === "mic" ? "system" : "mic";
    if (isMacDesktop && state.source === "both") {
      if (macInputReceiving(other)) lost.delete(other);
      else lost.add(other);
    }
    if (origin?.channel === "mic" && !useSharedAudio.getState().repair && !lost.has("system")) {
      toast.warning(tr(
        "麦克风信号中断。请检查麦克风，电脑声音会继续收录。",
        "Microphone signal lost. Check your microphone. Computer audio will continue.",
      ), { id: "mic-signal-lost" });
      return;
    }
    if (origin?.channel === "system" && state.source === "both" && !lost.has("mic")) {
      toast.warning(tr(
        "电脑声音中断。请检查共享音频，麦克风会继续收录。",
        "Computer audio interrupted. Check audio sharing. The microphone will continue.",
      ), { id: "system-signal-lost" });
      return;
    }
    void stop();
    if (lost.size > 1) {
      toast.dismiss("mic-signal-lost");
      toast.dismiss("system-signal-lost");
      state.setError(tr(
        "麦克风和电脑声音均已中断，已暂停收音。请检查设备，再点「开始聆听」继续。",
        "Both audio inputs were interrupted. Listening paused. Check your devices and select Start listening to resume.",
      ));
      return;
    }
    state.setError(origin?.channel === "system" ? tr(
      "电脑声音中断，已暂停收音。请重新共享音频。",
      "Computer audio interrupted. Listening paused. Share the audio again.",
    ) : tr(
      "麦克风信号中断，已暂停收音。请关闭占用麦克风的应用，再点「开始聆听」继续本场会议。",
      "Microphone signal lost. Listening paused. Close other apps using the microphone, then select Start listening to continue this meeting.",
    ));
  }, [stop]);
  const inputLag = useCallback((origin: Origin | undefined, attempt: number, currentEpoch: number, cause: "stalled" | "slow" | null) => {
    const channel = origin?.channel ?? "mic";
    if (cause === null) {
      if (useInputLag.getState()[channel]?.attempt === attempt) useInputLag.setState({ [channel]: undefined });
      return;
    }
    if (attempt !== startAttempt.current || epoch.current !== currentEpoch || !useGlossStore.getState().listening) return;
    useInputLag.setState({ [channel]: { attempt, cause } });
  }, []);
  // v2 realtime pipeline transcription stream (gated strictly behind `isV2SpeechPipeline(config)`).
  const transcribeStreamV2 = useCallback(
    async (
      stream: MediaStream,
      origin: Origin | undefined,
      attempt: number,
      currentEpoch: number,
    ) => {
      const store = useGlossStore.getState();
      const config = store.config;
      if (!config) return;
      // Mac input wrappers are owned and released per track by connectMacInput.
      if (!isMacDesktop && !media.current.includes(stream)) media.current.push(stream);

      const channel = origin?.channel ?? "system";
      const noticeKey = origin?.channel ?? "mic";
      const routeKey = speechRouteKey(config);
      const checkRoute = () => {
        if (epoch.current !== currentEpoch || speechRouteKey(useGlossStore.getState().config) !== routeKey)
          throw new DOMException("Speech route changed", "AbortError");
      };
      const glossary = activeGlossaryEntries(store.glossary, config.activePresetId);
      const invite = activeInvite(config);
      const useSessionEndpoint = isWebOnly || Boolean(invite);
      const credentials: EngineCredentials = useSessionEndpoint
        ? { mode: "ephemeral", token: "session", expiresAt: Date.now() + 60_000 }
        : { mode: "server-proxy" };

      const speechUsageSynced = { seconds: 0, cost: 0 };
      let closing = false;

      const createEngine = (
        engineId: string,
        { role, hasStreamingPeer, governor }: { role: "streaming" | "chunked"; hasStreamingPeer: boolean; governor: any },
      ): SpeechEngine => {
        if (customRegisteredEngines.has(engineId) && hasSpeechEngine(engineId)) {
          return createSpeechEngine(engineId);
        }
        if (engineId === OPENAI_LIVE_ENGINE_ID) {
          return new OpenAiLiveEngine({
            ...(useSessionEndpoint ? { sessionEndpoint: "/api/speech/realtime-session", fetch: apiFetch } : {}),
            excludeNames: [...config.myNames, ...Object.values(store.speakers).map(s => s.name ?? "")],
            // Silero has already added the pre/post-roll to the gate boundaries.
            preRollMs: 0,
            postRollMs: 0,
          });
        }
        if (engineId === "local:whisper") {
          return new ChunkedEngine({
            id: "local:whisper",
            caps: {
              kind: "local",
              partials: false,
              wordTimes: false,
              diarization: false,
              languageHints: "single",
              keywords: 0,
              billing: "audio-seconds-sent",
            },
            hasStreamingPeer: false,
            allowPreviews: false,
            costPerMinuteUsd: 0,
            governor,
            transcribe: async ({ wav }) => {
              const cur = useGlossStore.getState().config ?? config;
              const res = await transcribeLocally(wav, cur.localStt, sttLanguage(cur.meetingLang), cur.hfMirror, cur.privacy);
              return { text: res.text, costUsd: 0 };
            },
          });
        }
        return new ChunkedEngine({
          id: engineId,
          caps: {
            kind: "chunked",
            partials: role === "chunked" && !hasStreamingPeer,
            wordTimes: false,
            diarization: false,
            languageHints: "ordered-list",
            keywords: 0,
            billing: "audio-seconds-sent",
          },
          hasStreamingPeer,
          allowPreviews: role === "chunked",
          costPerMinuteUsd: V2_ENGINE_RATES_PER_MIN[engineId] ?? 0.00167,
          governor,
          transcribe: async ({ wav, durationMs, signal }) => {
            checkRoute();
            const state = useGlossStore.getState();
            const liveConfig = state.config ?? config;
            const planLanguages = resolveV2SpeechPlan(liveConfig).languages;
            const recentLanguages =
              liveConfig.meetingLang === "auto" ? recentStableLanguages(state.utterances) : [];
            signal.throwIfAborted();
            const controller = new AbortController();
            const onAbort = () => controller.abort();
            signal.addEventListener("abort", onAbort, { once: true });
            audioRequests.current.add(controller);
            try {
              const result = await api<{ text: string; cost?: number; seconds?: number; local?: boolean }>("/api/transcribe", {
                method: "POST",
                body: JSON.stringify({
                  audioBase64: audioBase64(wav),
                  pipeline: "v2",
                  engineId,
                  ...(planLanguages.length ? { languages: planLanguages } : {}),
                  ...(recentLanguages.length ? { recentLanguages } : {}),
                }),
                signal: controller.signal,
              });
              const audioMsSent =
                typeof result.seconds === "number" && Number.isFinite(result.seconds)
                  ? result.seconds * 1000
                  : durationMs;
              return {
                text: result.text,
                audioMsSent,
                ...(typeof result.cost === "number" ? { costUsd: result.cost } : {}),
              };
            } finally {
              signal.removeEventListener("abort", onAbort);
              audioRequests.current.delete(controller);
            }
          },
        });
      };

      const sameLanguage = config.meetingLang !== "auto" && config.meetingLang === config.targetLang;
      const translateEnabled = config.translateMode === "full" && !sameLanguage;

      const translationIssues = { empty: 0, unchanged: 0, runaway: 0, timeout: 0, repairs: 0 };
      const translateTransport = async ({ payload, source, target, signal, onProgress, repair }: {
        payload: { sentences: string[]; context?: string[] };
        repair?: "empty" | "truncated" | "runaway";
        source: string;
        target: string;
        signal?: AbortSignal;
        onProgress?: (text: string) => void;
      }) => {
        const sentences = Array.isArray(payload.sentences) ? payload.sentences : [];
        if (!sentences.length) return { translations: [] };
        const liveConfig = useGlossStore.getState().config ?? config;
        if (liveConfig.privacy && !liveConfig.resolved.translate && !liveConfig.localTranslate) {
          return { translations: sentences.map(() => "") };
        }
        const translations: string[] = [];
        const runningContext = [...(payload.context ?? [])];
        let model: string | undefined;
        let firstTokenMs: number | undefined;

        for (const rawSentence of sentences) {
          signal?.throwIfAborted();
          const text = typeof rawSentence === "string" ? rawSentence : "";
          if (!text.trim()) {
            translations.push("");
            continue;
          }
          const invalidEcho = (output: string) => sameText(output, text) &&
            !canKeepUnchanged(text, target, output, glossary, liveConfig.myNames);
          const compound = (output: string) => retainedCompound(text, target, output, glossary,
            useGlossStore.getState().utterances, repair);
          if (liveConfig.localTranslate && isLang(source) && (!repair || liveConfig.privacy)) {
            const began = performance.now();
            const local = await Promise.race([
              translateOnDeviceIfReady(text, source, target),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 180)),
            ]);
            const retained = local && compound(local);
            if (local && !hasNameMarker(local) && (retained || !invalidEcho(local)) && !isRunawayTranslation(text, local, target)) {
              translations.push(retained || local);
              model ??= tr("浏览器本地翻译", "Browser On-Device");
              firstTokenMs ??= Math.round(performance.now() - began);
              runningContext.push(text);
              continue;
            }
          }
          signal?.throwIfAborted();
          checkRoute();
          let zh = "";
          if (repair) translationIssues.repairs++;
          await streamRequest(
            "/api/translate",
            { text, source, target, preceding: runningContext.slice(-2).join("\n").slice(-400), ...(repair && { repair }) },
            (p) => {
              if (p.type === "reset") zh = "";
              if (p.type === "delta") zh += p.delta || "";
              if (repair !== "empty" && onProgress && sentences.length === 1 && (p.type === "reset" || p.type === "delta")) {
                if (!signal?.aborted) onProgress(zh && !invalidEcho(zh) && !isRunawayTranslation(text, zh, target) ? zh : "");
              }
              if (p.type === "delta" || p.type === "done") {
                if (p.model) model = p.model;
                firstTokenMs ??= p.firstTokenMs;
                if (p.type === "done" && p.firstTokenMs !== undefined) firstTokenMs = p.firstTokenMs;
              }
            },
            signal ?? new AbortController().signal,
          ).catch((error) => {
            if (error?.name === "TimeoutError" || error?.status === 504 || signal?.reason?.name === "TimeoutError") translationIssues.timeout++;
            if (error?.code === "TRANSLATION_EXPANSION") translationIssues.runaway++;
            throw error;
          });
          const retained = compound(zh);
          const named = confirmedName(text, zh, repair, glossary);
          if (retained) zh = retained;
          else if (named) zh = text;
          else if (hasNameMarker(zh)) zh = "";
          if (!zh.trim()) translationIssues.empty++;
          else if (isRunawayTranslation(text, zh, target)) translationIssues.runaway++;
          else if (!retained && !named && invalidEcho(zh)) {
            translationIssues.unchanged++;
            zh = "";
          }
          translations.push(zh);
          runningContext.push(text);
        }
        return {
          translations,
          ...(model ? { model } : {}),
          ...(firstTokenMs !== undefined ? { firstTokenMs } : {}),
        };
      };

      const otherInput = (row: import("@/lib/speech/contracts").CaptionRow) =>
        store.source === "both" && origin ? simultaneousEcho(useGlossStore.getState().utterances, row, origin.channel) : undefined;
      const ownAudio = (text: string) => origin?.channel === "system" && interpreter.isOwnVoice(text, config.meetingLang);
      const pipeline = createV2SpeechPipeline({
        wallOrigin: Date.now() - performance.now(),
        meetingId: store.meetingId,
        channel,
        config,
        origin,
        credentials,
        glossary,
        context: config.sceneNote || undefined,
        createEngine,
        translateEnabled,
        translateTransport,
        translationRepair: true,
        isEcho: row => !!otherInput(row) || ownAudio(row.text),
        extractVoiceprint: ({ samples, durationSec }) => {
          if (origin?.speaker === "me" || config.diarize === false || durationSec < 1.0) return null;
          return voiceprint(int16ToFloat32(samples));
        },
        onCaption: (row, meta) => {
          if (epoch.current !== currentEpoch) return;
          if (meta.translationDraft !== undefined) {
            if (!closing) updateTranslationDraft(row.id, row.text, meta.translationDraft);
            return;
          }
          const st = useGlossStore.getState();
          if (meta.action === "removed") st.removeV2CaptionRow(row.id);
          else {
            const echo = otherInput(row);
            if (echo || ownAudio(row.text)) {
              if (st.utterances.some(u => u.id === row.id)) st.removeV2CaptionRow(row.id);
              if (echo?.speaker === "me" && echo.speakerRef?.source !== "user" && origin?.channel === "system" && row.status === "final") {
                st.updateUtterance(echo.id, { speaker: "them", speakerRef: row.speakerRef });
                if (echo.isQuestion && !echo.answered && !saving.current && !maybeAlert({ ...echo, speaker: "them" }))
                  autoAnswer(echo.id, echo.en);
              }
              return;
            }
            st.upsertV2CaptionRow(row, {
              origin,
              lang: st.config?.meetingLang ?? config.meetingLang,
              tl: st.config?.targetLang ?? config.targetLang,
              farField: st.config?.farField,
            });
          }
        },
        onDownstreamRow: (row) => {
          if (epoch.current !== currentEpoch || !isDownstreamReady(row)) return;
          const st = useGlossStore.getState();
          const storeRow = st.utterances.find((u) => u.id === row.id);
          if (!storeRow) return;

          if (row.translation?.status === "final" && row.translation.text) {
            interpreter.translationProgress(row.id, row.translation.text, true);
          }

          const words = wordKey(row.text);
          if (v2DownstreamHandled.current.get(row.id) === words) return;
          v2DownstreamHandled.current.set(row.id, words);

          // In "gloss" mode, annotate downstream final rows with hard words only.
          const liveConfig = st.config ?? config;
          const srcLang = storeRow.lang ?? liveConfig.meetingLang;
          if (
            !liveConfig.privacy &&
            isLang(srcLang) &&
            (liveConfig.translateMode === "gloss" ||
              (liveConfig.meetingLang === "auto" && liveConfig.understood.includes(srcLang)))
          ) {
            void api<{ words: HardWord[] } & Timing>("/api/annotate", {
              method: "POST",
              body: JSON.stringify({ text: row.text, lang: srcLang }),
            })
              .then((r) => {
                const current = useGlossStore.getState();
                if (st.meetingId !== current.meetingId || !current.utterances.some(u => u.id === row.id && wordKey(u.en) === words)) return;
                useGlossStore.getState().updateUtterance(row.id, { glossed: true, notes: r.words, model: r.model });
              })
              .catch(() => {});
          }

          const letter = storeRow.spk ?? "";
          if (letter && !st.speakers[letter]?.name) {
            const activeTerms = activeGlossaryEntries(st.glossary, liveConfig.activePresetId);
            const name = introducedName(row.text, activeTerms.flatMap((g) => [g.term, ...(g.aliases ?? [])]));
            if (name && st.suggestSpeakerName(letter, name, row.id)) {
              toast.message(
                tr(`说话人 ${letter} 可能叫「${name}」`, `Speaker ${letter} may be "${name}"`),
                {
                  description: tr("确认后才会用这个名字。", "The name is used only once you confirm it."),
                  action: { label: tr("确认", "Confirm"), onClick: () => useGlossStore.getState().acceptSpeakerName(letter) },
                },
              );
            }
          }

          if (saving.current || storeRow.answered || st.answers.some(a => a.utteranceId === row.id && a.raw.trim()) || maybeAlert(storeRow)) return;
          if (storeRow.isQuestion && storeRow.speaker !== "me") {
            autoAnswer(storeRow.id, storeRow.en);
          }
        },
        onSpeakerRelabel: (relabel) => {
          if (epoch.current === currentEpoch) {
            useGlossStore.getState().applyV2SpeakerRelabel(relabel);
          }
        },
        onMetrics: (stats) => {
          if (epoch.current !== currentEpoch) return;
          const st = useGlossStore.getState();
          st.setV2Metrics({
            translationIssues: { ...translationIssues },
            active: stats.active,
            uploadRatio: stats.uploadRatio,
            estimatedCostUsd: stats.estimatedCostUsd,
            governorAction: stats.governorAction,
            breaches: stats.breaches,
            plan: stats.plan,
            mode: stats.mode,
            primaryEngine: stats.primaryEngine,
            refineEngine: stats.refineEngine,
          });
          const snap = pipeline.governor.snapshot();
          const totalSec = (snap.totalAudioMsSent || 0) / 1000;
          const deltaSec = Math.max(0, totalSec - speechUsageSynced.seconds);
          const deltaCost = Math.max(0, (snap.totalCostUsd || 0) - speechUsageSynced.cost);
          if (deltaSec > 0 || deltaCost > 0) {
            speechUsageSynced.seconds = totalSec;
            speechUsageSynced.cost = snap.totalCostUsd || 0;
            if (!pipeline.plan.privacy && pipeline.plan.mode !== "local") {
              st.recordSpeechUsage(deltaSec, deltaCost > 0 ? deltaCost : undefined);
            }
          }
        },
        onUnclearSpeech: () => {
          if (closing || epoch.current !== currentEpoch || attempt !== startAttempt.current) return;
          toast.warning(origin?.channel === "system" ? tr(
            "连续几段没有识别出文字。请检查共享音频和会议语言。",
            "Several audio segments produced no text. Check the shared audio and meeting language.",
          ) : tr(
            "连续几段没听清。请把麦克风靠近说话人，并检查会议语言。",
            "Several segments were unclear. Move the microphone closer to the speaker and check the meeting language.",
          ));
        },
        onGovernorAction: (action, snapshot) => {
          if (closing || epoch.current !== currentEpoch || action === "ok") return;
          const reasons: string[] = snapshot.breaches ?? [];
          const reason = snapshot.reason === "connection" ? tr("实时连接中断", "Live connection unavailable")
            : snapshot.reason === "session" ? tr("本次实时连接时长已用完", "Live session time limit reached")
            : reasons.includes("cost") ? tr("已达到本场听写费用上限", "Meeting speech budget reached")
            : reasons.includes("backlog") ? tr("待识别的语音积压", "Speech recognition is falling behind")
            : reasons.includes("reconnects") ? tr("实时连接反复中断", "Live connection interrupted repeatedly")
            : reasons.includes("request-rate") ? tr("短时间内听写请求过多", "Too many speech requests in a short time")
            : tr("重复上传的音频过多", "Too much audio was uploaded more than once");
          const id = "speech-protection-" + store.meetingId;
          if (action === "drop-previews") {
            if (pipeline.getStats().mode !== "chunked") return;
            toast.message(reason, { id, description: tr("已暂停预览，仍会显示完整句子。", "Previews paused. Full sentences will still appear.") });
          } else if (action === "degrade-engine") {
            toast.warning(reason, { id, description: tr("已切换到分段识别，收音继续。", "Listening continues with chunked recognition.") });
          } else if (action === "pause-capture") {
            toast.error(reason, { id, description: tr("已暂停收音。", "Listening paused.") });
          }
        },
        onPauseCapture: () => {
          if (!closing && attempt === startAttempt.current) {
            pausedAttempt.current = attempt;
            queueMicrotask(() => void stop());
          }
        },
        onSpeechStatus: (notice) => {
          if (closing || epoch.current !== currentEpoch || attempt !== startAttempt.current) return;
          useGlossStore.setState(s => {
            const prev = s.speechNotices[noticeKey];
            const missedAt = prev?.missedAt ?? (notice.type === "gap"
              ? notice.startMs == null ? Date.now() : Date.now() - performance.now() + notice.startMs
              : undefined);
            const current = notice.type === "recovered"
              ? missedAt ? { reason: notice.reason, recovered: true, missedAt } : undefined
              : { reason: notice.reason, missedAt, retryAt: notice.waitMs ? Date.now() + notice.waitMs : prev?.retryAt };
            return { speechNotices: { ...s.speechNotices, [noticeKey]: current } };
          });
        },
        onEngineError: (err) => {
          if (epoch.current !== currentEpoch || closing) return;
          if (err.paused) {
            store.setError({ message: tr("听写已暂停，请检查服务后再次开始。", "Listening paused. Check the service and start again.") + " " + err.message });
          } else if (err.kind === "auth" || err.kind === "quota" || !err.retryable) {
            store.setError({ message: err.message });
          }
        },
      });

      v2Pipelines.current.add(pipeline);
      lastV2Pipeline.current = pipeline;
      // A stop can race the WebSocket handshake or AudioWorklet initialization.
      let stopCapture: () => Promise<void>;
      const cancelStartup = async () => {
        closing = true;
        await pipeline.stop("error").catch(() => {});
        v2Pipelines.current.delete(pipeline);
        if (lastV2Pipeline.current === pipeline) lastV2Pipeline.current = null;
        return true;
      };
      stopAudio.current.add(cancelStartup);
      try {
        await pipeline.start();
        if (closing) return;
        stopCapture = await captureAudioV2(stream, {
          channel,
          signal: pipeline.captureSignal,
          privacy: Boolean(config.privacy),
          onSamples: sampleMonitor(stream),
          onFrame: (frame) => pipeline.pushFrame(frame),
          onInputLag: cause => inputLag(origin, attempt, currentEpoch, cause),
          onInputLost: () => inputLost(origin, attempt, currentEpoch),
          onInputRestored: () => inputLost(origin, attempt, currentEpoch, true),
          onGateEvent: (event) => pipeline.pushGateEvent(event),
        });
      } catch (error) {
        await cancelStartup();
        throw error;
      } finally {
        stopAudio.current.delete(cancelStartup);
      }

      const finish = sharePendingDrain(async () => {
        closing = true;
        const complete = await finishSpeechCapture(pipeline, stopCapture, () =>
          pausedAttempt.current === attempt || epoch.current !== currentEpoch ||
          speechRouteKey(useGlossStore.getState().config) !== routeKey);
        v2Pipelines.current.delete(pipeline);
        stopAudio.current.delete(finish);
        return complete;
      });

      if (closing || attempt !== startAttempt.current || epoch.current !== currentEpoch) {
        await finish();
      } else {
        stopAudio.current.add(finish);
        void attachRecording(store.meetingId, stream);
        return finish;
      }
    },
    [autoAnswer, maybeAlert, stop, inputLost],
  );

  // Transcription of one audio stream, by a service or by Whisper in this
  // browser. Segments are transcribed in parallel and published in order.
  const transcribeStream = useCallback(
    async (
      stream: MediaStream,
      origin: Origin | undefined,
      attempt: number,
      currentEpoch: number,
      engine: Engine = "cloud",
    ) => {
      if (isV2SpeechPipeline(useGlossStore.getState().config)) {
        return transcribeStreamV2(stream, origin, attempt, currentEpoch);
      }
      const store = useGlossStore.getState();
      if (!isMacDesktop && !media.current.includes(stream)) media.current.push(stream);
      let serial = 0,
        next = 0,
        active = 0;
      type Recognition = { text: string };
      const pending: { seq: number; wav: ArrayBuffer; reuse?: Promise<Recognition | undefined>; retried?: boolean }[] = [];
      const failedTail: typeof pending = [];
      let closing = false;
      let onIdle: (() => void) | undefined;
      const completed = new Map<number, string>();
      const capturedAt = new Map<number, number>();
      // When each segment's new speech began, for playing it in the recording.
      const spokenFrom = new Map<number, number>();
      const clipSeconds = new Map<number, number>();
      // Segments cut inside a word start with the previous one's last words.
      const overlapping = new Set<number>();
      let lastText = "";
      // Which voice each segment is, decided in order as segments arrive.
      const voicesOf = new Map<number, ReturnType<typeof whoIsSpeaking>>();
      let lastVoice: string | undefined;
      let consecutiveFailures = 0;
      const drafts = new SpeechDraft();
      let draftSeq: number | undefined;
      const config = store.config;
      const localService = config?.providers.find(p => p.id === config.resolved.stt?.provider)?.kind === "local";
      const englishDesktopAudio = isElectron && (isMacDesktop || /Windows NT/i.test(navigator.userAgent)) &&
        config?.meetingLang === "en" && origin?.channel === "system";
      // In a two-source call the self microphone must never displace the
      // interviewer's question. A standalone room microphone has no speaker tag.
      const strategy = engine === "cloud" && !config?.privacy && !localService && origin?.speaker !== "me"
        ? captureStrategy(englishDesktopAudio) : "baseline";
      const adaptive = adaptiveCapture(strategy);
      const displayDraft = (text: string) => {
        if (closing || origin?.speaker === "me" || epoch.current !== currentEpoch || attempt !== startAttempt.current) return;
        draftSeq = serial;
        updateInterim(text, "cloud");
      };
      const recognize = (wav: ArrayBuffer, controller: AbortController): Promise<Recognition> => {
        const state = useGlossStore.getState();
        const config = state.config;
        if (config && (engine === "local" || config.privacy))
          return transcribeLocally(wav, config.localStt, sttLanguage(config.meetingLang), config.hfMirror, config.privacy);
        const recentLanguages = config?.meetingLang === "auto" ? recentStableLanguages(state.utterances) : [];
        return api<{ text: string; cost?: number; seconds?: number; local?: boolean }>("/api/transcribe", {
          method: "POST",
          body: JSON.stringify({ audioBase64: audioBase64(wav), ...(recentLanguages.length ? { recentLanguages } : {}) }),
          signal: controller.signal,
        }).then(result => {
          if (!controller.signal.aborted && epoch.current === currentEpoch && !result.local) {
            const rate = new DataView(wav).getUint32(24, true);
            useGlossStore.getState().recordSpeechUsage(result.seconds ?? (wav.byteLength - 44) / (2 * rate), result.cost);
          }
          return result;
        });
      };
      const pumpAudio = () => {
        if (epoch.current !== currentEpoch || pausedAttempt.current === attempt) return;
        while (active < 2 && pending.length) {
          const job = pending.shift()!,
            controller = new AbortController();
          active++;
          audioRequests.current.add(controller);
          const recognized = job.reuse
            ? job.reuse.then(result => result?.text?.trim() ? result : recognize(job.wav, controller))
            : recognize(job.wav, controller);
          job.reuse = undefined;
          void recognized
            .then((result) => {
              completed.set(job.seq, result.text);
              if (consecutiveFailures > 0 && !closing && wantListen.current) store.setError(null);
              consecutiveFailures = 0;
            })
            .catch((error) => {
              const kind = error instanceof ApiError ? error.kind : undefined;
              const canRetry = !closing && !controller.signal.aborted && kind !== "config" && !job.retried && pending.length < 6 && consecutiveFailures < 2;
              if (closing && !controller.signal.aborted) failedTail.push(job);
              else if (canRetry) pending.unshift({ ...job, retried: true });
              else completed.set(job.seq, "");
              if (!controller.signal.aborted) {
                store.setError(appError(error));
                consecutiveFailures++;
                // A missing or rejected key fails every time, and three consecutive failures stop capture.
                if (wantListen.current && (kind === "config" || consecutiveFailures >= 3)) {
                  pausedAttempt.current = attempt;
                  stop();
                  toast.error(stoppedMessage(kind));
                } else if (wantListen.current && !closing && consecutiveFailures === 1) {
                  toast.message(tr("网络或识别服务暂时异常，正在尝试恢复…", "Speech service temporarily unavailable; retrying automatically…"));
                }
              }
            })
            .finally(() => {
              active--;
              audioRequests.current.delete(controller);
              if (epoch.current !== currentEpoch || pausedAttempt.current === attempt) {
                pending.length = 0;
                if (!active) onIdle?.();
                return;
              }
              while (completed.has(next)) {
                let text = completed.get(next)!;
                const heardAt = capturedAt.get(next);
                capturedAt.delete(next);
                const spokenAt = spokenFrom.get(next);
                spokenFrom.delete(next);
                const durationSec = clipSeconds.get(next);
                clipSeconds.delete(next);
                const ticket = voicesOf.get(next);
                voicesOf.delete(next);
                const hadOverlap = overlapping.delete(next);
                if (hadOverlap) text = trimSeamRepeat(lastText, text);
                const ownsDraft = draftSeq === next;
                const draftTranslation = ownsDraft ? previews.cloud.finalText(text) : "";
                if (ownsDraft) {
                  previews.cloud.reset();
                  draftSeq = undefined;
                  useGlossStore.setState({ cloudDraft: "", cloudDraftZh: "" });
                }
                completed.delete(next++);
                const live = useGlossStore.getState();
                if (text && live.config?.meetingLang === "auto" && shouldDropForeignScriptClip({
                  text,
                  durationSec,
                  utterances: live.utterances,
                  meetingLang: live.config.meetingLang,
                  targetLang: live.config.targetLang,
                  understood: live.config.understood,
                })) {
                  text = "";
                }
                if (text) {
                  lastText = text;
                  const lines = adaptive ? splitConfirmedQuestions(text) : [text];
                  for (const line of lines) {
                    const rowId = ingestFinal(line, origin, ticket?.id, lines.length === 1 ? draftTranslation : "", heardAt, spokenAt, ticket?.uncertain);
                    voices.current?.attach(ticket, rowId);
                  }
                }
              }
              pumpAudio();
              if (!active && !pending.length) onIdle?.();
            });
        }
      };
      // The user's own microphone (next to computer audio) is one voice.
      const tellVoices = origin?.speaker !== "me";
      const stopCapture = await captureAudio(stream, (wav, info) => {
        if (epoch.current !== currentEpoch || pausedAttempt.current === attempt) return;
        const rate = wav.byteLength > 44 ? new DataView(wav).getUint32(24, true) : 0;
        const wavSec = rate ? (wav.byteLength - 44) / (2 * rate) : undefined;
        if (info.draft) {
          if (!active && !closing) drafts.offer(info.version, (controller: AbortController) => {
            audioRequests.current.add(controller);
            return recognize(wav, controller).finally(() => audioRequests.current.delete(controller));
          }, (text: string) => {
            if (info.localDrafts) return;
            const live = useGlossStore.getState();
            if (live.config?.meetingLang === "auto" && shouldDropForeignScriptClip({
              text,
              durationSec: wavSec,
              utterances: live.utterances,
              meetingLang: live.config.meetingLang,
              targetLang: live.config.targetLang,
              understood: live.config.understood,
            })) return;
            displayDraft(text);
          });
          return;
        }
        const reuse = drafts.take(info.version, adaptive);
        if (info?.overlap > 0) overlapping.add(serial);
        if (tellVoices) {
          const voice = whoIsSpeaking(wav, lastVoice);
          voicesOf.set(serial, voice);
          if (voice?.id && !voice.uncertain) lastVoice = voice.id;
        }
        const now = Date.now();
        capturedAt.set(serial, now);
        // The segment ends now; its new speech began its length (less the repeated overlap) earlier.
        if (wavSec !== undefined) {
          clipSeconds.set(serial, wavSec);
          spokenFrom.set(serial, now - Math.max(0, wavSec - (info.overlap || 0)) * 1000);
        }
        pending.push({ seq: serial++, wav, reuse });
        // Backlog is visible and capture stops, rather than silently dropping words.
        if (pending.length >= 12) {
          queueMicrotask(stop);
          store.setError(
            tr(
              "语音识别积压，已停止收音并继续处理已有音频。请切换更快的识别模型。",
              "STT backlog reached; stopped capture while finishing queued audio. Switch to a faster STT model.",
            ),
          );
        }
        pumpAudio();
      }, strategy, displayDraft, {
        onSamples: sampleMonitor(stream),
        onInputLag: cause => inputLag(origin, attempt, currentEpoch, cause),
        onInputLost: () => inputLost(origin, attempt, currentEpoch),
        onInputRestored: () => inputLost(origin, attempt, currentEpoch, true),
      });
      const finish = sharePendingDrain(async () => {
        closing = true;
        if (epoch.current !== currentEpoch || pausedAttempt.current === attempt) {
          pending.length = 0;
          failedTail.length = 0;
          await stopCapture();
          stopAudio.current.delete(finish);
          return epoch.current !== currentEpoch;
        }
        if (failedTail.length) {
          pending.push(...failedTail.splice(0));
          pumpAudio();
        }
        // The worklet flush can produce another segment even when STT was idle.
        await stopCapture();
        if (active || pending.length) await new Promise<void>((resolve) => { onIdle = resolve; });
        onIdle = undefined;
        if (failedTail.length) return false;
        stopAudio.current.delete(finish);
        return true;
      });
      if (attempt !== startAttempt.current) void stopCapture();
      else {
        stopAudio.current.add(finish);
        // A compressed copy for the meeting's recording, on this device only.
        void attachRecording(store.meetingId, stream);
        return finish;
      }
    },
    [ingestFinal, stop, updateInterim, previews, whoIsSpeaking, transcribeStreamV2, inputLost],
  );

  const playDemo = useCallback(() => {
    const id = useGlossStore.getState().meetingId;
    const attempt = startAttempt.current;
    const rendering: Promise<unknown>[] = [];
    let elapsed = 150;
    for (const line of DEMO_SCRIPT) {
      if (line.slide !== undefined) {
        const svg = DEMO_SLIDES[line.slide];
        timers.current.push(
          setTimeout(
            () => { rendering.push(screen.showSlide(svg).catch((e) => toast.error(errorText(e)))); },
            Math.max(0, elapsed - 120),
          ),
        );
      }
      const words = line.en.split(" ");
      words.forEach((_, i) =>
        timers.current.push(
          setTimeout(
            () => updateInterim(words.slice(0, i + 1).join(" ")),
            elapsed + i * 65,
          ),
        ),
      );
      elapsed += words.length * 65 + 200;
      timers.current.push(setTimeout(() => ingestFinal(line.en), elapsed));
      elapsed += line.hold;
    }
    timers.current.push(setTimeout(async () => {
      // Reaching the end of the example should keep its last slide, even if a
      // slower computer is still rendering or reading it. User stop stays immediate.
      await Promise.all(rendering);
      await waitForMeeting(id, (s) => !s.listening || !s.screens.some(c => c.source === "demo" && c.status === "pending"));
      if (attempt === startAttempt.current && useGlossStore.getState().meetingId === id && wantListen.current)
        void stop();
    }, elapsed + 100));
  }, [ingestFinal, stop, updateInterim, screen]);

  const start = useCallback(async () => {
    const store = useGlossStore.getState();
    if (store.listening || store.starting || saving.current || !store.loaded) return;
    if (isWebOnly && !navigator.onLine && store.source !== "demo" && Object.values(sttEngines(store.config, store.source)).includes("cloud")) {
      toast.message(tr("网络已断开，重新联网后可继续云端听写。", "Reconnect to resume cloud transcription."));
      return;
    }
    if (draining.current) {
      toast.message(tr("正在处理上一段录音，请稍后开始。", "Finishing the last audio segment. Start again in a moment."));
      return;
    }
    // After a failed tail the channel keeps its place in the transcript.
    // Resolve it before starting another recording in the same meeting.
    if (stopAudio.current.size) {
      if (!await stop()) return;
      if (store.source === "tab" || store.source === "both" || store.screenOn) {
        toast.message(tr("上一段录音已补齐。请再次点击开始，选择要共享的内容。", "The last segment was recovered. Click Start again to choose what to share."));
        return;
      }
    }
    const attempt = ++startAttempt.current;
    const currentEpoch = epoch.current;
    wantListen.current = true;
    interruptedInputs.current.clear();
    echoNoticed.current = false;
    const config = store.config;
    const lang = config?.meetingLang ?? "en";
    const demo = store.source === "demo";
    const both = store.source === "both";
    const usesMic = store.source === "mic" || both;
    const v2Active = isV2SpeechPipeline(config);
    const v2Plan = v2Active ? resolveV2SpeechPlan(config) : null;
    const engines = sttEngines(config, store.source);
    const micInBrowser = engines.mic === "browser";
    const used = v2Active && (!micInBrowser || both)
      ? [v2Plan?.mode === "local" ? ("local" as const) : ("cloud" as const)]
      : [engines.mic, engines.system].filter((e): e is Engine => !!e);
    // The demo needs neither a microphone nor speech recognition.
    const check = (id: PreflightItem["id"], patch: Partial<PreflightItem>) =>
      useGlossStore.setState((s) => ({
        preflight: s.preflight?.map((item) => (item.id === id ? { ...item, ...patch } : item)) ?? null,
      }));
    useGlossStore.setState({
      starting: true,
      error: null,
      speechNotices: {},
      preflight: demo
        ? null
        : [
            {
              id: "audio",
              status: "checking",
              label: both
                ? tr("麦克风和电脑声音", "Microphone and computer audio")
                : usesMic
                  ? tr("麦克风", "Microphone")
                  : tr("电脑声音", "Computer audio"),
            },
            { id: "stt", status: "waiting", label: tr("语音识别", "Speech recognition") },
            { id: "ai", status: "waiting", label: tr("翻译", "Translation") },
          ],
    });
    if (config?.localTranslate && isLang(lang))
      void warmOnDeviceTranslator(lang, config.targetLang, config.privacy);
    // The local speech model loads while the share picker is open.
    if (config && used.includes("local")) void loadLocalStt(config.localStt, config.hfMirror, config.privacy).catch(() => {});
    let step: PreflightItem["id"] = "audio";
    const owned: MediaStream[] = [];
    const releaseOwned = () => {
      for (const s of owned) {
        s.getTracks().forEach((t) => t.stop());
        const i = media.current.indexOf(s);
        if (i !== -1) media.current.splice(i, 1);
      }
      owned.length = 0;
    };
    try {
      if (v2Active && usesMic && !config?.privacy && config?.sttEngine === "browser" && !micInBrowser) {
        step = "stt";
        throw new PreflightFailure(tr(
          "浏览器听写不可用。请选择单一会议语言或在设置中更换听写方式。",
          "Browser recognition is unavailable. Choose a single meeting language or another recognition method.",
        ), FIXES.engine());
      }
      if (demo) playDemo();
      else {
        // 1. The audio itself: the shared screen's sound, the microphone.
        let shared: MediaStream | undefined, mic: MediaStream | undefined;
        if (store.source === "tab" || both) {
          // Before any other await, while the click still counts as a gesture.
          shared = await captureComputerAudio();
          if (attempt !== startAttempt.current) {
            shared.getTracks().forEach((t) => t.stop());
            return;
          }
          owned.push(shared);
          media.current.push(shared);
          shared.getTracks().forEach((t) => {
            if (isMacDesktop && t.kind === "audio") return;
            t.addEventListener("ended", () => {
              if (attempt !== startAttempt.current) return;
              if (isMacDesktop && both) {
                // End only the audio owned by this share. A replacement track
                // and the microphone have their own independent lifetimes.
                shared?.getAudioTracks().forEach(track => track.stop());
                toast.message(tr("原屏幕共享已结束，请检查当前收音来源。", "The original screen share ended. Check your active audio inputs."));
                return;
              }
              stop();
              toast.message(tr("屏幕共享已结束，收音已停止。", "Screen sharing ended; audio capture stopped."));
            });
            if (t.kind === "audio") {
              t.addEventListener("mute", () => {
                if (attempt === startAttempt.current && useGlossStore.getState().listening)
                  toast.message(tr("电脑声音已静音或中断，正在等待恢复…", "Computer audio muted or interrupted; waiting to recover…"));
              });
            }
          });
          if (store.screenOn) await screen.start(shared);
          else shared.getVideoTracks().forEach((t) => (t.enabled = false));
        } else if (store.screenOn) {
          // The share picker needs the click's gesture, before the microphone.
          try {
            await screen.start();
          } catch (error) {
            if (attempt !== startAttempt.current) { releaseOwned(); return; }
            useGlossStore.setState({ screenOn: false });
            if (error instanceof MacAccessError) showMacAccessError(error);
            toast.message(tr("未启用读屏，继续使用麦克风。", "Screen reading is off. Continuing with the microphone."));
          }
        }
        if (attempt !== startAttempt.current) { releaseOwned(); return; }
        if (usesMic) {
          try {
            mic = await requestMicrophone(() => attempt === startAttempt.current);
          } catch (error) {
            if (!isMacDesktop) throw error;
            // A joint session can continue with the already selected system lane.
            if (!shared || !liveAudioTracks(shared).length) throw missingInput("mic");
          }
          if (attempt !== startAttempt.current) {
            mic?.getTracks().forEach((t) => t.stop());
            releaseOwned();
            return;
          }
          if (mic && micInBrowser) {
            // Only to know the microphone can be had: the browser's own
            // recognizer opens it itself.
            mic.getTracks().forEach((t) => t.stop());
            mic = undefined;
          } else if (mic) {
            owned.push(mic);
            media.current.push(mic);
            if (!isMacDesktop) mic.getAudioTracks().forEach((t) => {
              t.addEventListener("ended", () => {
                if (attempt !== startAttempt.current) return;
                if (both && !interruptedInputs.current.has("system") &&
                    shared?.getAudioTracks().some(track => track.readyState === "live" && !track.muted)) {
                  interruptedInputs.current.add("mic");
                  toast.warning(tr(
                    "麦克风已断开，电脑声音仍在收录。重新连接麦克风后，请暂停再继续。",
                    "Microphone disconnected. Computer audio continues. Reconnect your microphone, then pause and resume.",
                  ), { id: "mic-signal-lost" });
                  return;
                }
                void stop();
                toast.message(tr("麦克风已断开。重新连接后可继续聆听。", "Microphone disconnected. Reconnect it to resume listening."));
              });
              t.addEventListener("mute", () => {
                if (attempt === startAttempt.current && useGlossStore.getState().listening)
                  toast.message(tr("麦克风已静音或失去信号，请检查设备。", "Microphone muted or lost signal. Check your audio device."));
              });
            });
          }
        }
        const requireMacInput = () => {
          if (isMacDesktop && ![shared, mic].some(s => s && liveAudioTracks(s).length))
            throw missingInput(shared ? "system" : "mic");
        };
        requireMacInput();
        check("audio", { status: "ok" });
        // 2. Speech recognition: keys and model, or the local model. No paid request.
        step = "stt";
        check("stt", { status: "checking" });
        await speechReady(config, used);
        if (attempt !== startAttempt.current) { releaseOwned(); return; }
        check("stt", { status: "ok" });
        // 3. A service (or the browser) that can translate, when this meeting is translated.
        step = "ai";
        check("ai", { status: "checking" });
        translationReady(config);
        check("ai", { status: "ok" });
        if (isMacDesktop) step = "audio";
        requireMacInput();
        const current = () => attempt === startAttempt.current && currentEpoch === epoch.current;
        // Computer audio is the other side, with or without the microphone.
        if (shared) {
          const startSystem = (stream: MediaStream) =>
            transcribeStream(stream, { channel: "system", speaker: "them" }, attempt, currentEpoch, engines.system ?? "cloud");
          if (isMacDesktop) await connectMacInput("system", shared, startSystem, current);
          else if (liveAudioTracks(shared).length) await startSystem(shared);
          else useSharedAudio.setState({
            surface: shared.getVideoTracks()[0]?.getSettings().displaySurface ?? "",
            repair: async stream => {
              if (attempt !== startAttempt.current || currentEpoch !== epoch.current) {
                stream.getTracks().forEach(track => track.stop());
                return;
              }
              await startSystem(stream);
            },
          });
        }
        if (attempt !== startAttempt.current) { releaseOwned(); return; }
        if (usesMic) {
          const origin: Origin | undefined = both ? { channel: "mic", speaker: "me" } : undefined;
          if (isMacDesktop) await connectMacInput("mic", mic, stream =>
            transcribeStream(stream, origin, attempt, currentEpoch, engines.mic ?? "cloud"), current);
          else if (micInBrowser) listenInBrowser(origin, attempt);
          else await transcribeStream(mic!, origin, attempt, currentEpoch, engines.mic ?? "cloud");
        }
        if (attempt !== startAttempt.current) { releaseOwned(); return; }
      }
      if (attempt === startAttempt.current) {
        store.setListening(true);
        useGlossStore.setState({ preflight: null });
        notes.start();
      }
    } catch (error) {
      releaseOwned();
      if (attempt !== startAttempt.current) return;
      const denied = error instanceof DOMException && error.name === "NotAllowedError";
      const missing = error instanceof DOMException && error.name === "NotFoundError";
      const failure = denied
        ? {
            message: tr(
              "麦克风权限被拒绝，请在浏览器地址栏允许麦克风访问。",
              "Microphone permission denied. Allow mic access in the browser address bar.",
            ),
          }
        : missing
          ? { message: tr("没有找到麦克风，请接上或在系统里启用一个。", "No microphone was found. Connect one or enable it in your system settings.") }
          : appError(error);
      // The checklist under the Start button says which step failed and where to fix it.
      if (demo) store.setError(failure);
      else
        check(step, {
          status: "failed",
          detail: failure.message,
          fix: error instanceof PreflightFailure ? error.fix : undefined,
        });
      stop();
      if (error instanceof MacAccessError) showMacAccessError(error);
      else toast.error(failure.message);
    }
  }, [stop, listenInBrowser, transcribeStream, playDemo, screen, notes]);

  /** Start screen recognition now: alongside the meeting or on its own. */
  const startScreen = useCallback(async () => {
    const store = useGlossStore.getState();
    store.setError(null);
    useGlossStore.setState({ screenOn: true });
    if (screen.watching) return;
    try {
      if (store.source === "demo" && store.listening) return;
      // Reuse the screen already shared for computer audio.
      const shared = media.current.find((m) => m.getVideoTracks().some(track => track.readyState === "live"));
      await screen.start(shared);
    } catch (error) {
      if (error instanceof MacAccessError) showMacAccessError(error);
      else toast.error(errorText(error));
    }
  }, [screen]);
  const stopScreen = useCallback(() => {
    useGlossStore.setState({ screenOn: false });
    screen.stop();
  }, [screen]);
  const captureScreen = useCallback(async () => {
    try {
      await screen.captureNow();
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [screen]);
  const addScreenImage = useCallback(
    async (file: Blob) => {
      try {
        await screen.addImage(file);
      } catch (error) {
        toast.error(errorText(error));
      }
    },
    [screen],
  );
  const retryScreen = useCallback(
    (id: string) => {
      if (!screen.retry(id))
        toast.message(tr("这张画面的截图已不在内存中，请重新截图。", "This screenshot is no longer in memory; please capture again."));
    },
    [screen],
  );
  const setCrop = useCallback(
    (crop: Crop | null) => {
      useGlossStore.setState({ crop });
      screen.setCrop(crop);
    },
    [screen],
  );

  const toggleQa = useCallback(
    (on: boolean) => {
      const store = useGlossStore.getState();
      store.setQaMode(on);
      if (!on) {
        autoTimers.current.forEach(clearTimeout);
        autoTimers.current.clear();
        for (const id of automaticAnswers.current) stopAnswer(id);
        return;
      }
      const last = [...store.utterances]
        .reverse()
        .find((u) => u.isQuestion && !u.answered && u.speaker !== "me" && isUtteranceDownstreamReady(u));
      if (last) runAnswer(last.en, last.id, true);
    },
    [runAnswer, stopAnswer],
  );
  const answerNow = useCallback(
    (id: string) => {
      const store = useGlossStore.getState(),
        row = store.utterances.find((u) => u.id === id);
      if (!row || saving.current) return;
      const reply = (allowDraft = false) => {
        const current = useGlossStore.getState();
        if (current.meetingId !== store.meetingId || saving.current) return;
        const source = current.utterances.find(u => u.id === id);
        if (!source) return;
        if (!allowDraft && !isUtteranceDownstreamReady(source)) {
          toast.message(tr("这句话仍在校对。", "This sentence is still being revised."), {
            action: { label: tr("按当前文字提问", "Ask with current text"), onClick: () => reply(true) },
          });
          return;
        }
        showAnswers();
        runAnswer(source.en, source.id);
      };
      if (isUtteranceDownstreamReady(row)) reply();
      else timers.current.push(setTimeout(() => reply(), 1400));
    },
    [runAnswer],
  );

  // The screen model's sensitivity follows the settings.
  useEffect(
    () =>
      useGlossStore.subscribe((s, prev) => {
        const next = s.config?.screenSensitivity;
        if (next && next !== prev.config?.screenSensitivity)
          screen.setSensitivity(next);
        const prevMode = prev.config?.translateMode;
        const nextMode = s.config?.translateMode;
        const prevTarget = prev.config?.targetLang;
        const nextTarget = s.config?.targetLang;
        if ((nextMode && prevMode && nextMode !== prevMode) || (nextTarget && prevTarget && nextTarget !== prevTarget)) {
          previews.mic.reset();
          previews.cloud.reset();
          useGlossStore.setState({ cloudDraftZh: "", interimZh: "" });
          for (const [uid, controller] of translationRequests.current) {
            controller.abort();
            if (s.utterances.find((u) => u.id === uid)?.status === "translating")
              s.updateUtterance(uid, { status: "final", zh: undefined });
          }
        }
      }),
    [screen, stop],
  );
  // Privacy mode switched on mid-meeting: whatever was hearing the meeting
  // (the browser's recognizer, a service) may send audio out, so it stops at
  // once, uploads in flight included, and starts again only when asked to.
  useEffect(
    () =>
      useGlossStore.subscribe((s, prev) => {
        if (s.config?.privacy !== prev.config?.privacy) {
          setLocalSttPrivacy(Boolean(s.config?.privacy));
          setTranslatorPrivacy(Boolean(s.config?.privacy));
        }
        if (!s.config || !prev.config || s.config === prev.config) return;
        if (s.config.privacy === prev.config.privacy || !s.config.privacy) {
          if (s.source === "demo" || (!s.listening && !s.starting && !draining.current) ||
              speechRouteKey(s.config) === speechRouteKey(prev.config)) return;
          for (const p of v2Pipelines.current) void p.stop("error");
          audioRequests.current.forEach(c => c.abort());
          translationRequests.current.forEach(c => c.abort());
          translationQueue.current = [];
          void stop();
          toast.info(tr("听写或翻译服务已更换。请重新开始聆听。", "Speech or translation service changed. Start listening again."));
          return;
        }
        for (const p of v2Pipelines.current) if (!p.plan.privacy) void p.stop("error");
        if (!wantListen.current && !s.listening && !s.starting && !recognition.current) return;
        void stopSpeech.current?.(true);
        void stop();
        audioRequests.current.forEach((c) => c.abort());
        toast.info(tr(
          "隐私模式已开启，请重新开始聆听。再次开始时改用本机听写。",
          "Privacy mode is on. Start listening again; this time speech is recognized on this computer.",
        ));
      }),
    [stop],
  );

  useEffect(() => {
    let disposed = false,
      unwatch: (() => void) | undefined;
    void hydrateGlossStore()
      .then(() => {
        if (!disposed) unwatch = watchGlossStore();
        // Recordings of meetings that ended while the page was closed are not kept.
        void pruneRecordings(useGlossStore.getState().meetingId);
      })
      .catch((error) => {
        useGlossStore.getState().setError(appError(error));
        toast.error(errorText(error));
      });
    return () => {
      disposed = true;
      unwatch?.();
      epoch.current++;
      void stop();
      translationQueue.current = [];
      translationRequests.current.forEach((c) => c.abort());
      answers.current.forEach((c) => c.abort());
      audioRequests.current.forEach((c) => c.abort());
      autoTimers.current.forEach(clearTimeout);
    };
  }, [stop]);
  // Stable, so components and effects that take the actions do not re-run.
  return useMemo(
    () => ({
      start,
      stop,
      save,
      cancelSave,
      clear,
      toggleQa,
      submitTyped: ingestFinal,
      answerNow,
      stopAnswer,
      stopAllAnswers,
      retryTranslation,
      translateAnyway,
      runAnswer,
      ask,
      snapSolve,
      startScreen,
      stopScreen,
      captureScreen,
      addScreenImage,
      retryScreen,
      canRetryScreen: screen.canRetry,
      setCrop,
      /** A running note for what was said since the last one, now. */
      summarizeNow: () => notes.now(),
      /** Minutes and follow-up email for the whole meeting so far. */
      makeMinutes: () => makeMinutes(false),
      /** The email that lecture notes leave out, drafted now. */
      draftMinutesEmail,
      /** One person heard as two voices: `from` becomes `into` everywhere. */
      mergeVoices: (from: string, into: string) => {
        voices.current?.merge(from, into);
        for (const p of v2Pipelines.current) p.mergeSpeakers(from, into);
        lastV2Pipeline.current?.mergeSpeakers(from, into);
        useGlossStore.getState().mergeSpeaker(from, into);
      },
      /** This sentence was someone else (or nobody known: undefined). */
      setLineVoice: (id: string, voice: string | undefined) => {
        voices.current?.lockRow(id);
        useGlossStore.getState().setLineVoice(id, voice);
      },
      /** Post-meeting speaker recluster / review trigger (respecting speakerMax). */
      reclusterSpeakers: async () => {
        const target = lastV2Pipeline.current ?? [...v2Pipelines.current][0];
        if (!target) return { relabels: [], clusters: [] };
        const res = await target.recluster({ speakerMax: useGlossStore.getState().config?.speakerMax });
        for (const rel of res.relabels) {
          useGlossStore.getState().applyV2SpeakerRelabel(rel);
        }
        return res;
      },
    }),
    [
      start,
      stop,
      save,
      cancelSave,
      clear,
      toggleQa,
      ingestFinal,
      answerNow,
      stopAnswer,
      stopAllAnswers,
      retryTranslation,
      translateAnyway,
      runAnswer,
      ask,
      snapSolve,
      startScreen,
      stopScreen,
      captureScreen,
      addScreenImage,
      retryScreen,
      screen,
      setCrop,
      notes,
      makeMinutes,
      draftMinutesEmail,
    ],
  );
}
export type Meeting = ReturnType<typeof useMeeting>;

const customRegisteredEngines = new Set<string>();

/** Reserved v1.2.0 speech runtime extension point (used when `speechPipeline === "v2"`). */
export const speechRuntime = {
  bus: speechBus,
  registerEngine: (id: string, factory: SpeechEngineFactory) => {
    customRegisteredEngines.add(id);
    registerSpeechEngine(id, factory);
  },
  createEngine: createSpeechEngine,
  hasEngine: hasSpeechEngine,
  listEngines: listSpeechEngines,
};

export function isV2SpeechPipeline(config?: { speechPipeline?: string } | null): boolean {
  return config?.speechPipeline === "v2";
}
