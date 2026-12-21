import { memo, useEffect, useMemo, useState } from "react";
import {
  BellRing,
  Check,
  ChevronRight,
  Copy,
  Globe,
  Image,
  Lightbulb,
  MessageSquareReply,
  RotateCcw,
  Square,
  Volume2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AnswerMarkdown } from "./answer-markdown";
import { focusScreen } from "./transcript-panel";
import { useActions } from "@/hooks/meeting-context";
import { formatCost } from "@/lib/ai";
import { splitAnswer, stripCitations } from "@/lib/answer-format.mjs";
import { useFloating } from "@/lib/floating";
import { tr, useTr } from "@/lib/i18n";
import { LANGUAGES, langLabel } from "@/lib/languages.mjs";
import { useGlossStore, type AnswerCard as Card } from "@/lib/store";
import { cn, formatClock } from "@/lib/utils";

function Thinking({ since, label }: { since: number; label: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, []);
  return (
    <p className="mt-3 flex items-center gap-2 text-[15px]">
      <span className="shimmer-text">{label}</span>
      <span className="font-mono text-[12px] text-faint tabular-nums">{((now - since) / 1000).toFixed(1)}s</span>
    </p>
  );
}

function speak(text: string, lang: string) {
  if (!("speechSynthesis" in window))
    return toast.error(tr("这个浏览器不支持朗读。", "This browser cannot read text aloud."));
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text.replace(/[*_`$\\]/g, ""));
  utterance.lang = LANGUAGES[lang]?.speech ?? "en-US";
  utterance.rate = 0.95;
  speechSynthesis.speak(utterance);
}

/** An answer in its parts. `detail` and `followups` come with the layered answer format. */
export type AnswerParts = {
  /** Notes in the user's language. */
  chineseText: string;
  /** What to say, in the meeting language. */
  englishReply: string;
  /** Code and steps, as Markdown; "" when the answer has none. */
  detail: string;
  /** Questions likely to come next, three at most. */
  followups: string[];
  format: string | undefined;
};
type Parsed = ReturnType<typeof splitAnswer> & { detail?: string; followups?: string[]; format?: string };

/**
 * Splits an answer for display. Notes and reply lose their [n] markers unless
 * the answer had documents to cite (`citations`). Code, steps and follow-ups
 * are always read from the text as it arrived: there `a[0]` is an index.
 */
export function readAnswer(raw: string, { citations = false, explain = false } = {}): AnswerParts {
  const clean = citations ? raw : stripCitations(raw);
  if (explain && !raw.trimStart().startsWith("---REPLY---")) {
    return { chineseText: clean, englishReply: "", detail: "", followups: [], format: undefined };
  }
  const shown = splitAnswer(clean) as Parsed & { notes?: string };
  const exact = clean === raw ? shown : (splitAnswer(raw) as Parsed & { notes?: string });
  const detail = typeof exact.detail === "string" && exact.detail.trim() ? exact.detail : "";
  const followups: string[] = [];
  for (const item of Array.isArray(exact.followups) ? exact.followups : []) {
    const question = typeof item === "string" ? item.trim() : "";
    if (question && !followups.includes(question) && followups.length < 3) followups.push(question);
  }
  // `splitAnswer` aliases `chineseText` to `notes || detail` for older 2-field
  // callers. Never duplicate `detail` above `<AnswerDetail />` when `notes` is empty.
  const chineseText = typeof shown.notes === "string"
    ? shown.notes
    : detail && shown.chineseText === shown.detail ? "" : shown.chineseText;
  return {
    chineseText,
    englishReply: shown.englishReply,
    detail,
    followups,
    format: typeof exact.format === "string" ? exact.format : undefined,
  };
}

/** Prose and fenced code in turn. A fence still open at the end holds what has arrived of it. */
export function detailSegments(markdown: string): { code: boolean; text: string }[] {
  const segments: { code: boolean; text: string }[] = [];
  let prose: string[] = [];
  let code: string[] | null = null;
  let fence = "";
  let indent = 0;
  const endProse = () => {
    while (prose.length && !prose[0].trim()) prose.shift();
    while (prose.length && !prose[prose.length - 1].trim()) prose.pop();
    if (prose.length) segments.push({ code: false, text: prose.join("\n") });
    prose = [];
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (code) {
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        segments.push({ code: true, text: code.join("\n") });
        code = null;
        continue;
      }
      // A block inside a list is indented with it; that part is not code.
      let cut = 0;
      while (cut < indent && (line[cut] === " " || line[cut] === "\t")) cut++;
      code.push(line.slice(cut));
      continue;
    }
    const open = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (open && !(open[2][0] === "`" && open[3].includes("`"))) {
      endProse();
      code = [];
      fence = open[2];
      indent = open[1].length;
      continue;
    }
    prose.push(line);
  }
  if (code) segments.push({ code: true, text: code.join("\n") });
  else endProse();
  return segments;
}

/** The fenced code blocks of a Markdown text, each exactly as written between its fences. */
export function fencedCode(markdown: string): string[] {
  return detailSegments(markdown).filter((segment) => segment.code && segment.text.trim()).map((segment) => segment.text);
}

/**
 * What "Copy code" puts on the clipboard: the code blocks alone, or the whole
 * text when nothing is fenced. Each block is taken from `raw`, the answer as
 * it arrived, so nothing done to the text on its way here (a citation filter
 * turns `a[0] + dp[1][2]` into `a + dp`) can reach the copy.
 */
const legacyNaiveStrip = (s: string) => s.replace(/\s?\[\d+(?:\s?[,，、]\s?\d+)*\]/g, "");
export function codeToCopy(detail: string, raw: string = detail): string {
  const blocks = fencedCode(detail);
  if (!blocks.length) return detail.trim();
  const originals = new Map<string, string>();
  for (const block of fencedCode(raw)) {
    originals.set(stripCitations(block), block);
    originals.set(legacyNaiveStrip(block), block);
  }
  return blocks.map((block) => originals.get(stripCitations(block)) ?? originals.get(legacyNaiveStrip(block)) ?? block).join("\n\n");
}

/** The clipboard of the window the control is in: the floating window is a document of its own. */
const clipboardOf = (control: Element) => (control.ownerDocument.defaultView ?? window).navigator.clipboard;

/** Code and steps. While they arrive, code is plain preformatted text: no Markdown or KaTeX pass per token. */
export const AnswerDetailBody = memo(function AnswerDetailBody({
  detail,
  pending,
  className = "",
}: {
  detail: string;
  pending: boolean;
  className?: string;
}) {
  const segments = useMemo(() => (pending ? detailSegments(detail) : []), [detail, pending]);
  if (!pending)
    return (
      <div data-detail-render="markdown" className={className}>
        <AnswerMarkdown text={detail} className="text-[15px] leading-[1.6] text-fg/90" />
      </div>
    );
  return (
    <div data-detail-render="stream" className={cn("grid gap-[0.6em] text-[15px] leading-[1.6] text-fg/90", className)}>
      {segments.map((segment, i) =>
        segment.code ? (
          <div key={i} className="answer-markdown min-w-0">
            <pre><code>{segment.text}</code></pre>
          </div>
        ) : (
          // Finished pieces keep their text, so only the last one is parsed again.
          <AnswerMarkdown key={i} text={segment.text} pending />
        ),
      )}
    </div>
  );
});

export function CopyCodeButton({ detail, raw, className }: { detail: string; raw: string; className?: string }) {
  const { tr: t } = useTr();
  const [copied, setCopied] = useState(false);
  const fenced = useMemo(() => fencedCode(detail).length > 0, [detail]);
  return (
    <Button
      size="xs"
      variant="ghost"
      data-copy-code
      className={cn("text-muted hover:text-fg", className)}
      aria-label={copied ? t("已复制", "Copied") : t("复制代码", "Copy code")}
      title={fenced
        ? t("只复制代码，不带说明文字", "Copies the code only, without the notes")
        : t("这里没有代码块，复制全文", "No code block here: copies the whole text")}
      onClick={(e) =>
        void clipboardOf(e.currentTarget)
          .writeText(codeToCopy(detail, raw))
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          })
          .catch(() => toast.error(t("复制失败", "Could not copy")))
      }
    >
      <span key={copied ? "y" : "n"} className="swap-in inline-flex">
        {copied ? <Check /> : <Copy />}
      </span>
      {copied ? t("已复制", "Copied") : t("复制代码", "Copy code")}
    </Button>
  );
}

/** The middle of the card: code and steps, folded or open, with the code one press away. */
export function AnswerDetail({
  detail,
  raw,
  pending = false,
  compact = false,
}: {
  detail: string;
  /** The whole answer as it arrived; code is copied from it. */
  raw: string;
  pending?: boolean;
  /** In the floating window: open while its code layer is the one on show. */
  compact?: boolean;
}) {
  const { tr: t } = useTr();
  const layer = useFloating((s) => s.activeLayer);
  const [chosen, setChosen] = useState<boolean>();
  // Stepping through the layers decides again.
  useEffect(() => {
    if (compact) setChosen(undefined);
  }, [compact, layer]);
  const open = chosen ?? (compact ? layer === "detail" : true);
  return (
    <section data-answer-detail className="mt-3 rounded-xl bg-surface-2/60">
      <div className="flex min-h-9 items-center gap-1 pr-1 pl-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setChosen(!open)}
          className="inline-flex h-8 min-w-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-semibold text-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-300", open && "rotate-90")} />
          <span className="truncate">{t("代码与步骤", "Code & steps")}</span>
        </button>
        <CopyCodeButton detail={detail} raw={raw} className="ml-auto shrink-0" />
      </div>
      {open && <AnswerDetailBody detail={detail} pending={pending} className="px-3.5 pb-3" />}
    </section>
  );
}

/** The foot of the card: questions likely to come next, each one press to ask. */
export function AnswerFollowups({ followups, onAsk }: { followups: string[]; onAsk: (question: string) => void }) {
  const { tr: t } = useTr();
  if (!followups.length) return null;
  return (
    <section data-answer-followups className="mt-3">
      <p className="text-[12px] font-semibold text-muted">{t("可能的追问", "Likely follow-ups")}</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {followups.slice(0, 3).map((question) => (
          <button
            key={question}
            type="button"
            data-followup
            title={t("就这个追问再问一次", "Ask this follow-up")}
            onClick={() => onAsk(question)}
            className="min-h-8 max-w-full rounded-2xl bg-surface px-3 py-1.5 text-left text-[14px] leading-snug break-words text-fg/85 shadow-[0_0_0_1px_var(--line)] transition-colors hover:bg-surface-2 hover:text-fg dark:bg-white/[0.04]"
          >
            {question}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The reply to say out loud: the most important thing on the card. */
function ReplyBox({ text, lang, pending }: { text: string; lang: string; pending: boolean }) {
  const [copied, setCopied] = useState(false);
  const { lang: ui, tr: t } = useTr();
  return (
    <div className="mt-3 rounded-xl bg-brand/[0.06] px-3.5 pt-2.5 pb-3 dark:bg-brand/[0.1]">
      <div className="flex items-center gap-0.5">
        <p className="text-[12px] font-semibold text-brand">
          {t("可以这样说", "You could say")}
          {lang !== "auto" ? <span className="font-normal opacity-75"> · {langLabel(lang, ui)}</span> : ""}
        </p>
        <Button
          size="icon-xs"
          variant="ghost"
          className="ml-auto text-brand/80 hover:bg-brand/10 hover:text-brand"
          aria-label={t("试听", "Listen")}
          title={t("试听发音（建议戴耳机，免得会上的人听到）", "Hear it (wear headphones so the meeting doesn't)")}
          onClick={() => speak(text, lang)}
        >
          <Volume2 />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          className="text-brand/80 hover:bg-brand/10 hover:text-brand"
          aria-label={copied ? t("已复制", "Copied") : t("复制回复", "Copy reply")}
          title={copied ? t("已复制", "Copied") : t("复制", "Copy")}
          onClick={(e) =>
            void clipboardOf(e.currentTarget)
              .writeText(text)
              .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              })
              .catch(() => toast.error(t("复制失败", "Could not copy")))
          }
        >
          <span key={copied ? "y" : "n"} className="swap-in inline-flex">
            {copied ? <Check /> : <Copy />}
          </span>
        </Button>
      </div>
      <AnswerMarkdown text={text} pending={pending} className="mt-1 text-[17px] leading-[1.6] tracking-[-0.01em] text-fg" />
    </div>
  );
}

function RevisedSource({ id }: { id?: string }) {
  const { tr: t } = useTr();
  const { answerNow } = useActions();
  // The revision tracker transfers the id only when a merged sentence has a
  // unique successor. A deleted or ambiguous source cannot be re-asked.
  const present = useGlossStore((s) => !!id && s.utterances.some((u) => u.id === id));
  return (
    <div data-revised-source className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-warn/10 px-2.5 py-1 text-[13px]">
      <span className="text-warn">{t("原句已修订", "Source revised")}</span>
      {present && id ? (
        <Button size="xs" variant="ghost" className="ml-auto h-8 text-brand" onClick={() => answerNow(id)}>
          <RotateCcw />{t("按最新原文重问", "Ask with revised text")}
        </Button>
      ) : (
        <span className="text-muted">{t("请在转写中重新选句", "Choose a sentence in the transcript.")}</span>
      )}
    </div>
  );
}

export const AnswerCard = memo(function AnswerCard({
  card,
  compact = false,
  fresh = false,
}: {
  card: Card;
  compact?: boolean;
  /** Arrived while the list was open: it opens its own space. */
  fresh?: boolean;
}) {
  const { stopAnswer, ask } = useActions();
  const { tr: t } = useTr();
  const meetingLang = useGlossStore((s) => s.config?.meetingLang ?? "en");
  const [sourcesOpen, setSourcesOpen] = useState(false);
  // The card an alert just pointed at gets one warm wash.
  const alerted = useGlossStore(
    (s) => s.alert?.answerId === card.id && Date.now() - s.alert.at < 8000,
  );
  const pending = card.status === "pending";
  const explain = card.mode === "explain";
  const addressed = card.mode === "addressed";
  const { chineseText, englishReply, detail: steps, followups, format } = readAnswer(card.raw, {
    citations: card.sources.length > 0,
    explain,
  });
  // A layered answer leads with what to say; any other keeps its notes on top.
  const replyFirst = !!steps || followups.length > 0 || format === "solve";
  const notes = chineseText && (
    <AnswerMarkdown
      text={chineseText}
      pending={pending}
      className={cn("mt-2.5 text-[15px] leading-[1.65] text-fg/90", !explain && "answer-points")}
    />
  );
  const reply = englishReply && <ReplyBox text={englishReply} lang={meetingLang} pending={pending} />;
  const who = addressed
    ? card.name
      ? t(`叫了「${card.name}」`, `Said "${card.name}"`)
      : t("在问你的看法", "Asked for your view")
    : card.typed
      ? t("你问的", "You asked")
      : card.utteranceId
        ? t("会上听到的", "Heard in the meeting")
        : t("提问", "Question");
  const kind = addressed
    ? { icon: BellRing, label: t("叫到你了", "You were addressed"), tone: "text-warn" }
    : explain
      ? { icon: Lightbulb, label: t("帮我理解", "Help me follow"), tone: "text-muted" }
      : { icon: MessageSquareReply, label: t("帮我回答", "Help me reply"), tone: "text-brand" };
  const grounds = [
    t("会议记忆", "meeting memory"),
    ...(card.screenN ? [t(`画面 ${card.screenN}`, `screen ${card.screenN}`)] : []),
    ...(card.sources.length ? [t(`${card.sources.length} 段资料`, `${card.sources.length} document excerpt${card.sources.length > 1 ? "s" : ""}`)] : []),
    ...(card.web?.results.length ? [t(`${card.web.results.length} 条网页`, `${card.web.results.length} web result${card.web.results.length > 1 ? "s" : ""}`)] : []),
  ];
  const meta = [
    card.firstTokenMs !== undefined ? `${(card.firstTokenMs / 1000).toFixed(1)}s` : "",
    card.usage?.cost !== undefined ? `${card.usage.estimated ? "≈" : ""}${formatCost(card.usage.cost)}` : "",
  ].filter(Boolean);
  const detail = [
    card.firstTokenMs !== undefined ? `${t("首字", "First token")} ${(card.firstTokenMs / 1000).toFixed(2)}s` : "",
    card.totalMs !== undefined ? `${t("完整", "Total")} ${(card.totalMs / 1000).toFixed(2)}s` : "",
    card.usage?.cached ? `${t("缓存", "Cached")} ${card.usage.cached} tokens` : "",
    card.model ?? "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <article
      data-answer={card.id}
      className={cn(
        "rounded-2xl bg-surface shadow-elev-1",
        compact ? "p-3" : "px-4 pt-3.5 pb-3",
        fresh && "arrive",
        alerted && "attention-ring",
      )}
    >
      <header className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <span className={cn("inline-flex items-center gap-1 font-semibold", kind.tone)}>
          <kind.icon className="size-3.5" />
          {kind.label}
        </span>
        {card.deep && (
          <span className="rounded-full bg-surface-2 px-1.5 py-px text-[12px] font-medium text-muted">{t("深度", "Deep")}</span>
        )}
        {card.screenN ? (
          <button
            type="button"
            onClick={() => card.screenId && focusScreen(card.screenId)}
            className="-my-1 inline-flex h-8 items-center gap-1 rounded-full bg-screen/10 px-2.5 text-[12px] font-medium text-screen transition-colors hover:bg-screen/15"
            title={card.imageAttached ? t("发送了截图", "The screenshot was sent") : t("只用了画面文字", "Used the screen text only")}
          >
            {card.imageAttached && <Image className="size-3" />}
            <span className="max-w-40 truncate">{card.screenLabel || t(`画面 ${card.screenN}`, `Screen ${card.screenN}`)}</span>
          </button>
        ) : null}
        <span className="text-faint">
          {who} · <span className="tabular-nums">{formatClock(card.at).slice(0, 5)}</span>
        </span>
        {pending && (
          <Button size="xs" variant="ghost" className="-my-1 ml-auto -mr-1.5" onClick={() => stopAnswer(card.id)}>
            <Square className="size-2.5 fill-current" />
            {t("停止", "Stop")}
          </Button>
        )}
      </header>
      <p className={cn("mt-1.5 leading-snug font-semibold tracking-[-0.01em] break-words", compact ? "text-[15px]" : "text-[15px]")}>
        {card.question}
      </p>
      {card.sourceRevised && <RevisedSource id={card.utteranceId} />}
      {pending && !card.raw && (
        <Thinking
          since={card.at}
          label={
            addressed
              ? t("正在回顾最近 45 秒", "Going over the last 45 seconds")
              : card.deep
                ? t("正在仔细想", "Thinking it through")
                : t("正在查会议记忆和资料", "Checking the meeting and documents")
          }
        />
      )}
      {card.notice && <p className="mt-2 text-[13px] text-warn">{card.notice}</p>}
      {replyFirst ? <>{reply}{notes}</> : <>{notes}{reply}</>}
      {steps && <AnswerDetail detail={steps} raw={card.raw} pending={pending} compact={compact} />}
      {!pending && !card.sourceRevised && (
        <AnswerFollowups
          followups={followups}
          // The screen this answer was about, whatever is on screen by now.
          onAsk={(question) =>
            ask({ question, mode: "reply", screenId: card.screenId, attach: Boolean(card.imageAttached), asker: "typed" })
          }
        />
      )}
      {card.truncated && !pending && !card.sourceRevised && <Button variant="secondary" size="sm" className="mt-2"
        onClick={() => ask({ question: card.question, mode: card.mode ?? "reply", deep: card.deep,
          asker: card.typed ? "typed" : "them", utteranceId: card.utteranceId, continueId: card.id })}>
        {t("继续回答", "Continue answer")}
      </Button>}
      {(card.status === "error" || card.status === "cancelled") && (
        <div className="mt-3 flex items-center gap-2">
          <p className={cn("min-w-0 flex-1 text-[13px]", card.status === "error" ? "text-danger" : "text-muted")}>
            {card.error || t("已停止，保留了已收到的内容。", "Stopped. What arrived is kept.")}
          </p>
          {!card.sourceRevised && <Button
            variant="ghost"
            size="xs"
            onClick={() =>
              ask({
                question: card.question,
                mode: card.mode ?? "reply",
                deep: card.deep,
                retryId: card.id,
                // A failed card has no record of a screenshot being sent. Left
                // unset, the retry would count as a manual question and send one.
                attach: (card as Card & { imageRequested?: boolean }).imageRequested ?? Boolean(card.imageAttached),
                utteranceId: card.utteranceId,
                asker: card.typed ? "typed" : "them",
                screenId: card.screenId,
                excludeScreen: !card.screenId,
                web: !!card.searchKind && card.searchKind === useGlossStore.getState().config?.search?.kind,
              })
            }
          >
            <RotateCcw />
            {t("重新生成", "Try again")}
          </Button>}
        </div>
      )}
      {!compact && card.web && <WebResults web={card.web} />}
      {!compact && (card.status === "ready" || (pending && card.raw)) && (
        <footer className="mt-3 flex items-center gap-2 text-[12px] text-faint">
          {pending ? (
            <span className="inline-flex items-center gap-1.5 text-brand">
              <span className="live-dot size-1.5 rounded-full bg-brand" />
              {t("正在写", "Writing")}
            </span>
          ) : card.sources.length ? (
            <button
              type="button"
              aria-expanded={sourcesOpen}
              onClick={() => setSourcesOpen(!sourcesOpen)}
              className="-my-1.5 -ml-1.5 inline-flex h-8 items-center gap-1 rounded-md px-1.5 transition-colors hover:bg-surface-2 hover:text-muted"
            >
              <ChevronRight className={cn("size-3 transition-transform duration-300", sourcesOpen && "rotate-90")} />
              {t("依据：", "Based on ")}
              {grounds.join(t("、", ", "))}
            </button>
          ) : (
            <span>
              {t("依据：", "Based on ")}
              {grounds.join(t("、", ", "))}
            </span>
          )}
          {/* Each figure stays whole when the row wraps. */}
          {meta.length > 0 && (
            <span className="ml-auto font-mono whitespace-nowrap tabular-nums" title={detail}>
              {meta.join(" · ")}
            </span>
          )}
        </footer>
      )}
      {!compact && card.sources.length > 0 && (
        <div className="disclosure" data-open={sourcesOpen}>
          <div>
            <ol className="mt-2 grid gap-2 border-t border-line pt-2.5 text-[13px]">
              {card.sources.map((s, i) => (
                <li key={i} className="grid gap-0.5">
                  <p className="font-medium text-muted">
                    <span className="mr-1 font-mono text-faint">[{i + 1}]</span>
                    {s.title}
                    {i === 0 && card.retrievalMode && (
                      <span className="ml-1.5 font-normal text-faint">
                        ·{" "}
                        {card.retrievalMode === "full"
                          ? t("完整资料", "whole document")
                          : card.retrievalMode === "semantic"
                            ? t("语义检索", "semantic search")
                            : t("关键词检索", "keyword search")}
                      </span>
                    )}
                  </p>
                  <p className="max-h-32 overflow-y-auto leading-5 whitespace-pre-wrap text-faint">{s.excerpt}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </article>
  );
});

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** What a web search found for the question, cited in the answer as [W1], [W2]… */
function WebResults({ web }: { web: NonNullable<Card["web"]> }) {
  const { tr: t } = useTr();
  return (
    <section data-web-results className="mt-3 grid gap-1.5 rounded-xl bg-surface-2/60 px-3 py-2.5 text-[13px] leading-5">
      <p className="flex min-w-0 items-start gap-1.5 text-faint">
        <Globe className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">
          {t(`联网：用 ${web.service} 搜了「${web.query}」`, `Web: searched ${web.service === "Gloss 试用" ? "the Gloss trial" : web.service} for "${web.query}"`)}
        </span>
      </p>
      {web.results.length ? (
        <ol className="grid gap-1">
          {web.results.map((r, i) => (
            <li key={r.url} className="min-w-0 break-words">
              <span className="mr-1 font-mono text-faint">[W{i + 1}]</span>
              <a href={r.url} target="_blank" rel="noreferrer noopener" className="text-brand underline-offset-2 hover:underline">
                {r.title}
              </a>
              <span className="ml-1.5 text-faint">{hostOf(r.url)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-faint">{t("没有找到结果，回答只按会议内容和资料。", "Nothing was found; the answer uses only the meeting and the documents.")}</p>
      )}
    </section>
  );
}
