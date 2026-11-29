import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  ApiError,
  appError,
  streamRequest,
  api,
  type AiConfig,
  type ErrorKind,
  type StreamPacket,
  type Timing,
} from "@/lib/ai";
import type { HardWord } from "@/lib/hard-words.mjs";
import { tr } from "@/lib/i18n";
import { isLang, sttLanguage } from "@/lib/languages.mjs";
import { loadLocalStt, transcribeLocally } from "@/lib/local-stt";
import {
  currentScreen,
  describedScreen,
  useGlossStore,
  hydrateGlossStore,
  showAnswers,
  watchGlossStore,
  type AnswerMode,
  type CaptureSource,
  type Crop,
  type Minutes,
  type Origin,
  type PreflightItem,
  type Utterance,
} from "@/lib/store";
import { addressedTo } from "@/lib/addressed.mjs";
import { raiseAlert } from "@/lib/attention";
import { interpreter } from "@/lib/interpreter";
import { findEcho } from "@/lib/echo.mjs";
import { DEMO_SCRIPT } from "@/lib/demo-meeting";
import { DEMO_SLIDES } from "@/lib/demo-slides";
import { getSpeechRecognition, speechSupported } from "@/lib/speech";
import { captureAudio, audioBase64 } from "@/lib/audio-capture";
import { trimSeamRepeat } from "@/lib/audio-segmenter.mjs";
import { isRunawayTranslation } from "@/lib/translation-guard.mjs";
import { LiveTranscriptSegmenter } from "@/lib/live-transcript.mjs";
import { buildMemory, participants } from "@/lib/meeting-memory";
import { screenMemoryText } from "@/lib/screen-format.mjs";
import { ScreenController } from "@/lib/screen-controller";
import { CheckpointRunner } from "@/lib/checkpoint-runner";
import { introducedName } from "@/lib/introductions.mjs";
import {
  SEPARATION,
  SpeakerTracker,
  to16k,
  voiceprint,
  wavSamples,
} from "@/lib/voiceprint.mjs";
import { isElectron } from "@/lib/platform";
import { pickSttEngine } from "@/lib/providers.mjs";
import {
  translateOnDeviceIfReady,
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
      await loadLocalStt(config?.localStt ?? "onnx-community/whisper-base", config?.hfMirror);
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

// Computer audio comes from a shared screen or tab. Windows only attaches it
// when the user turns on the audio switch in Chrome's picker, so a missing
// track gets advice that matches what was picked.
async function captureComputerAudio() {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 5, max: 10 } },
      audio: true,
      systemAudio: "include",
      windowAudio: "system",
      selfBrowserSurface: "exclude",
    } as DisplayMediaStreamOptions);
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError")
      throw new Error(tr("共享已取消，没有开始收音。", "Sharing cancelled. Audio capture did not start."));
    throw error;
  }
  if (stream.getAudioTracks().length) return stream;
  const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
  stream.getTracks().forEach((t) => t.stop());
  throw new Error(
    surface === "window"
      ? tr(
          "共享单个窗口时没有带上声音。请重新开始，改选「整个屏幕」并打开系统音频开关；网页会议也可以选会议所在的标签页。",
          "Sharing a single window did not include audio. Restart and choose Entire Screen with system audio enabled, or share the meeting browser tab.",
        )
      : surface === "browser"
        ? tr(
            "共享标签页时没有打开音频开关。请重新开始，并在共享窗口里打开分享标签页音频。",
            "No audio track on shared tab. Restart and toggle 'Share tab audio' in the picker.",
          )
        : tr(
            "共享屏幕时没有打开系统音频开关。请重新开始，并在共享窗口里打开分享系统音频。",
            "No audio track on shared screen. Restart and enable 'Share system audio' in the picker.",
          ),
  );
}

export type AskInput = {
  question: string;
  mode: AnswerMode;
  deep?: boolean;
  /** Send the screenshot, not only its description. */
  attach?: boolean;
  utteranceId?: string;
  asker?: "them" | "me" | "typed";
  /** Screen the question is about; the current one when omitted. */
  screenId?: string;
};

export function useMeeting() {
  const wantListen = useRef(false),
    epoch = useRef(0),
    startAttempt = useRef(0);
  const recognition = useRef<SpeechRecognition | null>(null);
  const flushSpeech = useRef<(() => void) | null>(null);
  const speechTimer = useRef<ReturnType<typeof setInterval> | undefined>(
    undefined,
  );
  const stopAudio = useRef<(() => void)[]>([]);
  const media = useRef<MediaStream[]>([]);
  const echoNoticed = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const translationQueue = useRef<string[]>([]);
  const translationRequests = useRef(new Map<string, AbortController>());
  const answers = useRef(new Map<string, AbortController>());
  const audioRequests = useRef(new Set<AbortController>());
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const previewRequest = useRef<AbortController | null>(null);
  const autoTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const screenRef = useRef<ScreenController | null>(null);
  screenRef.current ??= new ScreenController();
  const screen = screenRef.current;
  const notesRef = useRef<CheckpointRunner | null>(null);
  notesRef.current ??= new CheckpointRunner();
  const notes = notesRef.current;

  // Voices on the other side, told apart by voiceprint (setting: diarize).
  const voices = useRef<SpeakerTracker | null>(null);
  const whoIsSpeaking = useCallback((wav: ArrayBuffer, previous?: string) => {
    const { config, speakers } = useGlossStore.getState();
    if (!config?.diarize) return undefined;
    if (!voices.current) {
      voices.current = new SpeakerTracker({ threshold: SEPARATION[config.separation] });
      voices.current.restore(
        Object.entries(speakers).map(([id, s]) => ({
          id,
          centroid: s.centroid ?? [],
          count: s.count ?? 1,
        })),
      );
    }
    voices.current.threshold = SEPARATION[config.separation];
    const wave = wavSamples(wav);
    const print = wave ? voiceprint(to16k(wave.samples, wave.rate)) : null;
    // Too short to tell ("Yes.", "OK"): no label rather than a guess.
    const hit = voices.current.assign(print?.vector ?? null, previous);
    if (!hit) return undefined;
    const known = voices.current.snapshot();
    useGlossStore.setState((s) => ({
      speakers: Object.fromEntries(
        known.map((v) => [
          v.id,
          {
            ...s.speakers[v.id],
            centroid: v.centroid.map((x) => Math.round(x * 1000) / 1000),
            count: v.count,
          },
        ]),
      ),
    }));
    return hit.id;
  }, []);
  const stopPreview = () => {
    clearTimeout(previewTimer.current);
    previewRequest.current?.abort();
    previewRequest.current = null;
  };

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
      if (
        source === target ||
        mode === "off" ||
        (config?.privacy && !config.resolved.translate && !config.localTranslate)
      ) {
        state.updateUtterance(id, { status: "final", zh: undefined });
        continue;
      }
      const controller = new AbortController();
      translationRequests.current.set(id, controller);
      // Glosses for the hard words only: the user chose that for this
      // meeting, or (when the language is detected per sentence) follows this
      // one. Not when they asked for this sentence's translation.
      if (
        row.glossed !== false &&
        isLang(source) &&
        (mode === "gloss" || (config?.meetingLang === "auto" && config.understood.includes(source)))
      ) {
        state.updateUtterance(id, { glossed: true, status: "translating", error: undefined });
        void api<{ words: HardWord[] } & Timing>("/api/annotate", {
          method: "POST",
          signal: controller.signal,
          body: JSON.stringify({ text: row.en, lang: source }),
        })
          .then((r) =>
            state.updateUtterance(id, {
              status: "final",
              notes: r.words,
              zh: undefined,
              model: r.model,
              usage: r.usage,
              cached: r.cached,
              firstTokenMs: r.totalMs,
              totalMs: r.totalMs,
            }),
          )
          // A missing gloss is no loss: the sentence is still there.
          .catch(() => {
            if (!controller.signal.aborted)
              state.updateUtterance(id, { status: "final", notes: [] });
          })
          .finally(() => {
            translationRequests.current.delete(id);
            pumpTranslations();
          });
        continue;
      }
      state.updateUtterance(id, {
        status: "translating",
        zh: "",
        error: undefined,
        firstTokenMs: undefined,
        totalMs: undefined,
      });
      void (async () => {
        try {
          if (state.config?.localTranslate && source !== "auto") {
            const began = performance.now();
            const local = await Promise.race([
              translateOnDeviceIfReady(row.en, source, target),
              new Promise<null>((resolve) =>
                setTimeout(() => resolve(null), 180),
              ),
            ]);
            if (controller.signal.aborted) return;
            if (local && !isRunawayTranslation(row.en, local, target)) {
              const ms = Math.round(performance.now() - began);
              state.updateUtterance(id, {
                zh: local,
                status: "final",
                firstTokenMs: ms,
                totalMs: ms,
                model: tr("浏览器本地翻译", "Browser On-Device"),
              });
              return;
            }
          }
          let zh = "";
          await streamRequest(
            "/api/translate",
            { text: row.en, source, target },
            (p) => {
              if (controller.signal.aborted) return;
              if (p.type === "reset") {
                zh = "";
                state.updateUtterance(id, {
                  zh: "",
                  firstTokenMs: undefined,
                  totalMs: undefined,
                });
              }
              if (p.type === "delta") {
                zh += p.delta || "";
                state.updateUtterance(id, {
                  zh,
                  firstTokenMs: p.firstTokenMs,
                  model: p.model,
                });
              }
              if (p.type === "done")
                state.updateUtterance(id, {
                  status: "final",
                  totalMs: p.totalMs,
                  cached: p.cached,
                  usage: p.usage,
                  // Already in the user's language (auto-detected meetings).
                  ...(sameText(zh, row.en) ? { zh: undefined } : {}),
                });
            },
            controller.signal,
          );
        } catch (error) {
          if (!controller.signal.aborted)
            state.updateUtterance(id, {
              status: "error",
              error: errorText(error),
            });
        } finally {
          translationRequests.current.delete(id);
          pumpTranslations();
        }
      })();
    }
  }, []);
  const retryTranslation = useCallback(
    (id: string) => {
      if (
        translationRequests.current.has(id) ||
        translationQueue.current.includes(id)
      )
        return;
      translationQueue.current.push(id);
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

  /** Any question: heard in the meeting or typed, to answer or to explain. */
  const ask = useCallback(
    (input: AskInput): string | undefined => {
      const store = useGlossStore.getState();
      const question = input.question.trim();
      if (!question) return;
      if (
        input.utteranceId &&
        store.answers.some(
          (a) => a.status === "pending" && a.utteranceId === input.utteranceId,
        )
      )
        return;
      if (answers.current.size >= 3)
        stopAnswer(answers.current.keys().next().value!);
      const picked = input.screenId
        ? store.screens.find((s) => s.id === input.screenId)
        : currentScreen(store.screens);
      const shown =
        picked && picked.status === "ready"
          ? describedScreen(store.screens, picked)
          : undefined;
      const id = store.startAnswer({
        question,
        utteranceId: input.utteranceId,
        mode: input.mode,
        deep: input.deep,
        typed: input.asker === "typed",
        screenId: shown?.id,
        screenN: picked?.n || undefined,
      });
      const controller = new AbortController();
      answers.current.set(id, controller);
      if (input.utteranceId)
        store.updateUtterance(input.utteranceId, { answered: true });
      let raw = "";
      void streamRequest(
        "/api/ask",
        {
          question,
          mode: input.mode,
          deep: !!input.deep,
          asker: input.asker,
          memory: buildMemory(store.utterances, store.screens),
          notes: store.checkpoints
            .filter((c) => c.status === "ready")
            .map(({ from, to, title, points }) => ({ from, to, title, points })),
          participants: participants(store.speakers),
          brief: store.brief?.status === "ready" ? store.brief.text : undefined,
          meetingId: store.meetingId,
          screen: shown
            ? { id: shown.id, n: picked?.n, text: screenMemoryText(shown) }
            : undefined,
          attachImage: !!input.attach && !!shown,
        },
        (p: StreamPacket) => {
          if (controller.signal.aborted) return;
          if (p.type === "sources")
            store.updateAnswer(id, {
              sources: p.sources,
              retrievalMode: p.retrievalMode,
            });
          if (p.type === "notice") store.updateAnswer(id, { notice: p.notice });
          if (p.type === "delta") {
            raw += p.delta || "";
            store.updateAnswer(id, {
              raw,
              firstTokenMs: p.firstTokenMs,
              model: p.model,
            });
          }
          if (p.type === "done")
            store.updateAnswer(id, {
              status: "ready",
              totalMs: p.totalMs,
              firstTokenMs: p.firstTokenMs,
              usage: p.usage,
              imageAttached: p.imageAttached,
            });
        },
        controller.signal,
      )
        .catch((error) => {
          if (!controller.signal.aborted) {
            store.updateAnswer(id, {
              status: "error",
              error: errorText(error),
            });
            if (input.utteranceId)
              store.updateUtterance(input.utteranceId, { answered: false });
          }
        })
        .finally(() => answers.current.delete(id));
      return id;
    },
    [stopAnswer],
  );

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
    (question: string, utteranceId?: string) => {
      const row = utteranceId
        ? useGlossStore.getState().utterances.find((u) => u.id === utteranceId)
        : undefined;
      ask({
        question,
        mode: "reply",
        utteranceId,
        asker: row?.speaker === "me" ? "me" : "them",
      });
    },
    [ask],
  );

  const autoAnswer = useCallback(
    (id: string, question: string) => {
      if (!useGlossStore.getState().qaMode) return;
      autoTimers.current.set(
        id,
        setTimeout(() => {
          autoTimers.current.delete(id);
          if (useGlossStore.getState().qaMode) runAnswer(question, id);
        }, 100),
      );
    },
    [runAnswer],
  );
  const ingestFinal = useCallback(
    (input: string, origin?: Origin, voice?: string) => {
      const text = input.replace(/\s+/g, " ").trim();
      if (!text) return;
      // Our own interpretation in the headphones, heard back through computer audio.
      if (
        origin?.channel === "system" &&
        interpreter.isOwnVoice(text, useGlossStore.getState().config?.meetingLang ?? "en")
      )
        return;
      // The live caption belongs to the microphone; computer audio leaves it alone.
      const ownsInterim = origin?.channel !== "system";
      if (ownsInterim) stopPreview();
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
      const row = store.addFinal(text, origin, voice);
      retryTranslation(row.id);
      // "Hi, I'm Marc": name the voice, unless the user already did.
      if (voice && !store.speakers[voice]?.name) {
        const name = introducedName(text);
        if (name) {
          store.nameSpeaker(voice, name);
          toast.message(
            tr(
              `已把说话人 ${voice} 命名为「${name}」，点名字可以修改。`,
              `Named Speaker ${voice} as "${name}". Click the label to edit.`,
            ),
          );
        }
      }
      if (maybeAlert(row)) return;
      // Questions you ask yourself are not answered automatically.
      if (row.isQuestion && row.speaker !== "me") autoAnswer(row.id, text);
    },
    [retryTranslation, autoAnswer, maybeAlert],
  );

  const updateInterim = useCallback((text: string) => {
    const store = useGlossStore.getState();
    if (store.interim === text) return;
    store.setInterim(text);
    clearTimeout(previewTimer.current);
    const { meetingLang = "en", targetLang = "zh", translateMode = "full" } = store.config ?? {};
    // A live translation only when sentences are translated in full.
    if (meetingLang === targetLang || translateMode !== "full" || text.trim().length < 12) return;
    // Wait for a short pause; final subtitles never wait for this speculative request.
    previewTimer.current = setTimeout(() => {
      previewRequest.current?.abort();
      const controller = new AbortController();
      previewRequest.current = controller;
      let zh = "";
      void streamRequest(
        "/api/translate",
        { text, source: meetingLang, target: targetLang },
        (packet) => {
          if (controller.signal.aborted) return;
          if (
            packet.type === "reset" &&
            useGlossStore.getState().interim === text
          ) {
            zh = "";
            store.setInterimZh("");
          }
          if (
            packet.type === "delta" &&
            useGlossStore.getState().interim === text
          ) {
            zh += packet.delta || "";
            store.setInterimZh(zh);
          }
        },
        controller.signal,
      ).catch(() => {});
    }, 650);
  }, []);

  // Minutes and a follow-up email. Automatic after a real meeting (enough new
  // speech since the last minutes), or on demand from the minutes dialog.
  const minutesRequest = useRef<AbortController | null>(null);
  const makeMinutes = useCallback(async (auto = false) => {
    const store = useGlossStore.getState();
    const last = store.utterances.at(-1);
    if (minutesRequest.current || !last) return;
    const previous = store.minutes;
    if (auto) {
      if (!store.config?.autoMinutes) return;
      const covered = previous?.status === "ready" ? previous.coveredTo : -Infinity;
      const fresh = store.utterances.filter((u) => u.at > covered);
      if (fresh.length < 8 || last.at - fresh[0].at < 120_000) return;
    }
    const controller = new AbortController();
    minutesRequest.current = controller;
    const base = { at: Date.now(), coveredTo: last.at, data: previous?.data };
    useGlossStore.setState({ minutes: { ...base, status: "pending" } });
    try {
      const result = await api<Minutes>("/api/minutes", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({
          memory: buildMemory(store.utterances, store.screens),
          notes: store.checkpoints
            .filter((c) => c.status === "ready")
            .map(({ from, to, title, points }) => ({ from, to, title, points })),
          participants: participants(store.speakers),
        }),
      });
      if (controller.signal.aborted) return;
      useGlossStore.setState({
        minutes: { ...base, ...result, status: "ready", at: Date.now() },
      });
      toast.success(tr("会后整理已生成：概要、行动项和跟进邮件", "Minutes ready: summary, action items & follow-up email"), {
        action: {
          label: tr("查看", "View"),
          onClick: () => useGlossStore.setState({ minutesOpen: true }),
        },
      });
    } catch (error) {
      if (!controller.signal.aborted)
        useGlossStore.setState({
          minutes: { ...base, status: "error", error: errorText(error) },
        });
    } finally {
      if (minutesRequest.current === controller) minutesRequest.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    wantListen.current = false;
    clearInterval(speechTimer.current);
    flushSpeech.current?.();
    flushSpeech.current = null;
    startAttempt.current++;
    try {
      recognition.current?.stop();
    } catch {
      /* recognition already ended */
    }
    recognition.current = null;
    stopAudio.current.forEach((stopCapture) => stopCapture());
    stopAudio.current = [];
    screen.stop();
    media.current.forEach((m) => m.getTracks().forEach((t) => t.stop()));
    media.current = [];
    timers.current.forEach(clearTimeout);
    timers.current = [];
    stopPreview();
    const store = useGlossStore.getState();
    store.setListening(false);
    store.setInterim("");
    // A failed check stays on screen; checks that were only interrupted go.
    if (!store.preflight?.some((item) => item.status === "failed"))
      useGlossStore.setState({ preflight: null });
    // A closing note for what was said since the last one, then the minutes.
    void notes.stop(true).then(() => makeMinutes(true));
  }, [screen, notes, makeMinutes]);
  const clear = useCallback(() => {
    notes.reset();
    minutesRequest.current?.abort();
    minutesRequest.current = null;
    voices.current = null;
    stop();
    epoch.current++;
    translationQueue.current = [];
    translationRequests.current.forEach((c) => c.abort());
    answers.current.forEach((c) => c.abort());
    answers.current.clear();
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
      const segmenter = new LiveTranscriptSegmenter((text: string) =>
        ingestFinal(text, origin),
      );
      flushSpeech.current = () => segmenter.flush();
      speechTimer.current = setInterval(() => {
        if (attempt === startAttempt.current) updateInterim(segmenter.tick());
      }, 200);
      let failures = 0;
      rec.onresult = (event) => {
        if (attempt !== startAttempt.current) return;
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
        if (event.error === "aborted" || event.error === "no-speech") return;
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
        if (!wantListen.current || recognition.current !== rec) return;
        segmenter.flush();
        updateInterim("");
        timers.current.push(
          setTimeout(
            () => {
              if (wantListen.current && recognition.current === rec)
                try {
                  rec.start();
                } catch {
                  stop();
                }
            },
            failures ? 1000 : 180,
          ),
        );
      };
      rec.start();
    },
    [ingestFinal, stop, updateInterim],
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
      const store = useGlossStore.getState();
      if (!media.current.includes(stream)) media.current.push(stream);
      let serial = 0,
        next = 0,
        active = 0;
      const pending: { seq: number; wav: ArrayBuffer }[] = [];
      const completed = new Map<number, string>();
      // Segments cut inside a word start with the previous one's last words.
      const overlapping = new Set<number>();
      let lastText = "";
      // Which voice each segment is, decided in order as segments arrive.
      const voicesOf = new Map<number, string | undefined>();
      let lastVoice: string | undefined;
      let consecutiveFailures = 0;
      const pumpAudio = () => {
        if (epoch.current !== currentEpoch) return;
        while (active < 2 && pending.length) {
          const job = pending.shift()!,
            controller = new AbortController();
          active++;
          audioRequests.current.add(controller);
          const config = useGlossStore.getState().config;
          // On-device Whisper (always in privacy mode): recognized in this browser, never uploaded.
          const recognized = config && (engine === "local" || config.privacy)
            ? transcribeLocally(job.wav, config.localStt, sttLanguage(config.meetingLang), config.hfMirror)
            : api<{ text: string }>("/api/transcribe", {
                method: "POST",
                body: JSON.stringify({ audioBase64: audioBase64(job.wav) }),
                signal: controller.signal,
              });
          void recognized
            .then((result) => {
              completed.set(job.seq, result.text);
              consecutiveFailures = 0;
            })
            .catch((error) => {
              completed.set(job.seq, "");
              if (!controller.signal.aborted) {
                store.setError(appError(error));
                consecutiveFailures++;
                const kind = error instanceof ApiError ? error.kind : undefined;
                // A missing or rejected key fails every time: stop at once.
                if (wantListen.current && (kind === "config" || consecutiveFailures >= 3)) {
                  stop();
                  toast.error(stoppedMessage(kind));
                }
              }
            })
            .finally(() => {
              active--;
              audioRequests.current.delete(controller);
              if (epoch.current !== currentEpoch) return;
              while (completed.has(next)) {
                let text = completed.get(next)!;
                const voice = voicesOf.get(next);
                voicesOf.delete(next);
                if (overlapping.delete(next)) text = trimSeamRepeat(lastText, text);
                completed.delete(next++);
                if (text) {
                  lastText = text;
                  ingestFinal(text, origin, voice);
                }
              }
              pumpAudio();
            });
        }
      };
      // The user's own microphone (next to computer audio) is one voice.
      const tellVoices = origin?.speaker !== "me";
      const stopCapture = await captureAudio(stream, (wav, info) => {
        if (epoch.current !== currentEpoch) return;
        if (info?.overlap > 0) overlapping.add(serial);
        if (tellVoices) {
          const voice = whoIsSpeaking(wav, lastVoice);
          voicesOf.set(serial, voice);
          if (voice) lastVoice = voice;
        }
        pending.push({ seq: serial++, wav });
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
      });
      if (attempt !== startAttempt.current) stopCapture();
      else stopAudio.current.push(stopCapture);
    },
    [ingestFinal, stop, whoIsSpeaking],
  );

  const playDemo = useCallback(() => {
    const withSlides = useGlossStore.getState().screenOn;
    let elapsed = 150;
    for (const line of DEMO_SCRIPT) {
      if (withSlides && line.slide !== undefined) {
        const svg = DEMO_SLIDES[line.slide];
        timers.current.push(
          setTimeout(
            () =>
              void screen
                .showSlide(svg)
                .catch((e) => toast.error(errorText(e))),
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
    timers.current.push(setTimeout(stop, elapsed + 100));
  }, [ingestFinal, stop, updateInterim, screen]);

  const start = useCallback(async () => {
    const store = useGlossStore.getState();
    if (store.listening || store.starting || !store.loaded) return;
    const attempt = ++startAttempt.current;
    const currentEpoch = epoch.current;
    wantListen.current = true;
    echoNoticed.current = false;
    const config = store.config;
    const lang = config?.meetingLang ?? "en";
    const demo = store.source === "demo";
    const both = store.source === "both";
    const usesMic = store.source === "mic" || both;
    const engines = sttEngines(config, store.source);
    const used = [engines.mic, engines.system].filter((e): e is Engine => !!e);
    const micInBrowser = engines.mic === "browser";
    // The demo needs neither a microphone nor speech recognition.
    const check = (id: PreflightItem["id"], patch: Partial<PreflightItem>) =>
      useGlossStore.setState((s) => ({
        preflight: s.preflight?.map((item) => (item.id === id ? { ...item, ...patch } : item)) ?? null,
      }));
    useGlossStore.setState({
      starting: true,
      error: null,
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
    if (config?.localTranslate && lang !== "auto")
      void warmOnDeviceTranslator(lang, config.targetLang);
    // The local speech model loads while the share picker is open.
    if (config && used.includes("local")) void loadLocalStt(config.localStt, config.hfMirror).catch(() => {});
    let step: PreflightItem["id"] = "audio";
    try {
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
          media.current.push(shared);
          shared.getTracks().forEach((t) =>
            t.addEventListener("ended", () => {
              if (attempt !== startAttempt.current) return;
              stop();
              toast.message(tr("屏幕共享已结束，收音已停止。", "Screen sharing ended; audio capture stopped."));
            }),
          );
          if (store.screenOn) await screen.start(shared);
          else shared.getVideoTracks().forEach((t) => (t.enabled = false));
        } else if (store.screenOn)
          // The share picker needs the click's gesture, before the microphone.
          await screen.start();
        if (attempt !== startAttempt.current) return;
        if (usesMic) {
          mic = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
          });
          if (attempt !== startAttempt.current) {
            mic.getTracks().forEach((t) => t.stop());
            return;
          }
          if (micInBrowser) {
            // Only to know the microphone can be had: the browser's own
            // recognizer opens it itself.
            mic.getTracks().forEach((t) => t.stop());
            mic = undefined;
          } else {
            media.current.push(mic);
            mic.getAudioTracks().forEach((t) => t.addEventListener("ended", stop));
          }
        }
        check("audio", { status: "ok" });
        // 2. Speech recognition: keys and model, or the local model. No paid request.
        step = "stt";
        check("stt", { status: "checking" });
        await speechReady(config, used);
        if (attempt !== startAttempt.current) return;
        check("stt", { status: "ok" });
        // 3. A service (or the browser) that can translate, when this meeting is translated.
        step = "ai";
        check("ai", { status: "checking" });
        translationReady(config);
        check("ai", { status: "ok" });
        // Computer audio is the other side, with or without the microphone.
        if (shared)
          await transcribeStream(shared, { channel: "system", speaker: "them" }, attempt, currentEpoch, engines.system ?? "cloud");
        if (attempt !== startAttempt.current) return;
        if (usesMic) {
          const origin: Origin | undefined = both ? { channel: "mic", speaker: "me" } : undefined;
          if (micInBrowser) listenInBrowser(origin, attempt);
          else await transcribeStream(mic!, origin, attempt, currentEpoch, engines.mic ?? "cloud");
        }
      }
      if (attempt === startAttempt.current) {
        store.setListening(true);
        useGlossStore.setState({ preflight: null });
        notes.start();
      }
    } catch (error) {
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
      toast.error(failure.message);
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
      const shared = media.current.find((m) => m.getVideoTracks().length);
      await screen.start(shared);
    } catch (error) {
      toast.error(errorText(error));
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
        for (const [id] of answers.current) {
          const card = store.answers.find((a) => a.id === id);
          if (card?.utteranceId) stopAnswer(id);
        }
        return;
      }
      const last = [...store.utterances]
        .reverse()
        .find((u) => u.isQuestion && !u.answered && u.speaker !== "me");
      if (last) runAnswer(last.en, last.id);
    },
    [runAnswer, stopAnswer],
  );
  const answerNow = useCallback(
    (id: string) => {
      const store = useGlossStore.getState(),
        row = store.utterances.find((u) => u.id === id);
      if (row) {
        showAnswers();
        runAnswer(row.en, row.id);
      }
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
      }),
    [screen],
  );
  // Privacy mode switched on mid-meeting: whatever was hearing the meeting
  // (the browser's recognizer, a service) may send audio out, so it stops at
  // once, uploads in flight included, and starts again only when asked to.
  useEffect(
    () =>
      useGlossStore.subscribe((s, prev) => {
        if (!s.config?.privacy || prev.config?.privacy || !prev.config) return;
        if (!wantListen.current && !s.listening && !s.starting) return;
        stop();
        audioRequests.current.forEach((c) => c.abort());
        toast.info(tr("隐私模式已开启，请重新开始聆听。", "Privacy mode is on. Start listening again."));
      }),
    [stop],
  );

  useEffect(() => {
    let disposed = false,
      unwatch: (() => void) | undefined;
    void hydrateGlossStore()
      .then(() => {
        if (!disposed) unwatch = watchGlossStore();
      })
      .catch((error) => {
        useGlossStore.getState().setError(appError(error));
        toast.error(errorText(error));
      });
    return () => {
      disposed = true;
      unwatch?.();
      stop();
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
      /** One person heard as two voices: `from` becomes `into` everywhere. */
      mergeVoices: (from: string, into: string) => {
        voices.current?.merge(from, into);
        useGlossStore.getState().mergeSpeaker(from, into);
      },
      /** This sentence was someone else (or nobody known: undefined). */
      setLineVoice: (id: string, voice: string | undefined) =>
        useGlossStore.getState().updateUtterance(id, { spk: voice }),
    }),
    [
      start,
      stop,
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
      startScreen,
      stopScreen,
      captureScreen,
      addScreenImage,
      retryScreen,
      screen,
      setCrop,
      notes,
      makeMinutes,
    ],
  );
}
export type Meeting = ReturnType<typeof useMeeting>;
