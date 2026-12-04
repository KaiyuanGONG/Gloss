// Use the microphone's native AudioContext rate. Some browsers cannot connect
// a microphone to a context configured for a different sample rate.
const SPEECH_RATE = 16000;

function resample(sourceRate) {
  if (sourceRate === SPEECH_RATE) return (frame) => frame;
  let weight = 0, sum = 0;
  return (frame) => {
    const result = new Float32Array(Math.floor((weight + frame.length * SPEECH_RATE) / sourceRate));
    let output = 0;
    for (const sample of frame) {
      // Integrate each source sample over the output intervals it touches.
      // Integer weights preserve the phase across worklet packets at 44.1 kHz.
      let remaining = SPEECH_RATE;
      while (remaining > 0) {
        const used = Math.min(remaining, sourceRate - weight);
        sum += sample * used;
        weight += used;
        remaining -= used;
        if (weight === sourceRate) {
          result[output++] = sum / sourceRate;
          weight = 0;
          sum = 0;
        }
      }
    }
    return result;
  };
}

async function openInput(onSegment, onError, signal, onNativeText) {
  const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Audio || !navigator.mediaDevices?.getUserMedia)
    throw new Error("此浏览器无法访问麦克风。请用支持麦克风的浏览器打开 HTTPS 邀请链接。");
  const context = new Audio();
  let stream, source, filter, worklet, silent, segmenter, live;
  let phase = "preparing", timer, resolveStop;
  const stopped = new Promise((resolve) => { resolveStop = resolve; });

  function releaseTracks() {
    for (const track of stream?.getTracks() || []) {
      track.removeEventListener("ended", lost);
      track.stop();
    }
    stream = undefined;
  }
  function finish() {
    if (phase === "closed") return;
    phase = "closed";
    clearTimeout(timer);
    globalThis.removeEventListener("pagehide", stop);
    signal.removeEventListener("abort", stop);
    if (worklet) {
      worklet.port.onmessage = null;
      worklet.onprocessorerror = null;
      worklet.port.close();
    }
    for (const node of [source, filter, worklet, silent]) node?.disconnect();
    live?.close(); live = undefined;
    releaseTracks();
    try {
      segmenter?.flush();
    } finally {
      void context.close().catch(() => {}).then(resolveStop);
    }
  }
  function stop() {
    if (phase === "running") {
      phase = "draining";
      try {
        source.disconnect();
        releaseTracks();
        timer = setTimeout(finish, 500);
        worklet.port.postMessage("flush");
      } catch {
        finish();
      }
    } else if (phase !== "draining") finish();
    return stopped;
  }
  function lost() {
    if (phase === "draining" || phase === "closed") return;
    void stop();
    onError?.(new Error("麦克风已断开，请重新连接后再次开始会议。"));
  }
  globalThis.addEventListener("pagehide", stop);
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (!context.audioWorklet || !globalThis.AudioWorkletNode)
      throw new Error("此浏览器缺少实时音频采集功能。请更新浏览器后重试。");
    // Both operations that use the click's transient activation start before
    // awaiting the permission prompt, worklet download or gateway redemption.
    let prepTimer;
    const permission = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      video: false,
    }).then((granted) => {
      if (phase === "closed") {
        for (const track of granted.getTracks()) track.stop();
        throw new Error("会议已结束。");
      }
      stream = granted;
    });
    const prepTimeout = new Promise((_, reject) => {
      prepTimer = setTimeout(() => reject(new Error("音频上下文启动超时。")), 5000);
    });
    const audioReady = Promise.all([
      context.resume(),
      context.audioWorklet.addModule(new URL("./pcm-worklet.js", import.meta.url)),
    ]).finally(() => clearTimeout(prepTimer));
    const [, , { AudioSegmenter, captureStrategy, localDraftCapture }] = await Promise.race([
      Promise.all([
        permission,
        Promise.race([audioReady, prepTimeout]),
        import(new URL("./audio-segmenter.mjs", import.meta.url).href),
      ]),
      stopped.then(() => { clearTimeout(prepTimer); throw new Error("麦克风已关闭。"); }),
    ]).catch((error) => {
      clearTimeout(prepTimer);
      permission.catch(() => {});
      audioReady.catch(() => {});
      throw error;
    });
    if (phase === "closed") throw new Error("会议已结束。");
    const tracks = stream.getAudioTracks();
    if (!tracks.length || tracks.every((track) => track.readyState === "ended"))
      throw new Error("没有检测到可用麦克风。");
    for (const track of tracks) track.addEventListener("ended", lost);
    source = context.createMediaStreamSource(stream);
    filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = Math.min(context.sampleRate / 2, SPEECH_RATE * 0.46);
    filter.Q.value = Math.SQRT1_2;
    worklet = new AudioWorkletNode(context, "pcm-capture");
    silent = context.createGain();
    silent.gain.value = 0;
    const strategy = captureStrategy();
    let loading = false, localDrafts = strategy === "native";
    function enableEnglishDrafts() {
      if (loading || phase !== "running" || (strategy !== "adaptive" && !localDraftCapture(strategy))) return;
      loading = true;
      void import("./live-preview.mjs")
        .then(({ openLivePreview }) => openLivePreview({ signal, onText: text => {
          if (phase === "running" && localDrafts && text) onNativeText?.(text);
        } }))
        .then(engine => { if (phase === "running") live = engine; else engine.close(); })
        .catch(() => { /* Keep the cloud draft and final pipeline active. */ });
    }
    segmenter = new AudioSegmenter(SPEECH_RATE, (wav, info) => {
      if (!info.draft && localDrafts) live?.reset();
      const mark = info.draft ? "gloss:speech-draft" : "gloss:speech-segment";
      performance.clearMarks(mark);
      performance.mark(mark);
      onSegment(wav, info.draft ? { ...info, localDrafts } : info);
    }, strategy === "nativeAdaptive" ? "adaptive" : strategy);
    const toSpeechRate = resample(context.sampleRate);
    worklet.port.onmessage = ({ data }) => {
      if (phase !== "running" && phase !== "draining") return;
      if (data === "flushed") finish();
      else {
        const frame = toSpeechRate(data);
        if (phase === "running" && live) {
          if (!localDrafts) localDrafts = segmenter.startLocalDrafts(carry => live.push(carry));
          if (localDrafts) live.push(frame);
        }
        segmenter.push(frame);
      }
    };
    worklet.onprocessorerror = lost;
    phase = "ready";
    return {
      start() {
        if (phase === "running") return;
        if (phase !== "ready") throw new Error("麦克风已关闭，请重新开始会议。");
        phase = "running";
        source.connect(filter).connect(worklet).connect(silent).connect(context.destination);
        if (localDraftCapture(strategy)) enableEnglishDrafts();
      },
      enableEnglishDrafts,
      stop,
    };
  } catch (error) {
    finish();
    throw error;
  }
}

/**
 * Prepare from a click and call start() once the meeting is ready. Pausing ends
 * the device track immediately and flushes only audio captured before the click.
 * Resuming from a click opens a new microphone and starts a fresh segmenter.
 */
export async function prepareMicrophone(onSegment, onError, onNativeText) {
  let controller = new AbortController();
  let input = await openInput(onSegment, onError, controller.signal, onNativeText);
  let paused = false, ended = false, resuming, englishDrafts = false;

  function pause() {
    paused = true;
    controller.abort();
    return input.stop();
  }
  function resume() {
    if (ended) return Promise.reject(new Error("会议已结束。"));
    if (!paused) return Promise.resolve();
    if (resuming) return resuming;
    const opening = new AbortController();
    controller = opening;
    // Request permission in the click, even if an earlier input is still
    // flushing. Its final segment must precede audio from the new input.
    resuming = openInput(onSegment, onError, opening.signal, onNativeText).then(async (next) => {
      await input.stop();
      opening.signal.throwIfAborted();
      next.start();
      input = next;
      if (englishDrafts) next.enableEnglishDrafts();
      paused = false;
    }).catch(error => {
      opening.abort();
      throw error;
    }).finally(() => { resuming = undefined; });
    return resuming;
  }
  return {
    start() { input.start(); },
    enableEnglishDrafts() {
      englishDrafts = true;
      input.enableEnglishDrafts();
    },
    pause,
    resume,
    stop() {
      ended = true;
      return pause();
    },
  };
}
