import { useEffect, useRef, useState } from "react";
import { BookOpen, ChevronDown, ChevronRight, FileText, LoaderCircle } from "lucide-react";
import { AnswerMarkdown } from "./answer-markdown";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AnswerCard } from "./answer-card";
import { AskBox } from "./ask-box";
import { IconButton } from "./icon-button";
import { useActions } from "@/hooks/meeting-context";
import { useFresh } from "@/hooks/use-fresh";
import { useTr } from "@/lib/i18n";
import { normalizeScene } from "@/lib/scenes.mjs";
import { useGlossStore } from "@/lib/store";
import { SlideCueCard } from "./slide-cues";

/** The pre-meeting brief, folded, above the answers that read it. */
function BriefCard() {
  const { tr: t } = useTr();
  const brief = useGlossStore((s) => s.brief);
  const [open, setOpen] = useState(false);
  if (!brief || brief.status === "error") return null;
  return (
    <section className="mb-3 rounded-2xl bg-surface px-4 py-3 shadow-elev-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 text-left"
      >
        <FileText className="size-3.5 shrink-0 text-muted" />
        <span className="text-[13px] font-semibold">{t("会前简报", "Brief")}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{brief.topic}</span>
        {brief.status === "pending" ? (
          <LoaderCircle className="size-3.5 animate-spin text-faint" />
        ) : (
          <ChevronRight className={cn("size-3.5 text-faint transition-transform duration-300", open && "rotate-90")} />
        )}
      </button>
      <div className="disclosure" data-open={open && !!brief.text}>
        <div>
          {brief.text && (
            <AnswerMarkdown text={brief.text} pending={brief.status === "pending"} className="pt-2.5 text-[15px] leading-6" />
          )}
        </div>
      </div>
    </section>
  );
}

function EmptyAnswers() {
  const { tr: t } = useTr();
  const qaMode = useGlossStore((s) => s.qaMode);
  const lecture = useGlossStore((s) => normalizeScene(s.config?.scene) === "lecture");
  const docs = useGlossStore((s) => s.docs);
  return (
    <div className="grid gap-4 px-1 py-4">
      <div className="grid gap-1">
        <p className="text-[15px] font-semibold tracking-[-0.01em]">{t("还没有回答", "No answers yet")}</p>
        <p className="text-[15px] leading-relaxed text-muted">
          {qaMode
            ? t("自动回答已打开：对方提问时，这里会自动出现要点和一句可以直接说的回复。", "Auto-answer is on: when the other side asks a question, key points and a reply you can say appear here.")
            : lecture
              ? t("上课不自动抢答老师的设问：点转写里问句旁的「生成课堂回答」，或在下面问没听懂的地方。", "Lectures skip the lecturer's rhetorical questions: click Draft class answer next to a question in the transcript, or ask below about anything unclear.")
              : t("自动回答已关闭：点转写里问句旁的「生成回复」，或在下面直接问。", "Auto-answer is off: click Draft a reply next to a question in the transcript, or ask below.")}
        </p>
      </div>
      <dl className="divide-y divide-line overflow-hidden rounded-xl bg-surface dark:bg-white/[0.04] text-[13px] shadow-[0_0_0_1px_var(--line)]">
        <div className="grid gap-0.5 px-3.5 py-2.5">
          <dt className="font-medium">{t("帮我回答", "Help me reply")}</dt>
          <dd className="text-muted">{t("几条要点，加一段用会议语言写好、可以直接说出口的回复。", "A few key points and a reply in the meeting language, ready to say.")}</dd>
        </div>
        <div className="grid gap-0.5 px-3.5 py-2.5">
          <dt className="font-medium">{t("帮我理解", "Help me follow")}</dt>
          <dd className="text-muted">{t("用你的语言解释刚才在讲什么、这页画面的重点、术语和数字。", "Explains in your language what was just said, what the slide shows, the jargon and the numbers.")}</dd>
        </div>
      </dl>
      <button
        type="button"
        onClick={() => useGlossStore.getState().setKnowledgeOpen(true)}
        className="flex items-center gap-3 rounded-xl bg-surface dark:bg-white/[0.04] px-3.5 py-2.5 text-left shadow-[0_0_0_1px_var(--line)] transition-shadow hover:shadow-[0_0_0_1px_var(--line-strong)]"
      >
        <BookOpen className="size-4 shrink-0 text-muted" />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-[13px] font-medium">
            {docs.length ? t(`回答会参考 ${docs.length} 份资料`, `Answers draw on ${docs.length} document${docs.length > 1 ? "s" : ""}`) : t("还没有资料", "No documents yet")}
          </span>
          <span className="line-clamp-2 text-[13px] text-faint">
            {docs.length
              ? docs.map((d) => `${d.builtin ? t("示例 · ", "Sample · ") : ""}${d.name}`).join(" / ")
              : t("加入产品说明、报价、简历或会议材料，回答会以它们为依据。", "Add product notes, pricing, a CV or meeting papers to ground the answers.")}
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-faint" />
      </button>
    </div>
  );
}

/** The answers and the question box; `onCollapse` when it is the sheet of a narrow window. */
export function QaPanel({ onCollapse }: { onCollapse?: () => void }) {
  const { toggleQa } = useActions();
  const { tr: t } = useTr();
  const qaMode = useGlossStore((s) => s.qaMode),
    answers = useGlossStore((s) => s.answers);
  const fresh = useFresh();
  // Newest cards are on top: an alert scrolls back up to them.
  const list = useRef<HTMLDivElement>(null);
  const alertAt = useGlossStore((s) => s.alert?.at);
  useEffect(() => {
    if (alertAt) list.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [alertAt]);
  return (
    <section className="flex h-full min-h-0 flex-col bg-bg" aria-label={t("回答", "Answers")}>
      <header className="flex h-11 shrink-0 items-center gap-2 px-3 md:px-4">
        <h2 className="text-[15px] font-semibold">
          {t("回答", "Answers")}
          {answers.length > 0 && <span className="ml-1.5 font-normal text-faint tabular-nums">{answers.length}</span>}
        </h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <label className="ml-auto flex h-8 cursor-pointer items-center gap-2 rounded-lg px-1.5">
              <span className="text-[13px] text-muted">{t("自动回答", "Auto-answer")}</span>
              <Switch size="sm" checked={qaMode} onCheckedChange={toggleQa} aria-label={t("自动回答对方的问题", "Answer their questions automatically")} />
            </label>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            {t("打开后，对方提问时自动起草回复；关掉后只在你要求时作答。", "On: replies are drafted when the other side asks something. Off: only when you ask.")}
          </TooltipContent>
        </Tooltip>
        {onCollapse && (
          <IconButton label={t("收起回答", "Fold the answers away")} onClick={onCollapse}>
            <ChevronDown />
          </IconButton>
        )}
      </header>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 md:px-4">
        <SlideCueCard />
        <BriefCard />
        {answers.length ? (
          <div className="flex flex-col gap-3">
            {answers.map((card) => (
              <AnswerCard key={card.id} card={card} fresh={fresh(card.at)} />
            ))}
          </div>
        ) : (
          <EmptyAnswers />
        )}
      </div>
      <AskBox />
    </section>
  );
}
