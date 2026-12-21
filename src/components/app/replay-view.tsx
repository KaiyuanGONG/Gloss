import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  BellRing,
  BookPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Ellipsis,
  FolderOpen,
  Lightbulb,
  ListChecks,
  LoaderCircle,
  MessageSquareReply,
  MonitorPlay,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AnswerDetail, AnswerFollowups, readAnswer } from "./answer-card";
import { AnswerMarkdown } from "./answer-markdown";
import { ConfirmDialog } from "./confirm-dialog";
import { AudioBar, formatDuration, ListenButton, useReplayAudio } from "./replay-audio";
import { IconButton } from "./icon-button";
import { addScreensToDocuments, exportMeeting, meetingDay, meetingMinutes, showFolder, Sources } from "./library-view";
import { MinutesBody } from "./minutes-dialog";
import { voiceColor, voiceLabel } from "./speaker-chip";
import { useMediaQuery, useWindowWidth } from "@/hooks/use-shortcuts";
import { columnWidths } from "@/lib/columns.mjs";
import { useAppearance } from "@/lib/appearance";
import { archivedMinutesJob, draftArchivedEmail, readMeeting, removeMeetingAudio, streamWithSources, type HistorySource, type SavedAnswer, type SavedLine, type SavedMeeting, type SavedScreen } from "@/lib/history";
import { minutesSceneOf } from "@/lib/meeting-markdown.mjs";
import { displayMinutes, speakerText } from "@/lib/minutes.mjs";
import { useTr } from "@/lib/i18n";
import { langLabel } from "@/lib/languages.mjs";
import { isWebOnly } from "@/lib/platform";
import { nearestIndex, pictureOf, screenAt, screenEvents, timeline } from "@/lib/replay.mjs";
import { showLibrary, showMeeting } from "@/lib/store";
import { cn, formatClock } from "@/lib/utils";
import { enCount } from "@/lib/count.mjs";

/** A question asked now about the meeting being read; it is not saved with it. */
type Asked = { at: number; question: string; raw: string; sources: HistorySource[]; pending: boolean };

/** "This page" for a saved meeting: the screen in effect at the chosen moment. */
function Strip({
  meeting,
  shown,
  onStep,
}: {
  meeting: SavedMeeting;
  shown: SavedScreen | null;
  /** Goes to the screen shown before or after this one. */
  onStep: (by: -1 | 1) => void;
}) {
  const { tr: t } = useTr();
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState(false);
  const picture = pictureOf(meeting, shown);
  const src = picture ? `/api/meetings/${meeting.id}/${picture}` : "";
  const points = shown?.points.length ?? 0;
  const facts = !!shown && (points > 0 || !!shown.ocr);
  return (
    <section
      data-replay-strip
      data-screen={shown?.n ?? ""}
      data-picture={picture ? "true" : "false"}
      aria-label={t("这一页", "This page")}
      className="@container shrink-0 overflow-hidden border-b border-line bg-bg/60 px-4 py-2 [scrollbar-gutter:stable] md:px-8"
    >
      {/* As the meeting's strip: narrow windows get a smaller picture and the buttons on a row of their own. */}
      <div className="mx-auto flex w-full max-w-[836px] flex-wrap items-center gap-x-3 gap-y-1">
        {src ? (
          <button
            type="button"
            onClick={() => setViewing(true)}
            aria-label={t(`查看画面 ${shown!.n} 大图`, `View screen ${shown!.n} larger`)}
            className="h-[45px] w-20 shrink-0 overflow-hidden rounded-md bg-surface-2 shadow-[0_0_0_1px_var(--line)] @md:h-[63px] @md:w-28"
          >
            <img src={src} alt="" className="size-full object-cover" />
          </button>
        ) : (
          <span
            className="flex h-[45px] w-20 shrink-0 items-center justify-center rounded-md bg-surface-2 text-screen shadow-[0_0_0_1px_var(--line)] @md:h-[63px] @md:w-28"
            title={shown ? t("这场会议没有保存截图", "No screenshots were kept for this meeting") : undefined}
          >
            <MonitorPlay className="size-5" />
          </span>
        )}
        <div className="min-w-0 flex-1 basis-[160px]">
          {shown ? (
            <>
              <p className={cn("text-[15px] leading-snug text-fg", !open && "line-clamp-2")}>
                <span className="font-semibold text-screen">{t(`画面 ${shown.n}`, `Screen ${shown.n}`)}</span>
                {shown.title && <span className="font-semibold"> · {shown.title}</span>}
                <span className="ml-2 font-mono text-[12px] text-faint tabular-nums">{formatClock(shown.at)}</span>
              </p>
              {shown.summary && <p className={cn("mt-0.5 text-[13px] leading-[1.45] text-muted", !open && "line-clamp-2")}>{shown.summary}</p>}
            </>
          ) : (
            <>
              <p className="text-[15px] font-semibold text-fg">{t("这时还没有画面", "No screen yet at this point")}</p>
              <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">
                {t("点后面的一句话或一个画面标记，这里会换成当时的画面。", "Click a later line or a screen marker and this shows what was on screen then.")}
              </p>
            </>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {facts && (
            <Button size="sm" variant="ghost" className="px-2" aria-expanded={open} onClick={() => setOpen(!open)}>
              <ChevronRight className={cn("transition-transform duration-300", open && "rotate-90")} />
              {points ? t(`要点 ${points}`, `${points} key point${points > 1 ? "s" : ""}`) : t("文字", "Text")}
            </Button>
          )}
          <IconButton label={t("上一个画面", "Previous screen")} onClick={() => onStep(-1)}>
            <ChevronLeft />
          </IconButton>
          <IconButton label={t("下一个画面", "Next screen")} onClick={() => onStep(1)}>
            <ChevronRight />
          </IconButton>
        </div>
      </div>
      {shown && (
        <div className="disclosure mx-auto w-full max-w-[836px]" data-open={open && facts}>
          <div>
            <div className="grid max-h-[calc(40vh/var(--ui-zoom,1))] gap-2 overflow-y-auto pt-2 pb-1 @md:pl-[124px]">
              {points > 0 && (
                <ul className="grid gap-1 text-[15px] leading-relaxed text-fg/90">
                  {shown.points.map((p, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="mt-[10px] size-1 shrink-0 rounded-full bg-screen/70" />
                      <span>{p}</span>
                    </li>
                  ))}
                </ul>
              )}
              {shown.ocr && (
                <details className="text-[13px] text-faint" open={!points}>
                  <summary className="flex h-8 cursor-pointer items-center hover:text-muted">{t("本机识别出的文字", "Text read on this computer")}</summary>
                  <p className="max-h-40 overflow-y-auto rounded-md bg-surface-2 px-2.5 py-2 font-mono text-[12px] leading-5 whitespace-pre-wrap text-muted">{shown.ocr}</p>
                </details>
              )}
            </div>
          </div>
        </div>
      )}
      <Dialog open={viewing && !!src} onOpenChange={setViewing}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>
              {shown ? t(`画面 ${shown.n} · `, `Screen ${shown.n} · `) : ""}
              {shown?.title || t("画面", "Screen")}
            </DialogTitle>
            <DialogDescription>
              {shown ? formatClock(shown.at) : ""} {shown?.summary}
            </DialogDescription>
          </DialogHeader>
          {src && <img src={src} alt={shown?.title ?? ""} className="max-h-[calc(70dvh/var(--ui-zoom,1))] w-full rounded-xl bg-surface-2 object-contain shadow-[0_0_0_1px_var(--line)]" />}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function Line({
  u,
  i,
  follows,
  selected,
  playing,
  sounding,
  speakers,
  onSelect,
  onListen,
}: {
  u: SavedLine;
  i: number;
  follows: boolean;
  selected: boolean;
  /** The recording is at this line. */
  playing?: boolean;
  /** …and is playing now. */
  sounding?: boolean;
  speakers: SavedMeeting["speakers"];
  onSelect: () => void;
  /** Plays the line in the meeting's recording, when one was kept and it was said while recording. */
  onListen?: () => void;
}) {
  const { tr: t } = useTr();
  const display = useAppearance((s) => s.display);
  // Its translation is part of the next line's, shown there once.
  const joined = !!u.translatedWithNext;
  const showSource = display !== "target" || (!u.zh && !joined);
  const showTarget = display !== "source" && !joined && (!!u.zh || !!u.draftZh);
  const headerOnly = joined && !showSource && !showTarget;
  if (headerOnly && follows) return null;
  const who = u.speaker === "me" || u.spk || u.speaker === "them" ? voiceLabel(u, speakers) : "";
  return (
    <li
      data-replay-line={i}
      data-playing={playing || undefined}
      aria-current={selected || undefined}
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onSelect();
      }}
      className={cn(
        "group relative -mx-3 cursor-pointer rounded-xl px-3 outline-none transition-colors duration-200 focus-visible:shadow-focus",
        follows ? "py-1" : headerOnly ? "mt-2 pt-2 pb-0" : "mt-2 pt-2 pb-1.5",
        follows && onListen && "pr-9",
        u.isQuestion && "bg-warn/[0.05]",
        u.addressed && "bg-brand/[0.06]",
        selected ? "bg-brand/[0.09] shadow-[inset_3px_0_0_0_var(--brand)]" : !u.isQuestion && !u.addressed && "hover:bg-surface-2/50",
        playing && !selected && "bg-live/[0.08] shadow-[inset_3px_0_0_0_var(--live)]",
      )}
    >
      {follows && onListen && (
        <span className="absolute top-1 right-1.5">
          <ListenButton current={playing} sounding={sounding} onListen={onListen} />
        </span>
      )}
      {!follows && (
        <div className="flex min-h-6 items-center gap-2 text-[12px]">
          {who && (
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold" style={u.speaker === "me" ? undefined : { color: voiceColor(u.spk ?? "A") }}>
              {u.spk && <span className="size-[7px] rounded-full bg-current" />}
              <span className={cn(u.speaker === "me" && "text-muted")}>{who}</span>
            </span>
          )}
          <time className="font-mono text-faint tabular-nums" dateTime={new Date(u.at).toISOString()}>
            {formatClock(u.at)}
          </time>
          {u.addressed && <span className="rounded-full bg-brand/12 px-1.5 py-px text-[12px] font-medium text-brand">{t("叫到你", "To you")}</span>}
          {u.isQuestion && <span className="rounded-full bg-warn/12 px-1.5 py-px text-[12px] font-medium text-warn">{t("问题", "Question")}</span>}
          {onListen && <span className="ml-auto"><ListenButton current={playing} sounding={sounding} onListen={onListen} /></span>}
        </div>
      )}
      {showSource && (
        <p lang={u.lang && u.lang !== "auto" ? u.lang : undefined} className={showTarget || (joined && display !== "source") ? "caption-source text-muted" : "caption-solo text-fg"}>
          {u.en}
        </p>
      )}
      {showTarget && (
        <p lang={u.tl ?? "zh"} className="caption-target mt-0.5 text-fg">
          {u.zh || t(`临时译文 · ${u.draftZh}`, `Draft translation · ${u.draftZh}`)}
        </p>
      )}
    </li>
  );
}

function Marker({ screen, back, at, selected, picture, onSelect }: { screen: SavedScreen; back: boolean; at: number; selected: boolean; picture: string; onSelect: () => void }) {
  const { tr: t } = useTr();
  return (
    <li data-replay-marker={screen.n} data-at={at} className="flex items-center gap-3 py-2.5">
      <span className="h-px flex-1 bg-line" />
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onSelect}
        className={cn(
          "group inline-flex h-8 max-w-[80%] items-center gap-2 rounded-full pr-3 pl-1.5 text-[13px] text-screen transition-colors hover:bg-screen/8",
          selected && "bg-screen/12",
        )}
        // A long title is cut to one line here; the whole of it on hover.
        title={screen.title ? t(`画面 ${screen.n} · ${screen.title}`, `Screen ${screen.n} · ${screen.title}`) : undefined}
      >
        {picture ? (
          <img src={picture} alt="" loading="lazy" className="h-5 w-9 shrink-0 rounded-[4px] object-cover shadow-[0_0_0_1px_var(--line)]" />
        ) : (
          <MonitorPlay className="ml-1 size-3.5 shrink-0" />
        )}
        <span className="truncate">
          <span className="font-medium">{back ? t(`回到画面 ${screen.n}`, `Back to screen ${screen.n}`) : t(`画面 ${screen.n}`, `Screen ${screen.n}`)}</span>
          {screen.title && <span className="text-muted group-hover:text-fg"> · {screen.title}</span>}
        </span>
      </button>
      <span className="h-px flex-1 bg-line" />
    </li>
  );
}

function Note({ n, c, speakers }: { n: number; c: SavedMeeting["checkpoints"][number]; speakers: SavedMeeting["speakers"] }) {
  const { tr: t, lang } = useTr();
  return (
    <li className="my-3 rounded-xl bg-bg px-4 py-3">
      <p className="flex items-center gap-1.5 text-[12px] text-muted">
        <ListChecks className="size-3.5" />
        <span className="font-medium">{t(`小结 ${n}`, `Notes ${n}`)}</span>
        <span className="font-mono text-faint tabular-nums">
          {formatClock(c.from).slice(0, 5)}–{formatClock(c.to).slice(0, 5)}
        </span>
      </p>
      {c.title && <p className="mt-1 text-[15px] font-semibold tracking-[-0.01em]">{speakerText(c.title, speakers, lang)}</p>}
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
}

/** Preserve what was asked at the time and link back to its corrected source. */
function Answer({ a, i, nearest, meetingLang, onScreen, onSource, onFollowup }: {
  a: SavedAnswer; i: number; nearest: boolean; meetingLang: string;
  onScreen: (n: number) => void; onSource?: () => void;
  /** Asks a likely follow-up about this saved meeting. */
  onFollowup: (question: string) => void;
}) {
  const { lang, tr: t } = useTr();
  const explain = a.mode === "explain";
  const addressed = a.mode === "addressed";
  const { chineseText, englishReply, detail, followups, format } = readAnswer(a.raw, { explain });
  // As on the live card: a layered answer leads with what to say.
  const replyFirst = !!detail || followups.length > 0 || format === "solve";
  const notes = chineseText && <AnswerMarkdown text={chineseText} className={cn("mt-2.5 text-[15px] leading-[1.65] text-fg/90", !explain && "answer-points")} />;
  const reply = englishReply && (
    <div className="mt-3 rounded-xl bg-brand/[0.06] px-3.5 pt-2.5 pb-3 dark:bg-brand/[0.1]">
      <p className="text-[12px] font-semibold text-brand">
        {t("可以这样说", "You could say")}
        {meetingLang && meetingLang !== "auto" ? <span className="font-normal opacity-75"> · {langLabel(meetingLang, lang)}</span> : ""}
      </p>
      <AnswerMarkdown text={englishReply} className="mt-1 text-[17px] leading-[1.6] tracking-[-0.01em] text-fg" />
    </div>
  );
  const kind = addressed
    ? { icon: BellRing, label: t("叫到你了", "You were addressed"), tone: "text-warn" }
    : explain
      ? { icon: Lightbulb, label: t("帮我理解", "Help me follow"), tone: "text-muted" }
      : { icon: MessageSquareReply, label: t("帮我回答", "Help me reply"), tone: "text-brand" };
  return (
    <article
      data-replay-answer={i}
      data-nearest={nearest || undefined}
      className={cn("rounded-2xl bg-surface px-4 pt-3.5 pb-3 transition-shadow duration-300", nearest ? "shadow-[0_0_0_2px_var(--brand)]" : "shadow-elev-1")}
    >
      <header className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <span className={cn("inline-flex items-center gap-1 font-semibold", kind.tone)}>
          <kind.icon className="size-3.5" />
          {kind.label}
        </span>
        {a.deep && <span className="rounded-full bg-surface-2 px-1.5 py-px text-[12px] font-medium text-muted">{t("深度", "Deep")}</span>}
        {(a.truncated || a.incomplete) && <span className="text-[12px] text-warn">{t("回答未完", "Partial answer")}</span>}
        {a.screenN ? (
          <button
            type="button"
            onClick={() => onScreen(a.screenN!)}
            className="-my-1 inline-flex h-8 items-center rounded-full bg-screen/10 px-2.5 text-[12px] font-medium text-screen transition-colors hover:bg-screen/15"
          >
            {t(`画面 ${a.screenN}`, `Screen ${a.screenN}`)}{a.screenLabel ? ` · ${a.screenLabel}` : ""}
          </button>
        ) : null}
        <span className="text-faint tabular-nums">{formatClock(a.at).slice(0, 5)}</span>
      </header>
      <p className="mt-1.5 text-[15px] leading-snug font-semibold tracking-[-0.01em] break-words">{a.question}</p>
      {a.sourceRevised && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-warn">
          {t("原句已修订", "Source revised")}
          {onSource && <Button size="xs" variant="ghost" className="h-8 text-brand" onClick={onSource}>
            {t("查看修订后的原文", "View revised text")}
          </Button>}
        </div>
      )}
      {replyFirst ? <>{reply}{notes}</> : <>{notes}{reply}</>}
      {detail && <AnswerDetail detail={detail} raw={a.raw} />}
      {!a.sourceRevised && <AnswerFollowups followups={followups} onAsk={onFollowup} />}
    </article>
  );
}

/**
 * A saved meeting, read again: the same two columns as during the meeting,
 * with nothing live in them. Clicking a line or a screen marker shows the
 * screen that was up then and the answer closest to it.
 */
export function ReplayView({ id, at, kind }: { id: string; at?: number; kind?: string }) {
  const { lang, tr: t } = useTr();
  const two = useMediaQuery("(min-width: 860px)");
  const rightWidth = useAppearance((s) => s.rightWidth);
  const width = useWindowWidth();
  const display = useAppearance((s) => s.display);
  const [meeting, setMeeting] = useState<SavedMeeting | null>(null);
  const [minutesState, setMinutesState] = useState<"idle" | "pending" | "ready" | "error">("idle");
  const [minutesError, setMinutesError] = useState("");
  const [failureReason, setFailureReason] = useState<string>();
  const [pollVersion, setPollVersion] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const job = await archivedMinutesJob(id, false, abort.signal);
        if (abort.signal.aborted) return;
        setMinutesState(job.state);
        setFailureReason(job.reason);
        if (job.state === "pending") timer = setTimeout(check, 900);
        if (job.state === "ready") {
          const updated = await readMeeting(id);
          if (!abort.signal.aborted) setMeeting(updated);
        }
      } catch (error) {
        if (!abort.signal.aborted) setMinutesError(error instanceof Error ? error.message : String(error));
      }
    }
    setMinutesError("");
    void check();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [id, pollVersion]);
  async function generateMinutes() {
    setMinutesError("");
    setFailureReason(undefined);
    setMinutesState("pending");
    try {
      await archivedMinutesJob(id, true);
      setPollVersion(n => n + 1);
    } catch (error) {
      setMinutesState("error");
      setMinutesError(error instanceof Error ? error.message : String(error));
    }
  }
  const [error, setError] = useState("");
  /** The chosen moment, and the row it was chosen on. */
  const [moment, setMoment] = useState<{ at: number; key: string } | null>(null);
  const [tab, setTab] = useState("answers");
  const [sheet, setSheet] = useState(false);
  const [asked, setAsked] = useState<Asked[]>([]);
  const [draft, setDraft] = useState("");
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    let active = true;
    readMeeting(id)
      .then((m) => {
        if (!active) return;
        setMeeting(m);
        if (!m.answers.length) setTab("minutes");
        // Opened from a search result: at that screen when it was one (or when
        // there is no transcript), else at the sentence closest to that moment.
        if (at === undefined) return;
        const screens = screenEvents(m);
        if ((kind === "screen" || !m.utterances.length) && screens.length) {
          const hit = screens.find((e) => e.at === at) ?? screens[nearestIndex(screens, at)];
          setMoment({ at: hit.at, key: `screen-${hit.at}` });
          requestAnimationFrame(() => left.current?.querySelector(`[data-at="${hit.at}"]`)?.scrollIntoView({ block: "center" }));
          return;
        }
        if (!m.utterances.length) return;
        const i = nearestIndex(m.utterances, at);
        setMoment({ at: m.utterances[i].at, key: `line-${i}` });
        requestAnimationFrame(() => left.current?.querySelector(`[data-replay-line="${i}"]`)?.scrollIntoView({ block: "center" }));
      })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : t("读取失败", "Could not open it")); });
    return () => { active = false; };
  }, [id]);

  const failureText = {
    interrupted: t("上次整理已中断，会议记录仍在。可以重新生成。", "Minutes generation was interrupted. The saved meeting is available to retry."),
    length: t("模型达到长度上限。切换到支持更长输入和输出的纪要模型后重试。", "The model hit its length limit. Select a minutes model with a longer context and output limit, then retry."),
    quota: t("模型服务的额度不足。检查服务余额或邀请额度后重试。", "The service has insufficient allowance. Check your balance or invitation allowance, then retry."),
    access: t("纪要模型无法访问。请检查 AI 服务中的模型和邀请码或密钥。", "The minutes model is unavailable. Check your AI service, invitation or key."),
    network: t("模型连接失败或超时。网络恢复后可以重试。", "The model connection failed or timed out. Retry when the connection is available."),
    rate: t("模型正在限流，请稍后重试。", "The model is rate limiting requests. Retry in a moment."),
    storage: t("写入纪要失败。检查会议库文件夹权限和磁盘空间后重试。", "Minutes could not be written. Check the library folder permissions and free space, then retry."),
    model: t("模型未生成可用纪要。可重试或更换纪要模型。", "The model did not produce usable minutes. Retry or select another minutes model."),
  };
  const jobError = failureText[failureReason as keyof typeof failureText] || failureText.model;
  const rows = useMemo(() => (meeting ? timeline(meeting) : []), [meeting]);
  const events = useMemo(() => (meeting ? screenEvents(meeting) : []), [meeting]);
  // Answers in the order they were given, as the meeting is read from the top.
  const answers = useMemo(() => (meeting ? [...meeting.answers].sort((a, b) => a.at - b.at) : []), [meeting]);
  const sourceLines = useMemo(() => new Map(meeting?.utterances.map((u, i) => [u.id, i])), [meeting]);
  // The meeting's recording, when one was kept: the bar under the transcript and "listen" on each line.
  const recording = useReplayAudio(meeting);
  const [dropAudio, setDropAudio] = useState(false);
  // While it plays, the line being heard stays in view.
  useEffect(() => {
    if (!recording.playing || recording.active < 0) return;
    left.current?.querySelector(`[data-replay-line="${recording.active}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [recording.active, recording.playing]);
  const shown = !meeting ? null : moment ? screenAt(meeting, moment.at) : (events[0]?.screen ?? null);
  const nearest = moment && answers.length ? nearestIndex(answers, moment.at) : -1;

  function select(time: number, key: string) {
    setMoment({ at: time, key });
    if (!answers.length) return;
    setTab("answers");
    const i = nearestIndex(answers, time);
    requestAnimationFrame(() => right.current?.querySelector(`[data-replay-answer="${i}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  }
  // The sheet of a narrow window opens on the answer closest to the chosen moment.
  useEffect(() => {
    if (sheet && nearest >= 0) right.current?.querySelector(`[data-replay-answer="${nearest}"]`)?.scrollIntoView({ block: "center" });
  }, [sheet]);
  function goTo(time: number, key: string, selector: string) {
    select(time, key);
    requestAnimationFrame(() => left.current?.querySelector(selector)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  }
  /** The screen shown before or after the chosen moment. */
  function step(by: -1 | 1) {
    if (!events.length) return;
    const now = moment?.at ?? events[0].at;
    let current = -1;
    events.forEach((e, i) => {
      if (e.at <= now) current = i;
    });
    const next = events[Math.min(events.length - 1, Math.max(0, current + by))];
    goTo(next.at, `screen-${next.at}`, `[data-at="${next.at}"]`);
  }
  /** Sends what is in the question box, or a follow-up picked from an answer. */
  async function ask(picked?: string) {
    const question = (picked ?? draft).trim();
    if (!question || !meeting) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const mine = Date.now();
    if (picked === undefined) setDraft("");
    setTab("answers");
    setSheet(true);
    setAsked((list) => [...list, { at: mine, question, raw: "", sources: [], pending: true }]);
    const patch = (change: Partial<Asked>) => setAsked((list) => list.map((a) => (a.at === mine ? { ...a, ...change } : a)));
    requestAnimationFrame(() => right.current?.querySelector("[data-replay-asked]:last-of-type")?.scrollIntoView({ block: "end", behavior: "smooth" }));
    try {
      await streamWithSources("/api/meetings/ask", { question, meetingId: meeting.id }, ({ raw, sources }) => patch({ ...(raw !== undefined ? { raw } : {}), ...(sources ? { sources } : {}) }), controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) patch({ raw: e instanceof Error ? e.message : t("提问失败", "The question failed") });
    } finally {
      patch({ pending: false });
    }
  }

  if (error || !meeting)
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center" data-replay="loading">
        {error ? (
          <>
            <p className="text-[15px] text-muted">{error}</p>
            <Button variant="secondary" size="sm" onClick={showLibrary}>
              <ArrowLeft />
              {t("回到会议库", "Back to the library")}
            </Button>
          </>
        ) : (
          <p className="flex items-center gap-2 text-[15px] text-muted">
            <LoaderCircle className="size-4 animate-spin" />
            {t("正在读取…", "Opening…")}
          </p>
        )}
      </div>
    );

  const translated = meeting.utterances.some((u) => u.zh);
  const first = meeting.utterances[0];
  const meetingLang = first?.lang ?? "";
  const picture = (screen: SavedScreen) => {
    const file = pictureOf(meeting, screen);
    return file ? `/api/meetings/${meeting.id}/${file}` : "";
  };
  const facts = [
    `${meetingDay(meeting.startedAt, lang)} ${formatClock(meeting.startedAt).slice(0, 5)}`,
    t(`${meetingMinutes(meeting)} 分钟`, `${meetingMinutes(meeting)} min`),
    t(`${meeting.utterances.length} 句`, enCount(meeting.utterances.length, "line")),
    t(`${meeting.screens.length} 个画面`, enCount(meeting.screens.length, "screen")),
    ...(recording.audio ? [t(`录音 ${formatDuration(recording.audio.durationSec)}`, `Recording ${formatDuration(recording.audio.durationSec)}`)] : []),
  ];

  const transcript = (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {meeting.screens.length > 0 && <Strip meeting={meeting} shown={shown} onStep={step} />}
      <section className="flex min-h-0 flex-1 flex-col bg-surface" aria-label={t("转写", "Transcript")}>
        <header className="shrink-0 overflow-hidden px-4 [scrollbar-gutter:stable] md:px-8">
          <div className="mx-auto flex h-11 w-full max-w-[836px] items-center gap-2">
            <div className="flex h-11 min-w-0 flex-1 flex-wrap content-start gap-x-2 overflow-hidden">
              <h2 className="text-[15px] leading-[44px] font-semibold">{t("转写", "Transcript")}</h2>
              <span className="text-[13px] leading-[44px] whitespace-nowrap text-faint">
                {meetingLang && meetingLang !== "auto" ? langLabel(meetingLang, lang) : ""}
                {translated && first?.tl ? ` → ${langLabel(first.tl, lang)}` : ""}
              </span>
            </div>
            {translated && (
              <Segmented
                size="sm"
                className="hidden sm:inline-flex"
                label={t("字幕显示", "Caption display")}
                value={display}
                onChange={(v) => useAppearance.getState().set({ display: v })}
                options={[
                  { value: "both", label: t("双语", "Both") },
                  { value: "target", label: t("译文", "Translation") },
                  { value: "source", label: t("原文", "Original") },
                ]}
              />
            )}
          </div>
        </header>
        <div ref={left} className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <div className="mx-auto w-full max-w-[900px] px-4 pt-1 pb-8 md:px-8">
            {rows.length ? (
              <ol className="flex flex-col">
                {rows.map((row) =>
                  row.kind === "speech" ? (
                    <Line
                      key={`line-${row.i}`}
                      u={row.u}
                      i={row.i}
                      follows={row.follows}
                      selected={moment?.key === `line-${row.i}`}
                      playing={recording.active === row.i}
                      sounding={recording.active === row.i && recording.playing}
                      speakers={meeting.speakers}
                      onSelect={() => select(row.at, `line-${row.i}`)}
                      onListen={recording.canListen(row.u) ? () => {
                        // The line being heard pauses and resumes; another starts from its first words.
                        if (recording.active === row.i) { recording.toggle(); return; }
                        select(row.at, `line-${row.i}`);
                        recording.listen(row.u);
                      } : undefined}
                    />
                  ) : row.kind === "screen" ? (
                    <Marker
                      key={`screen-${row.at}`}
                      screen={row.screen}
                      back={row.back}
                      at={row.at}
                      picture={picture(row.screen)}
                      selected={moment?.key === `screen-${row.at}`}
                      onSelect={() => select(row.at, `screen-${row.at}`)}
                    />
                  ) : (
                    <Note key={`note-${row.n}`} n={row.n} c={row.c} speakers={meeting.speakers} />
                  ),
                )}
              </ol>
            ) : (
              <p className="py-16 text-center text-[15px] text-muted">{t("这场会议没有转写。", "This meeting has no transcript.")}</p>
            )}
          </div>
        </div>
      </section>
      <AudioBar state={recording} />
      {recording.player}
    </div>
  );

  const askBox = (
    <form
      className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2 md:px-4"
      onSubmit={(e) => {
        e.preventDefault();
        void ask();
      }}
    >
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        data-field="replay-question"
        aria-label={t("就这场会提问", "Ask about this meeting")}
        placeholder={t("就这场会提问…", "Ask about this meeting…")}
        className="h-9 min-w-0 flex-1 rounded-full bg-surface-2 px-3.5 text-[15px] text-fg outline-none placeholder:text-faint focus-visible:shadow-focus"
      />
      <Button type="submit" size="icon-xs" variant="brand" className="size-9 rounded-full [&_svg]:size-4" aria-label={t("发送", "Send")} disabled={!draft.trim()}>
        <ArrowUp strokeWidth={2.5} />
      </Button>
    </form>
  );

  const side = (
    <Tabs value={tab} onValueChange={setTab} className="flex h-full min-h-0 flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 px-3 md:px-4">
        <TabsList>
          <TabsTrigger value="answers">
            {t("回答", "Answers")}
            {answers.length > 0 && <span className="font-normal text-faint tabular-nums">{answers.length}</span>}
          </TabsTrigger>
          <TabsTrigger value="minutes">{t("会后整理", "Minutes")}</TabsTrigger>
        </TabsList>
        {!two && (
          <IconButton label={t("收起", "Fold away")} className="ml-auto" onClick={() => setSheet(false)}>
            <ChevronDown />
          </IconButton>
        )}
      </header>
      <div ref={right} className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 md:px-4">
        <TabsContent value="answers" className="flex flex-col gap-3">
          {!answers.length && !asked.length && (
            <p className="px-1 py-6 text-[15px] leading-relaxed text-muted">
              {t("这场会议里没有回答。可以在下面就这场会提问。", "No answers were given in this meeting. Ask about it below.")}
            </p>
          )}
          {answers.map((a, i) => (
            <Answer
              key={i}
              a={a}
              i={i}
              nearest={i === nearest}
              meetingLang={meetingLang}
              onFollowup={(question) => void ask(question)}
              onSource={a.sourceRevised && a.utteranceId && sourceLines.has(a.utteranceId) ? () => {
                const index = sourceLines.get(a.utteranceId)!;
                if (!two) setSheet(false);
                goTo(meeting.utterances[index].at, `line-${index}`, `[data-replay-line="${index}"]`);
              } : undefined}
              onScreen={(n) => {
                const screen = meeting.screens.find((s) => s.n === n);
                if (screen) goTo(screen.at, `screen-${screen.at}`, `[data-at="${screen.at}"]`);
              }}
            />
          ))}
          {asked.map((a) => (
            <article key={a.at} data-replay-asked className="rounded-2xl bg-surface px-4 pt-3.5 pb-3 shadow-elev-1">
              <p className="text-[13px] font-semibold text-brand">{t("现在问的", "Asked now")}</p>
              <p className="mt-1.5 text-[15px] leading-snug font-semibold tracking-[-0.01em] break-words">{a.question}</p>
              {a.raw ? (
                <AnswerMarkdown text={a.raw} pending={a.pending} className="mt-2.5 text-[15px] leading-[1.65] text-fg/90" />
              ) : (
                a.pending && <p className="shimmer-text mt-2.5 text-[15px]">{t("正在读这场会议", "Reading this meeting")}</p>
              )}
              <Sources
                sources={a.sources}
                onOpen={(source) => {
                  const time = source.at;
                  if (time === undefined) return;
                  if (source.kind === "screen" || !meeting.utterances.length) {
                    if (!events.length) return;
                    const hit = events.find((e) => e.at === time) ?? events[nearestIndex(events, time)];
                    return goTo(hit.at, `screen-${hit.at}`, `[data-at="${hit.at}"]`);
                  }
                  const i = nearestIndex(meeting.utterances, time);
                  goTo(meeting.utterances[i].at, `line-${i}`, `[data-replay-line="${i}"]`);
                }}
              />
            </article>
          ))}
        </TabsContent>
        <TabsContent value="minutes" className="pt-1">
          {minutesState !== "ready" && <div className="grid justify-items-start gap-2 px-1 py-3">
            {minutesState === "pending"
              ? <p role="status">{t("记录已保存，正在后台整理。", "Meeting saved. Minutes are being generated.")}</p>
              : <Button size="sm" variant="secondary" data-generate-archived-minutes onClick={() => void generateMinutes()}>
                  {minutesState === "error" ? t("重试会后整理", "Retry minutes") : t("用已存记录生成会后整理", "Generate minutes from saved records")}
                </Button>}
            {(minutesState === "error" || minutesError) && <p role="alert" className="text-sm text-danger">{minutesError || jobError}</p>}
          </div>}
          {meeting.minutes ? (
            <MinutesBody
              data={displayMinutes(meeting.minutes, meeting.speakers, lang)}
              scene={minutesSceneOf(meeting)}
              onDraftEmail={async () => {
                const minutes = await draftArchivedEmail(meeting.id);
                if (minutes) setMeeting((m) => (m && m.id === meeting.id ? { ...m, minutes } : m));
                return !!minutes;
              }}
              langs={{ meeting: meetingLang, target: first?.tl ?? "" }}
              onLine={(time) => {
                const i = meeting.utterances.findIndex((u) => formatClock(u.at) === time || formatClock(u.at).slice(0, 5) === time.slice(0, 5));
                if (i >= 0) goTo(meeting.utterances[i].at, `line-${i}`, `[data-replay-line="${i}"]`);
              }}
            />
          ) : null}
        </TabsContent>
      </div>
      {askBox}
    </Tabs>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-replay={meeting.id}>
      <ConfirmDialog
        open={dropAudio}
        onOpenChange={setDropAudio}
        title={t("删除这场会议的录音？", "Delete this meeting's recording?")}
        description={t("只删除录音文件，转写、画面和会后整理都保留。删除后无法恢复。", "Only the recording is deleted; the transcript, screens and minutes stay. This cannot be undone.")}
        confirm={t("删除录音", "Delete recording")}
        onConfirm={() => {
          setDropAudio(false);
          void removeMeetingAudio(meeting.id)
            .then(() => readMeeting(meeting.id))
            .then((updated) => setMeeting(updated))
            .catch((e) => toast.error(e instanceof Error ? e.message : t("删除失败，请重试。", "Could not delete it. Please retry.")));
        }}
      />
      <div data-replay-header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-bg px-3 py-2 md:px-4">
        <IconButton label={t("回到会议库", "Back to the library")} data-action="back-to-library" onClick={showLibrary}>
          <ArrowLeft />
        </IconButton>
        <div className="min-w-0 flex-1 basis-48">
          <h1 className="truncate text-[17px] leading-6 font-semibold tracking-[-0.01em]" title={meeting.title}>
            {meeting.title}
          </h1>
          {/* Wraps on narrow windows; the dot ends each item, so no line starts with one. */}
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] text-muted">
            <span className="rounded-full bg-surface-2 px-1.5 py-px text-[12px] font-medium">{t("回放", "Replay")}</span>
            {facts.map((fact, i) => (
              <span key={fact} className="whitespace-nowrap">
                {fact}
                {i < facts.length - 1 && " ·"}
              </span>
            ))}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!isWebOnly && (
            <Button variant="ghost" size="sm" className="px-2 xl:px-2.5" data-action="open-meeting-folder" aria-label={t("打开文件夹", "Open folder")} onClick={() => showFolder(meeting.id)}>
              <FolderOpen />
              <span className="hidden sm:inline">{t("打开文件夹", "Open folder")}</span>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("这场会议的更多操作", "More for this meeting")}>
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void exportMeeting(meeting.id, lang)}>
                <Download />
                {t("导出 Markdown", "Export Markdown")}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!meeting.screens.length} onSelect={() => void addScreensToDocuments(meeting.id)}>
                <BookPlus />
                {t("把画面加入资料库", "Add the screens to the documents")}
              </DropdownMenuItem>
              {recording.audio && (
                <DropdownMenuItem data-action="delete-recording" onSelect={() => setDropAudio(true)}>
                  <Trash2 />
                  {t("删除这场的录音", "Delete this meeting's recording")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="secondary" size="sm" data-action="back-to-meeting" onClick={showMeeting}>
            {t("回到当前会议", "Back to the current meeting")}
          </Button>
        </div>
      </div>
      {two ? (
        <div className="grid min-h-0 flex-1 bg-surface" style={{ gridTemplateColumns: `minmax(0,1fr) 1px ${columnWidths({ width, right: rightWidth }).right}px` }}>
          {transcript}
          <div className="bg-line" />
          <div className="min-h-0 min-w-0">{side}</div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-surface">
          <div className="min-h-0 flex-1">{transcript}</div>
          <div data-replay-sheet={sheet ? "open" : "folded"} className={cn("shrink-0 overflow-hidden border-t border-line bg-bg transition-[height] duration-300 ease-[var(--ease-sheet)]", sheet ? "h-[55%]" : "h-[92px]")}>
            {sheet ? (
              side
            ) : (
              <>
                <button
                  type="button"
                  aria-expanded={false}
                  onClick={() => setSheet(true)}
                  className="flex h-11 w-full items-center gap-1 px-3 text-left text-[15px] font-medium text-fg transition-colors hover:bg-surface-2"
                >
                  <ChevronUp className="size-4 text-muted" />
                  {t("回答", "Answers")}
                  <span className="text-faint tabular-nums">· {answers.length}</span>
                  <span className="ml-3 text-muted">{t("会后整理", "Minutes")}</span>
                  {!meeting.minutes && <span className="text-[13px] text-faint">{t("（无）", "(none)")}</span>}
                </button>
                {askBox}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
