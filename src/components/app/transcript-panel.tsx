import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  Headphones,
  Languages,
  ListChecks,
  Maximize2,
  MessageSquareQuote,
  Minimize2,
  MonitorPlay,
  RotateCcw,
  ArrowUp,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { IconButton } from "./icon-button";
import { SpeakerChip } from "./speaker-chip";
import { TermText } from "./term-text";
import { ScreenFacts } from "./page-strip";
import { ImageViewer, RouteTag, useThumb } from "./screen-panel";
import { useActions } from "@/hooks/meeting-context";
import { useFresh } from "@/hooks/use-fresh";
import { CAPTION_SCALES, useAppearance, type DisplayMode } from "@/lib/appearance";
import { useInterpreter } from "@/lib/interpreter";
import { interpretationBlocked, naturalVoiceCapable, refreshLocalVoice, unlockInterpreterAudio, warmInterpreterVoice } from "@/lib/interpreter-playback";
import { formatCost } from "@/lib/ai";
import { dataRoutes } from "@/lib/data-routes.mjs";
import { useRouteEnv } from "@/lib/route-env";
import { speakerText } from "@/lib/minutes.mjs";
import { useTr } from "@/lib/i18n";
import { langLabel } from "@/lib/languages.mjs";
import { normalizeScene } from "@/lib/scenes.mjs";
import type { SpeakerRef } from "@/lib/speech/contracts.ts";
import { formatSpeakerDisplay } from "@/lib/speech/speaker-cluster.mjs";
import {
  describedScreen,
  isUtteranceDownstreamReady,
  openSettings,
  showScreens,
  useGlossStore,
  useTranslationDrafts,
  useInputLag,
  type Checkpoint,
  type ScreenCard,
  type Utterance,
} from "@/lib/store";
import { cn, formatClock } from "@/lib/utils";
import {
  isRunawayTranslation,
  invalidTranslationMessage,
} from "@/lib/translation-guard.mjs";
import { enCount } from "@/lib/count.mjs";

/** Moves to a screen card (transcript markers, answer chips). */
export function focusScreen(id: string) {
  showScreens(id);
}

function CaptionSize() {
  const { tr: t } = useTr();
  const scale = useAppearance((s) => s.captionScale);
  const at = CAPTION_SCALES.indexOf(scale);
  const step = (d: number) =>
    useAppearance.getState().set({
      captionScale:
        CAPTION_SCALES[
          Math.min(CAPTION_SCALES.length - 1, Math.max(0, (at < 0 ? 1 : at) + d))
        ],
    });
  return (
    <div role="group" aria-label={t("字幕字号", "Caption size")} className="flex items-center rounded-[9px] bg-surface-2 p-[2px]">
      <IconButton
        label={t("字幕小一号", "Smaller captions")}
        size="icon-xs"
        className="h-7 w-8 rounded-[7px] one:h-8"
        disabled={at === 0}
        onClick={() => step(-1)}
      >
        <span className="text-[12px] font-semibold">A</span>
      </IconButton>
      <IconButton
        label={t("字幕大一号", "Larger captions")}
        size="icon-xs"
        className="h-7 w-8 rounded-[7px] one:h-8"
        disabled={at === CAPTION_SCALES.length - 1}
        onClick={() => step(1)}
      >
        <span className="text-[15px] font-semibold">A</span>
      </IconButton>
    </div>
  );
}

type Row =
  | { kind: "speech"; at: number; u: Utterance; follows: boolean; previousSpeakerRef?: SpeakerRef | null }
  | { kind: "screen"; at: number; s: ScreenCard; shown: ScreenCard }
  | { kind: "note"; at: number; c: Checkpoint };

const voiceKey = (u: Utterance) => u.spk ?? u.speaker ?? "";
// Keep the 2px caret and its 2px gap outside the text's measured width.
// Otherwise the caret alone can wrap, then collapse the row on finalization.
const captionCaret = "caret after:-mr-[4px]";

function CaptureNotice() {
  const { tr: t } = useTr();
  const { mic, system } = useInputLag();
  if (!mic && !system) return null;
  const describe = (name: string, cause: "stalled" | "slow") => cause === "slow"
    ? t(`${name}收音慢，可能有遗漏`, `${name} lagging. Some speech may be missing.`)
    : t(`${name}暂时中断，正在恢复`, `${name} interrupted. Reconnecting…`);
  return (
    <p role="status" data-capture-notice className="mx-auto max-w-[836px] pb-1 text-[13px] leading-4 text-rec">
      {[mic && describe(t("麦克风", "Mic"), mic.cause), system && describe(t("电脑声音", "Computer audio"), system.cause)]
        .filter(Boolean).join(" · ")}
    </p>
  );
}

// The active pipeline can fall back to clips mid-meeting. A hybrid stream
// also sends clips for revision, but already shows the first words live.
const SpeechTiming = memo(function SpeechTiming() {
  const { tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  const mode = useGlossStore((s) => s.v2Metrics?.active ? s.v2Metrics.mode : undefined);
  const env = useRouteEnv();
  if (!config || env.source === "demo") return null;
  const route = dataRoutes(config, env).routes.find((r) => r.job === "stt");
  if (!route || route.draft) return null;
  const mixed = route.parts?.some((part) => part.how === "browser");
  const how = mixed ? route.parts?.find((part) => part.channel === "system")?.how : route.how;
  const segmented = mode ? mode === "chunked" || mode === "local" : how === "cloud" || how === "whisper";
  if (!segmented || how === "browser") return null;
  return (
    <p data-segmented-speech className="mx-auto w-full max-w-[836px] pb-1 text-[13px] leading-5 text-muted">
      {mixed
        ? t("电脑声音分段听写，停顿后显示", "Computer audio appears after a pause.")
        : t("分段听写，停顿后显示", "Captions appear after a pause.")}
    </p>
  );
});

type ReadingAnchor = { row: Element; offset: number; top: number };

// Find the first visible row without walking a long meeting on each swipe.
function readingAnchor(scroller: HTMLElement): ReadingAnchor | null {
  const rows = scroller.querySelector("ol")?.children;
  if (!rows) return null;
  const top = scroller.getBoundingClientRect().top;
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  const row = rows[low];
  return row ? { row, offset: row.getBoundingClientRect().top - top, top: scroller.scrollTop } : null;
}

export function TranscriptPanel({ captionFocus, toggleFocus }: { captionFocus?: boolean; toggleFocus?: () => void } = {}) {
  const { summarizeNow } = useActions();
  const { lang, tr: t } = useTr();
  const utterances = useGlossStore((s) => s.utterances);
  const screens = useGlossStore((s) => s.screens);
  const checkpoints = useGlossStore((s) => s.checkpoints);
  const interim = useGlossStore((s) => !!(s.cloudDraft || s.interim));
  const listening = useGlossStore((s) => s.listening);
  const config = useGlossStore((s) => s.config);
  const display = useAppearance((s) => s.display);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastFollow = useRef<{ top: number; height: number; viewport: number } | null>(null);
  const intentUntil = useRef(0);
  const rowsChanging = useRef(false);
  const anchor = useRef<ReadingAnchor | null>(null);
  const [behind, setBehind] = useState(false);
  const fresh = useFresh();

  // Speech, described screens and running notes on one timeline; a note sits
  // right after the last sentence it covers. Lines from the same voice in a
  // row share one name.
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = utterances.map((u) => ({ kind: "speech", at: u.at, u, follows: false }));
    for (const s of screens)
      if (s.status === "ready")
        out.push({ kind: "screen", at: s.at, s, shown: describedScreen(screens, s) });
    for (const c of checkpoints)
      if (c.status === "ready" || c.status === "pending")
        out.push({ kind: "note", at: c.to + 0.5, c });
    out.sort((a, b) => a.at - b.at);
    for (let i = 1; i < out.length; i++) {
      const row = out[i],
        prev = out[i - 1];
      if (row.kind === "speech" && prev.kind === "speech") {
        row.previousSpeakerRef = prev.u.speakerRef ?? null;
        const farChange = Boolean(
          config?.farField &&
            formatSpeakerDisplay(row.u.speakerRef, { farField: true, previous: prev.u.speakerRef }).showSeparator,
        );
        // A row sharing the translation of the one before continues its passage.
        row.follows =
          !farChange &&
          ((!!row.u.joinedFrom && row.u.joinedFrom === prev.u.id) ||
            (voiceKey(row.u) === voiceKey(prev.u) &&
              row.u.at - prev.u.at < 90_000 &&
              !row.u.isQuestion &&
              !row.u.addressed));
      }
    }
    return out;
  }, [utterances, screens, checkpoints, config?.farField]);
  const lastNote = checkpoints.at(-1);
  const unsummarized = utterances.filter((u) => u.at > (lastNote?.to ?? -Infinity) && isUtteranceDownstreamReady(u)).length;

  function catchUp() {
    const el = scrollerRef.current;
    if (!el || !stick.current || performance.now() < intentUntil.current) return;
    // The viewport may already have moved while its scroll event is queued.
    // A timer or page restoration must not undo the reader's new position.
    const prior = lastFollow.current;
    if (prior && !rowsChanging.current && Math.abs(el.scrollTop - prior.top) > 1) {
      if (el.scrollHeight === prior.height && el.clientHeight === prior.viewport) handleScroll();
      return;
    }
    if (el.scrollHeight - el.clientHeight - el.scrollTop > 1) followToBottom(el);
  }

  // Scrollable content can grow without resizing the observed box. If the
  // browser also defers animation frames, recover independently of either
  // callback. Only poll a live, following view. Never move a reader in review.
  useEffect(() => {
    if (!listening || behind) return;
    const check = () => {
      if (document.visibilityState === "visible") catchUp();
    };
    const timer = window.setInterval(check, 350);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [listening, behind]);

  // Two commits can collapse and restore the same list height before the
  // browser paints. ResizeObserver won't fire in that case, even though
  // the intermediate layout already moved the viewport up several lines.
  useLayoutEffect(() => {
    if (!stick.current) return;
    rowsChanging.current = true;
    const frame = requestAnimationFrame(() => {
      catchUp();
      rowsChanging.current = false;
    });
    return () => {
      rowsChanging.current = false;
      cancelAnimationFrame(frame);
    };
  }, [rows, display, interim]);

  // Wrapping a draft changes the list. Resizing the window or opening the
  // on-screen keyboard can change only the viewport. Follow either one.
  useLayoutEffect(() => {
    const list = listRef.current,
      scroller = scrollerRef.current;
    if (!list || !scroller) return;
    const follow = () => {
      if (stick.current) {
        // A wheel or touch gesture can move the viewport before its scroll
        // event. Let the reader take control, even during a late revision.
        if (performance.now() < intentUntil.current && lastFollow.current &&
            scroller.scrollTop < lastFollow.current.top - 1 &&
            scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop >= 8) {
          handleScroll();
          return;
        }
        return followToBottom(scroller);
      }
      // Safari may not anchor a scroller when earlier translations wrap.
      // Do not counter a swipe or a native scroll adjustment already in flight.
      const saved = anchor.current;
      if (!saved?.row.isConnected || Math.abs(scroller.scrollTop - saved.top) > 1) return;
      const delta = saved.row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - saved.offset;
      if (Math.abs(delta) > 0.75) scroller.scrollTop += delta;
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(list);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  // Jump to a sentence (from an action item or a citation); it glows briefly.
  const focusId = useGlossStore((s) => s.focusUtteranceId);
  useEffect(() => {
    if (!focusId) return;
    // Let onScroll suspend following only if the citation moves us away.
    const el = scrollerRef.current?.querySelector(`[data-utterance="${CSS.escape(focusId)}"]`);
    if (el) markReadingIntent();
    el?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    const timer = setTimeout(() => useGlossStore.setState({ focusUtteranceId: null }), 2400);
    return () => clearTimeout(timer);
  }, [focusId]);

  function followToBottom(el: HTMLDivElement) {
    el.scrollTop = el.scrollHeight;
    lastFollow.current = { top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight };
  }
  function markReadingIntent() {
    intentUntil.current = performance.now() + 800;
  }
  function handleScroll() {
    const el = scrollerRef.current;
    if (!el) return;
    // The browser queues scroll events. Another word or translation may
    // already have wrapped by the time our own event reaches React.
    const prior = lastFollow.current;
    if (stick.current && prior) {
      const resized = prior.height !== el.scrollHeight || prior.viewport !== el.clientHeight;
      // Replacing multiple drafts first shrinks the list, which can clamp
      // scrollTop. By the time the browser fires scroll, the replacement
      // may already have grown. This is not a swipe into previous captions.
      if ((resized || rowsChanging.current) && performance.now() >= intentUntil.current) return followToBottom(el);
      if (Math.abs(prior.top - el.scrollTop) <= 1) return;
    }
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    lastFollow.current = stick.current ? { top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight } : null;
    anchor.current = stick.current ? null : readingAnchor(el);
    setBehind(!stick.current);
  }
  function jumpToLatest() {
    stick.current = true;
    intentUntil.current = 0;
    anchor.current = null;
    setBehind(false);
    // A native smooth scroll emits intermediate scroll events far from the
    // bottom, which would turn following off again as the next words arrive.
    const el = scrollerRef.current;
    if (el) followToBottom(el);
  }

  const source = config?.meetingLang ?? "en",
    target = config?.targetLang ?? "zh";
  const mode = source === target ? "off" : (config?.translateMode ?? "full");
  const empty = rows.length === 0 && !interim;
  const phase = interim ? "partial" : utterances.at(-1)?.captionStatus;
  const phaseLabel = phase === "partial" ? t("识别中", "Live") : phase === "closed" ? t("待校对", "Revising") : null;
  const pair = langLabel(source, lang) + (mode === "full" ? " → " + langLabel(target, lang)
    : mode === "gloss" ? t(" · 只标难词", " · hard words glossed") : "");
  const shortLang = (code: string) => lang === "en" ? code === "auto" ? "Auto" : code.toUpperCase() : langLabel(code, lang);
  const shortPair = shortLang(source) + (mode === "full" ? " → " + shortLang(target) : "");
  const displayOptions: { value: DisplayMode; label: string }[] = [
    { value: "both", label: t("双语", "Both") },
    { value: "target", label: t("译文", "Translation") },
    { value: "source", label: t("原文", "Original") },
  ];

  return (
    <section data-tour="transcript" data-caption-focus={captionFocus || undefined}
      className={cn("flex h-full min-h-0 flex-col bg-surface", captionFocus && "[&>form]:hidden")}
      aria-label={t("实时转写", "Live transcript")}>
      {/* The same gutter as the list below keeps the two in line at any width. */}
      <header className="shrink-0 overflow-hidden px-4 [scrollbar-gutter:stable] md:px-8">
       <div className="mx-auto flex h-11 w-full max-w-[836px] items-center gap-2">
        <div className="flex h-11 min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <h2 className="sr-only two:not-sr-only two:shrink-0 two:text-[15px] two:font-semibold">{t("转写", "Transcript")}</h2>
          <span className="hidden truncate text-[13px] text-faint two:inline" title={pair}>{pair}</span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={t("字幕显示与语言", "Caption display and languages")} title={pair}
                className="flex h-10 min-w-0 items-center gap-1 rounded-md text-left hover:bg-surface-2 two:hidden">
                <span className="min-w-0">
                  <span data-caption-phase={phase} className={cn("block truncate text-[14px] leading-[19px] font-semibold", phaseLabel && "text-brand")}>
                    {phaseLabel || (mode !== "off" && display !== "both"
                      ? displayOptions.find((o) => o.value === display)?.label : t("转写", "Captions"))}
                  </span>
                  <span className="block truncate text-[12px] leading-4 text-muted">{shortPair}</span>
                </span>
                <ChevronDown className="size-3.5 shrink-0 text-muted" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>{pair}</DropdownMenuLabel>
              {mode !== "off" && <>
                {displayOptions.map((option) => (
                  <DropdownMenuItem key={option.value} className="h-10" aria-current={display === option.value}
                    onSelect={() => useAppearance.getState().set({ display: option.value })}>
                    <Check className={cn(display !== option.value && "invisible")} />{option.label}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
              </>}
              <DropdownMenuItem className="h-10" onSelect={() => openSettings("language")}>
                <Languages />{t("语言设置", "Language settings")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <InterpretButton />
          <IconButton
            label={
              lastNote?.status === "pending"
                ? t("正在小结…", "Summarizing…")
                : unsummarized
                  ? t(`把最近 ${unsummarized} 句写成小结`, `Summarize the last ${enCount(unsummarized, "line")}`)
                  : t("没有新内容可小结", "Nothing new to summarize")
            }
            disabled={!unsummarized || lastNote?.status === "pending"}
            onClick={() => void summarizeNow()}
          >
            <ListChecks />
          </IconButton>
          {/* Nothing is translated: there is only the original to show. */}
          {mode !== "off" && <Segmented
            size="sm"
            className="mx-1 hidden two:inline-flex"
            label={t("字幕显示", "Caption display")}
            value={display}
            onChange={(v) => useAppearance.getState().set({ display: v })}
            options={displayOptions}
          />}
          <CaptionSize />
          {toggleFocus && (
            <IconButton label={captionFocus ? t("退出字幕专注", "Exit caption focus") : t("专注字幕", "Focus on captions")}
              aria-pressed={!!captionFocus} onClick={toggleFocus}
              className={cn("size-9", captionFocus && "bg-brand/10 text-brand")}>
              {captionFocus ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          )}
        </div>
       </div>
       {listening && <CaptureNotice />}
       {listening && config?.speechPipeline && <SpeechTiming />}
      </header>
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          onWheel={markReadingIntent}
          onTouchMove={markReadingIntent}
          onKeyDown={markReadingIntent}
          onPointerDown={(e) => { if (e.target === e.currentTarget) markReadingIntent(); }}
          className="h-full overflow-y-auto overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]"
        >
          <div ref={listRef} className={cn("mx-auto w-full max-w-[900px] px-4 pt-1 md:px-8", empty ? "flex min-h-full items-center justify-center" : "pb-3 two:pb-8")}>
            {empty ? (
              <EmptyTranscript listening={listening} />
            ) : (
              <ol className="flex flex-col">
                {rows.map((row) =>
                  row.kind === "speech" ? (
                    <UtteranceRow
                      key={row.u.id}
                      u={row.u}
                      follows={row.follows}
                      previousSpeakerRef={row.previousSpeakerRef}
                      display={display}
                      bilingual={mode === "full"}
                    />
                  ) : row.kind === "screen" ? (
                    <ScreenMarker key={row.s.id} s={row.s} shown={row.shown} fresh={fresh(row.s.readyAt ?? row.at)} />
                  ) : (
                    <NoteRow key={row.c.id} c={row.c} fresh={fresh(row.c.to)} />
                  ),
                )}
                {interim && <InterimCaption display={display} bilingual={mode === "full"} />}
              </ol>
            )}
          </div>
        </div>
        {behind && (
          <Button
            size="xs"
            variant="outline"
            className="enter-pop absolute bottom-4 left-1/2 h-8 -translate-x-1/2 rounded-full bg-elevated px-3 shadow-elev-2"
            onClick={jumpToLatest}
          >
            <ArrowDown />
            {t("回到最新", "Jump to latest")}
          </Button>
        )}
      </div>
      <Composer source={source} />
    </section>
  );
}

// Browser and legacy recognizers update this single draft on every word.
// Their deltas should not rebuild the timeline of earlier sentences.
function InterimCaption({ display, bilingual }: { display: DisplayMode; bilingual: boolean }) {
  const { tr: t } = useTr();
  const interim = useGlossStore((s) => s.cloudDraft || s.interim);
  const interimZh = useGlossStore((s) => s.cloudDraft ? s.cloudDraftZh : s.interimZh);
  return (
    <li className="-mx-3 mt-2 rounded-xl px-3 pt-2 pb-1.5 [overflow-wrap:anywhere]" aria-live="polite">
      <p className="flex h-6 items-center gap-1.5 text-[13px] font-medium text-rec">
        <span className="live-dot size-[7px] rounded-full bg-rec" />
        {t("正在听", "Listening")}
      </p>
      {(display !== "target" || !interimZh) && (
        <p data-asr-draft="" className={cn(captionCaret, "text-muted", display === "both" && bilingual ? "caption-source" : "caption-solo")}>{interim}</p>
      )}
      {display !== "source" && interimZh ? <p className="caption-target mt-0.5 text-fg/70">{interimZh}</p> : null}
    </li>
  );
}

/** Headphone interpretation: each translation of the other side, read aloud. */
function InterpretButton() {
  const { tr: t } = useTr();
  const on = useInterpreter((s) => s.on);
  const speaking = useInterpreter((s) => s.speaking);
  const target = useGlossStore(s => s.config?.targetLang ?? "zh");
  useEffect(() => {
    if (naturalVoiceCapable && /^(zh|zh-CN|zh-Hans)$/i.test(target)) void refreshLocalVoice();
  }, [target]);
  if (!naturalVoiceCapable && !window.speechSynthesis) return null;
  const openVoices = () => openSettings("interpreter");
  return (
    <div role="group" aria-label={t("译文朗读", "Translation audio")} className="flex items-center">
    <IconButton
      label={
        on
          ? t("关闭同传朗读", "Turn off spoken translation")
          : t("同传朗读：在耳机里读出对方的译文", "Spoken translation: read the other side's translations into your headphones")
      }
      aria-pressed={on}
      className={cn(on && "bg-live/10 text-live hover:bg-live/15 hover:text-live")}
      onClick={() => {
        const prefs = useInterpreter.getState();
        if (prefs.on) return prefs.set({ on: false });
        unlockInterpreterAudio();
        if (interpretationBlocked(target, prefs.voice)) {
          openVoices();
          return;
        }
        warmInterpreterVoice(target, prefs.voice);
        prefs.set({ on: true });
        toast.message(t("同传朗读已打开，请戴耳机听译文。", "Spoken translation is on. Wear headphones to listen."));
      }}
    >
      {on && speaking ? <AudioLines className="animate-pulse" /> : <Headphones />}
    </IconButton>
    <IconButton size="icon-xs" className="w-6" label={t("选择同传音色", "Choose interpretation voice")} onClick={openVoices}>
      <ChevronDown />
    </IconButton>
    </div>
  );
}

/** A line the recognition missed, typed in. Always there, and quieter than the question box. */
function Composer({ source }: { source: string }) {
  const { submitTyped } = useActions();
  const { lang, tr: t } = useTr();
  const [draft, setDraft] = useState("");
  const id = useId();
  return (
    <form
      className="shrink-0 overflow-hidden border-t border-line px-2 py-1.5 [scrollbar-gutter:stable] md:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        const text = draft.trim();
        if (!text) return;
        submitTyped(text);
        setDraft("");
      }}
    >
     <div className="mx-auto flex w-full max-w-[852px] items-center gap-1.5">
      <label className="sr-only" htmlFor={id}>
        {t("补录一句会议原文", "Type a line said in the meeting")}
      </label>
      <input
        id={id}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
        title={t(
          `输入一句${langLabel(source, lang)}原文，会翻译，是问题的话也会作答`,
          `Type a line in ${langLabel(source, lang)}; it is translated, and answered if it is a question`,
        )}
        placeholder={t("补一句会上的原话…", "Add a line said in the meeting…")}
        className="h-8 min-w-0 flex-1 rounded-lg bg-transparent px-2.5 text-[15px] text-fg outline-none transition-colors placeholder:text-faint hover:bg-surface-2/60 focus-visible:bg-surface-2/60"
      />
      <Button
        type="submit"
        size="icon-sm"
        variant="ghost"
        className={cn(draft.trim() && "text-brand hover:text-brand")}
        aria-label={t("添加", "Add")}
        disabled={!draft.trim()}
      >
        <ArrowUp />
      </Button>
     </div>
    </form>
  );
}

function EmptyTranscript({ listening }: { listening: boolean }) {
  const { tr: t } = useTr();
  const starting = useGlossStore((s) => s.starting);
  const interrupted = useGlossStore((s) =>
    Object.values(s.speechNotices).some(notice => notice && !notice.recovered));
  if (starting && !listening)
    return (
      <div className="flex items-center justify-center py-4 text-[15px] text-muted">
        <span className="shimmer-text">{t("正在连接麦克风和识别服务", "Connecting the microphone and recognition")}</span>
      </div>
    );
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-4 text-center">
      <p className="flex items-center gap-2 text-[15px] font-medium text-fg">
        {listening && !interrupted && <span className="live-dot size-2 rounded-full bg-rec" />}
        {listening && interrupted ? t("等待听写恢复", "Waiting for transcription")
          : listening ? t("正在听", "Listening") : t("还没有内容", "Nothing yet")}
      </p>
      <p className="max-w-sm text-[15px] leading-relaxed text-muted">
        {listening && interrupted
          ? t("收音仍在继续。请留意上方提示。", "Audio capture continues. Check the notice above.")
          : listening
          ? t("识别出的内容会显示在这里。", "Recognized speech will appear here.")
          : t("点右上角「开始」。", "Click Start in the toolbar.")}
      </p>
    </div>
  );
}

/** A running note between the sentences: the gist of the last few minutes. */
const NoteRow = memo(function NoteRow({ c, fresh }: { c: Checkpoint; fresh: boolean }) {
  const { tr: t, lang } = useTr();
  const speakers = useGlossStore(s => s.speakers);
  const pending = c.status === "pending";
  return (
    <li className={cn("my-3 rounded-xl bg-bg px-4 py-3", fresh && "arrive")}>
      <p className="flex items-center gap-1.5 text-[12px] text-muted">
        <ListChecks className="size-3.5" />
        <span className="font-medium">{t(`小结 ${c.n}`, `Notes ${c.n}`)}</span>
        <span className="font-mono text-faint tabular-nums">
          {formatClock(c.from).slice(0, 5)}–{formatClock(c.to).slice(0, 5)}
        </span>
        {c.usage?.cost ? (
          <span className="ml-auto font-mono text-[12px] text-faint">{formatCost(c.usage.cost)}</span>
        ) : null}
      </p>
      {c.title ? (
        <p className="mt-1 text-[15px] font-semibold tracking-[-0.01em]">{speakerText(c.title, speakers, lang)}</p>
      ) : (
        pending && <p className="shimmer-text mt-1 text-[15px]">{t("正在小结最近的讨论", "Summarizing the recent discussion")}</p>
      )}
      {c.points.length > 0 && (
        <ul className="mt-1.5 grid gap-1 text-[15px] leading-6 text-fg/85">
          {c.points.map((p, i) => (
            <li key={i} className="flex gap-2">
              <span className="mt-[9px] size-1 shrink-0 rounded-full bg-faint" />
              <span className={cn(/^✓/.test(p) && "text-live", /^→/.test(p) && "text-warn")}>{speakerText(p, speakers, lang)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
});

const ScreenMarker = memo(function ScreenMarker({
  s,
  shown,
  fresh,
}: {
  s: ScreenCard;
  shown: ScreenCard;
  fresh: boolean;
}) {
  const { tr: t } = useTr();
  const thumb = useThumb(shown);
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState(false);
  return (
    <li data-screen-marker={s.id} className={cn("py-2.5", fresh && "arrive")}>
     <div className="flex items-center gap-3">
      <span className="h-px flex-1 bg-line" />
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group inline-flex h-8 max-w-[80%] items-center gap-2 rounded-full pr-3 pl-1.5 text-[13px] text-screen transition-colors hover:bg-screen/8"
        // A long title is cut to one line here; the whole of it on hover.
        title={shown.title ? t(`画面 ${s.n} · ${shown.title}`, `Screen ${s.n} · ${shown.title}`) : undefined}
      >
        {thumb ? (
          <img src={thumb} alt="" className="h-5 w-9 shrink-0 rounded-[4px] object-cover shadow-[0_0_0_1px_var(--line)]" />
        ) : (
          <MonitorPlay className="ml-1 size-3.5 shrink-0" />
        )}
        <span className="truncate">
          <span className="font-medium">{t(`画面 ${s.n}`, `Screen ${s.n}`)}</span>
          {s.repeatOf ? t(`（回到画面 ${shown.n}）`, ` (back to ${shown.n})`) : ""}
          <span className="text-muted group-hover:text-fg"> · {shown.title}</span>
        </span>
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-300", open && "rotate-90")} />
      </button>
      <span className="h-px flex-1 bg-line" />
     </div>
      {/* The same card as "this page", opened where the screen was shown. */}
      <div className="disclosure" data-open={open} inert={!open}>
        <div className="min-w-0">
          <div className="mt-2 flex gap-3 rounded-xl bg-bg px-3.5 py-3 max-sm:flex-col">
            <button
              type="button"
              onClick={() => setViewing(true)}
              aria-label={t(`查看画面 ${shown.n} 大图`, `View screen ${shown.n} larger`)}
              className="h-[63px] w-28 shrink-0 overflow-hidden rounded-md bg-surface-2 shadow-[0_0_0_1px_var(--line)]"
            >
              {thumb && <img src={thumb} alt="" loading="lazy" className="size-full object-cover" />}
            </button>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 text-[12px] text-faint">
                <span className="min-w-0 truncate text-[15px] font-semibold text-fg" title={shown.title}>
                  {shown.title}
                </span>
                <RouteTag card={shown} />
              </p>
              {shown.summary && <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">{shown.summary}</p>}
              <ScreenFacts card={shown} className="mt-2" />
            </div>
          </div>
        </div>
      </div>
      {viewing && <ImageViewer card={shown} onClose={() => setViewing(false)} />}
    </li>
  );
});

const UtteranceRow = memo(function UtteranceRow({
  u,
  follows,
  previousSpeakerRef,
  display,
  bilingual,
}: {
  u: Utterance;
  follows: boolean;
  previousSpeakerRef?: SpeakerRef | null;
  display: DisplayMode;
  bilingual: boolean;
}) {
  const { answerNow, retryTranslation, translateAnyway } = useActions();
  const { tr: t } = useTr();
  const qaMode = useGlossStore((s) => s.qaMode);
  // In a lecture a reply is what the user could say in class.
  const lecture = useGlossStore((s) => normalizeScene(s.config?.scene) === "lecture");
  const focused = useGlossStore((s) => s.focusUtteranceId === u.id);
  const isDraft = u.captionStatus === "partial" || u.captionStatus === "closed";
  const captionStatus = u.captionStatus ?? "final";
  const target = u.tl ?? "zh";
  // Its translation is part of the next row's, shown there once.
  const joined = !!u.translatedWithNext;
  const invalid =
    !joined &&
    !!u.zh &&
    (isRunawayTranslation(u.translationLead ? u.translationLead + " " + u.en : u.en, u.zh, target) ||
      (u.status === "error" && !!u.error?.includes("模型输出超过长度限制")));
  const incomplete = u.status === "incomplete";
  const translationIssue = invalid
    ? t(invalidTranslationMessage, "The translation ran away and was discarded. Try again.")
    : incomplete
      ? t("译文可能不完整", "Translation may be incomplete")
      : u.status === "error" ? u.error || t("翻译失败", "Translation failed") : null;
  const preview = useTranslationDrafts(s => s[u.id]);
  const liveText = preview?.source === u.en && u.captionStatus !== "partial" &&
    !translationIssue && !u.zh ? preview.text : "";
  const translation = u.zh && !invalid ? u.zh : liveText;
  // A glossed sentence (a language the user follows) has no translation line.
  const hasTarget = !joined && (!!translation || (u.status === "translating" && !u.glossed));
  // Keep the original in translation-only mode while waiting or when a
  // partial result needs the reader to check it against the source.
  const showSource = display !== "target" || (!joined && (!translation || !!translationIssue));
  const showTarget = display !== "source" && hasTarget && (display !== "target" || !!translation);
  // The text should not reflow just because recognition has finalized.
  const expectsTranslation = bilingual && !u.glossed && u.lang !== target;
  const secondary = display === "both" && (showTarget || joined || expectsTranslation);
  const headerOnly = joined && !showSource && !showTarget;
  if (headerOnly && follows) return null;
  const askLabel = qaMode || u.isQuestion
    ? lecture ? t("生成课堂回答", "Draft class answer") : t("生成回复", "Draft a reply")
    : t("就这句提问", "Ask about this");
  const translateLabel = t("翻译这句", "Translate");
  // Hovering a sentence must not insert a new line into a moving transcript.
  const timing = u.firstTokenMs === undefined ? undefined : [
    u.model,
    u.cached ? t("已缓存", "Cached") : t("首字", "First token") + " " + (u.firstTokenMs / 1000).toFixed(2) + "s",
    u.totalMs !== undefined && !u.cached && t("完整", "Total") + " " + (u.totalMs / 1000).toFixed(2) + "s",
    u.usage?.cost ? formatCost(u.usage.cost) : undefined,
  ].filter(Boolean).join(" · ");
  const action = (
    <span className="ml-auto flex items-center gap-0.5">
      {u.glossed && !translation && u.status !== "translating" && (
        <button
          type="button"
          aria-label={translateLabel}
          title={translateLabel}
          onClick={() => translateAnyway(u.id)}
          className={cn("inline-flex h-8 items-center justify-center gap-1 rounded-md px-2 text-[13px] whitespace-nowrap text-muted [@media(hover:hover)]:opacity-0 transition-[opacity,background-color,color] group-hover:opacity-100 hover:bg-surface-2 hover:text-fg focus-visible:opacity-100",
            follows ? "w-8" : "-my-1")}
        >
          <Languages className="size-4" />
          {!follows && <span className="hidden two:inline">{translateLabel}</span>}
        </button>
      )}
      <button
        type="button"
        data-action="ask-about-line"
        aria-label={askLabel}
        title={askLabel}
        onClick={() => answerNow(u.id)}
        className={cn(
          "inline-flex h-8 items-center justify-center gap-1 rounded-md px-2 text-[13px] whitespace-nowrap transition-[opacity,background-color,color] focus-visible:opacity-100",
          follows ? "w-8" : "-my-1",
          u.isQuestion && !u.answered
            ? "font-medium text-brand hover:bg-brand/10"
            : "text-muted [@media(hover:hover)]:opacity-0 group-hover:opacity-100 hover:bg-surface-2 hover:text-fg",
        )}
      >
        <MessageSquareQuote className="size-4" />
        {!follows && <span className="hidden two:inline">{askLabel}</span>}
      </button>
    </span>
  );
  return (
    <li
      data-utterance={u.id}
      data-caption-status={captionStatus}
      data-focused={focused || undefined}
      title={timing}
      className={cn(
        "group relative -mx-3 flow-root rounded-xl px-3 [overflow-wrap:anywhere] transition-colors duration-200",
        follows ? "py-1" : headerOnly ? "mt-2 pt-2 pb-0" : "mt-2 pt-2 pb-1.5",
        u.isQuestion && "bg-warn/[0.05]",
        u.addressed && "bg-brand/[0.06]",
        !u.isQuestion && !u.addressed && "hover:bg-surface-2/50",
        focused && "focus-wash",
      )}
    >
      {follows ? (
        <div className="float-right ml-2 flex">{action}</div>
      ) : (
        // Wraps on narrow windows, so the reply button moves down a line instead of breaking.
        <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
          <SpeakerChip u={u} previousSpeakerRef={previousSpeakerRef} />
          <time className="font-mono text-faint tabular-nums" dateTime={new Date(u.at).toISOString()}>
            {formatClock(u.at)}
          </time>
          {isDraft && (
            <span data-caption-draft className="rounded-full bg-surface-2 px-1.5 py-px text-[12px] font-medium whitespace-nowrap text-faint">
              {u.captionStatus === "partial" ? t("识别中", "Live") : t("待校对", "Revising")}
            </span>
          )}
          {u.addressed && (
            <span className="rounded-full bg-brand/12 px-1.5 py-px text-[12px] font-medium whitespace-nowrap text-brand">
              {t("叫到你", "To you")}
            </span>
          )}
          {u.isQuestion && (
            <span className="rounded-full bg-warn/12 px-1.5 py-px text-[12px] font-medium whitespace-nowrap text-warn">
              {t("问题", "Question")}
            </span>
          )}
          {u.answered && <span className="text-faint">{t("已回答", "Answered")}</span>}
          {action}
        </div>
      )}
      {showSource && (
        <p
          lang={u.lang && u.lang !== "auto" ? u.lang : undefined}
          className={cn(
            secondary ? "caption-source" : "caption-solo",
            isDraft || secondary ? "text-muted" : "text-fg",
            u.captionStatus === "partial" && captionCaret,
            !!u.notes?.length && "leading-[2.05]",
          )}
        >
          <TermText text={u.en} notes={u.notes} />
        </p>
      )}
      {showTarget &&
        (translation ? (
          <p lang={target} className={cn("caption-target mt-0.5", isDraft || liveText || translationIssue ? "text-fg/75" : "text-fg", (u.status === "translating" || liveText) && captionCaret)}>
            {translation}
          </p>
        ) : (
          <p className="caption-target shimmer-text mt-0.5">{t("正在翻译", "Translating")}</p>
        ))}
      {!joined && translationIssue && (
        <div className="mt-1 flex items-center gap-2">
          <p className={cn("text-[13px]", incomplete && !invalid ? "text-warn" : "text-danger")}>
            {translationIssue}
          </p>
          <Button size="xs" variant="ghost" onClick={() => retryTranslation(u.id)}>
            <RotateCcw />
            {t("重新翻译", "Retry")}
          </Button>
        </div>
      )}
    </li>
  );
});
