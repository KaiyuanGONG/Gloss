import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  AudioLines,
  ChevronDown,
  ChevronRight,
  Headphones,
  Languages,
  ListChecks,
  MessageSquareQuote,
  MonitorPlay,
  RotateCcw,
  ArrowUp,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { speakerText } from "@/lib/minutes.mjs";
import { useTr } from "@/lib/i18n";
import { langLabel } from "@/lib/languages.mjs";
import { normalizeScene } from "@/lib/scenes.mjs";
import type { SpeakerRef } from "@/lib/speech/contracts.ts";
import { formatSpeakerDisplay } from "@/lib/speech/speaker-cluster.mjs";
import {
  describedScreen,
  openSettings,
  showScreens,
  useGlossStore,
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
        className="h-7 w-8 rounded-[7px]"
        disabled={at === 0}
        onClick={() => step(-1)}
      >
        <span className="text-[12px] font-semibold">A</span>
      </IconButton>
      <IconButton
        label={t("字幕大一号", "Larger captions")}
        size="icon-xs"
        className="h-7 w-8 rounded-[7px]"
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

export function TranscriptPanel() {
  const { summarizeNow } = useActions();
  const { lang, tr: t } = useTr();
  const utterances = useGlossStore((s) => s.utterances);
  const screens = useGlossStore((s) => s.screens);
  const checkpoints = useGlossStore((s) => s.checkpoints);
  const interim = useGlossStore((s) => s.cloudDraft || s.interim);
  const interimZh = useGlossStore((s) => s.cloudDraft ? s.cloudDraftZh : s.interimZh);
  const listening = useGlossStore((s) => s.listening);
  const config = useGlossStore((s) => s.config);
  const display = useAppearance((s) => s.display);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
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
  const unsummarized = utterances.filter((u) => u.at > (lastNote?.to ?? -Infinity)).length;

  // Stays at the newest line while the list grows (rows open their space
  // over a few frames), unless the user has scrolled up to read.
  useLayoutEffect(() => {
    const list = listRef.current,
      scroller = scrollerRef.current;
    if (!list || !scroller) return;
    const follow = () => {
      if (stick.current) scroller.scrollTop = scroller.scrollHeight;
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!stick.current) setBehind(true);
  }, [rows.length]);

  // Jump to a sentence (from an action item or a citation); it glows briefly.
  const focusId = useGlossStore((s) => s.focusUtteranceId);
  useEffect(() => {
    if (!focusId) return;
    stick.current = false;
    const el = scrollerRef.current?.querySelector(`[data-utterance="${focusId}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    const timer = setTimeout(() => useGlossStore.setState({ focusUtteranceId: null }), 2400);
    return () => clearTimeout(timer);
  }, [focusId]);

  function handleScroll() {
    const el = scrollerRef.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (stick.current) setBehind(false);
  }
  function jumpToLatest() {
    stick.current = true;
    setBehind(false);
    scrollerRef.current?.scrollTo({ top: scrollerRef.current.scrollHeight, behavior: "smooth" });
  }

  const source = config?.meetingLang ?? "en",
    target = config?.targetLang ?? "zh";
  const mode = source === target ? "off" : (config?.translateMode ?? "full");
  const empty = rows.length === 0 && !interim;

  return (
    <section data-tour="transcript" className="flex h-full min-h-0 flex-col bg-surface" aria-label={t("实时转写", "Live transcript")}>
      {/* The same gutter as the list below keeps the two in line at any width. */}
      <header className="shrink-0 overflow-hidden px-4 [scrollbar-gutter:stable] md:px-8">
       <div className="mx-auto flex h-11 w-full max-w-[836px] items-center gap-2">
        {/* Too narrow for the languages: they wrap out of sight instead of being cut short. */}
        <div className="flex h-11 min-w-0 flex-1 flex-wrap content-start gap-x-2 overflow-hidden">
          <h2 className="text-[15px] leading-[44px] font-semibold">{t("转写", "Transcript")}</h2>
          <span className="text-[13px] leading-[44px] whitespace-nowrap text-faint">
            {langLabel(source, lang)}
            {mode === "full" && ` → ${langLabel(target, lang)}`}
            {mode === "gloss" && ` · ${t("只标难词", "hard words glossed")}`}
          </span>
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
            className="mx-1 hidden sm:inline-flex"
            label={t("字幕显示", "Caption display")}
            value={display}
            onChange={(v) => useAppearance.getState().set({ display: v })}
            options={[
              { value: "both", label: t("双语", "Both") },
              { value: "target", label: t("译文", "Translation") },
              { value: "source", label: t("原文", "Original") },
            ]}
          />}
          <CaptionSize />
        </div>
       </div>
      </header>
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto [scrollbar-gutter:stable]"
        >
          <div ref={listRef} className="mx-auto w-full max-w-[900px] px-4 pt-1 pb-8 md:px-8">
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
                      fresh={fresh(row.at)}
                    />
                  ) : row.kind === "screen" ? (
                    <ScreenMarker key={row.s.id} s={row.s} shown={row.shown} fresh={fresh(row.s.readyAt ?? row.at)} />
                  ) : (
                    <NoteRow key={row.c.id} c={row.c} fresh={fresh(row.c.to)} />
                  ),
                )}
                {interim ? (
                  <li className="arrive -mx-3 mt-3 rounded-xl px-3 py-2" aria-live="polite">
                    <p className="flex h-6 items-center gap-1.5 text-[13px] font-medium text-rec">
                      <span className="live-dot size-[7px] rounded-full bg-rec" />
                      {t("正在听", "Listening")}
                    </p>
                    <p data-asr-draft="" className="caption-source caret text-muted">{interim}</p>
                    {interimZh ? <p className="caption-target mt-0.5 text-fg/70">{interimZh}</p> : null}
                  </li>
                ) : null}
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
  if (starting && !listening)
    return (
      <div className="flex min-h-[calc(50vh/var(--ui-zoom,1))] items-center justify-center text-[15px] text-muted">
        <span className="shimmer-text">{t("正在连接麦克风和识别服务", "Connecting the microphone and recognition")}</span>
      </div>
    );
  return (
    <div className="flex min-h-[calc(50vh/var(--ui-zoom,1))] flex-col items-center justify-center gap-2 px-6 text-center">
      <p className="flex items-center gap-2 text-[15px] font-medium text-fg">
        {listening && <span className="live-dot size-2 rounded-full bg-rec" />}
        {listening ? t("正在听", "Listening") : t("还没有内容", "Nothing yet")}
      </p>
      <p className="max-w-sm text-[15px] leading-relaxed text-muted">
        {listening
          ? t(
              "有人说话后，几秒内这里会出现原文和译文。问句会被标出来，可以一键生成回复。",
              "Within seconds of someone speaking, the original and its translation appear here. Questions are marked so you can draft a reply in one click.",
            )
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
      <div className="disclosure" data-open={open}>
        <div>
          <div className="mt-2 flex gap-3 rounded-xl bg-bg px-3.5 py-3">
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
  fresh,
}: {
  u: Utterance;
  follows: boolean;
  previousSpeakerRef?: SpeakerRef | null;
  display: DisplayMode;
  fresh: boolean;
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
  const translation = u.zh && !invalid ? u.zh : "";
  // A glossed sentence (a language the user follows) has no translation line.
  const hasTarget = !joined && (!!translation || (u.status === "translating" && !u.glossed));
  const showSource = display !== "target" || (!hasTarget && !joined);
  const showTarget = display !== "source" && hasTarget;
  const headerOnly = joined && !showSource && !showTarget;
  if (headerOnly && follows) return null;
  const action = (
    <span className="ml-auto flex items-center gap-0.5">
      {u.glossed && !translation && u.status !== "translating" && (
        <button
          type="button"
          onClick={() => translateAnyway(u.id)}
          className="-my-1 inline-flex h-8 items-center gap-1 rounded-md px-2 text-[13px] whitespace-nowrap text-muted [@media(hover:hover)]:opacity-0 transition-[opacity,background-color,color] group-hover:opacity-100 hover:bg-surface-2 hover:text-fg focus-visible:opacity-100"
        >
          <Languages className="size-3.5" />
          {t("翻译这句", "Translate")}
        </button>
      )}
      <button
        type="button"
        onClick={() => answerNow(u.id)}
        className={cn(
          "-my-1 inline-flex h-8 items-center gap-1 rounded-md px-2 text-[13px] whitespace-nowrap transition-[opacity,background-color,color] focus-visible:opacity-100",
          u.isQuestion && !u.answered
            ? "font-medium text-brand hover:bg-brand/10"
            : "text-muted [@media(hover:hover)]:opacity-0 group-hover:opacity-100 hover:bg-surface-2 hover:text-fg",
        )}
      >
        <MessageSquareQuote className="size-3.5" />
        {qaMode || u.isQuestion
          ? lecture
            ? t("生成课堂回答", "Draft class answer")
            : t("生成回复", "Draft a reply")
          : t("就这句提问", "Ask about this")}
      </button>
    </span>
  );
  return (
    <li
      data-utterance={u.id}
      data-caption-status={captionStatus}
      data-focused={focused || undefined}
      className={cn(
        "group relative -mx-3 rounded-xl px-3 transition-colors duration-200",
        fresh && "arrive",
        follows ? "py-1" : headerOnly ? "mt-2 pt-2 pb-0" : "mt-2 pt-2 pb-1.5",
        u.isQuestion && "bg-warn/[0.05]",
        u.addressed && "bg-brand/[0.06]",
        !u.isQuestion && !u.addressed && "hover:bg-surface-2/50",
        focused && "focus-wash",
      )}
    >
      {follows ? (
        <div className="absolute top-1 right-3 flex">{action}</div>
      ) : (
        // Wraps on narrow windows, so the reply button moves down a line instead of breaking.
        <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
          <SpeakerChip u={u} previousSpeakerRef={previousSpeakerRef} />
          <time className="font-mono text-faint tabular-nums" dateTime={new Date(u.at).toISOString()}>
            {formatClock(u.at)}
          </time>
          {isDraft && (
            <span data-caption-draft className="rounded-full bg-surface-2 px-1.5 py-px text-[12px] font-medium whitespace-nowrap text-faint">
              {u.captionStatus === "partial" ? t("识别中", "Live") : t("草稿", "Draft")}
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
            isDraft
              ? "caption-source text-faint"
              : showTarget || (joined && display !== "source")
                ? "caption-source text-muted"
                : "caption-solo text-fg",
            u.captionStatus === "partial" && "caret",
            !!u.notes?.length && "leading-[2.05]",
            follows && "pr-28",
          )}
        >
          <TermText text={u.en} notes={u.notes} />
        </p>
      )}
      {showTarget &&
        (translation ? (
          <p lang={target} className={cn("caption-target mt-0.5", isDraft ? "text-fg/75" : "text-fg", u.status === "translating" && "caret")}>
            {translation}
          </p>
        ) : (
          <p className="shimmer-text mt-0.5 text-[15px]">{t("正在翻译", "Translating")}</p>
        ))}
      {!joined && (u.status === "error" || invalid) && (
        <div className="mt-1 flex items-center gap-2">
          <p className="text-[13px] text-danger">
            {invalid ? t(invalidTranslationMessage, "The translation ran away and was discarded. Try again.") : u.error}
          </p>
          <Button size="xs" variant="ghost" onClick={() => retryTranslation(u.id)}>
            <RotateCcw />
            {t("重新翻译", "Retry")}
          </Button>
        </div>
      )}
      {u.firstTokenMs !== undefined && (
        <p
          title={u.model}
          className="h-0 overflow-hidden font-mono text-[12px] text-faint opacity-0 transition-[height,opacity] duration-200 group-hover:h-4 group-hover:opacity-100"
        >
          {u.cached ? t("已缓存", "Cached") : `${t("首字", "First token")} ${(u.firstTokenMs / 1000).toFixed(2)}s`}
          {u.totalMs !== undefined && !u.cached ? ` · ${t("完整", "Total")} ${(u.totalMs / 1000).toFixed(2)}s` : ""}
          {u.usage?.cost ? ` · ${formatCost(u.usage.cost)}` : ""}
        </p>
      )}
    </li>
  );
});
