import { useEffect, useState } from "react";
import { FileText, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AnswerMarkdown } from "./answer-markdown";
import { Sources } from "./library-view";
import { formatCost } from "@/lib/ai";
import { generateBrief, type HistorySource } from "@/lib/history";
import { useTr } from "@/lib/i18n";
import { useGlossStore } from "@/lib/store";

/** The brief for the coming meeting: saved with it and read by every answer. */
export function BriefDialog() {
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.briefOpen);
  const brief = useGlossStore((s) => s.brief);
  const meetingId = useGlossStore((s) => s.meetingId);
  const [topic, setTopic] = useState(brief?.topic ?? "");
  const [people, setPeople] = useState(brief?.participants ?? "");
  // Each time it opens, and when another meeting begins, it shows the brief of
  // this meeting (or nothing), not what was typed for an earlier one.
  useEffect(() => {
    if (!open) return;
    const current = useGlossStore.getState().brief;
    setTopic(current?.topic ?? "");
    setPeople(current?.participants ?? "");
  }, [open, meetingId]);
  const pending = brief?.status === "pending";
  return (
    <Dialog open={open} onOpenChange={(v) => useGlossStore.setState({ briefOpen: v })}>
      <DialogContent className="flex max-h-[calc(86dvh/var(--ui-zoom,1))] max-w-2xl flex-col overflow-hidden" data-brief>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="size-5 text-muted" />
            {t("会前简报", "Pre-meeting brief")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "从会议库里找相关的讨论、没做完的行动项和资料里的关键数字，写成一页简报。简报跟这场会议保存在一起，开会时的每次回答都会参考它。",
              "Gathers related discussion from the meeting library, open action items and key figures from your documents into a one-page brief. It is kept with this meeting and every answer in it reads it.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <textarea
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            rows={2}
            placeholder={t(
              "这场会议谈什么？例如：和 Acme 第二轮报价，200 席位企业版，他们要三年折扣",
              "What is this meeting about? e.g. Second pricing round with Acme, 200-seat enterprise, they want a 3-year discount",
            )}
            aria-label={t("会议主题", "Meeting topic")}
            className="w-full resize-y rounded-[8px] bg-surface px-3 py-2 text-[15px] leading-6 text-fg shadow-[0_0_0_1px_var(--line-strong)] outline-none placeholder:text-faint focus-visible:shadow-focus"
          />
          <div className="flex flex-wrap gap-2">
            <Input
              value={people}
              onChange={(e) => setPeople(e.target.value)}
              placeholder={t("参会人（可选）：Marc、Sophie", "Attendees (optional): Marc, Sophie")}
              aria-label={t("参会人", "Attendees")}
              className="h-8 min-w-40 flex-1"
            />
            <Button size="sm" variant="brand" disabled={!topic.trim() || pending} onClick={() => void generateBrief(topic.trim(), people.trim())}>
              {pending ? <LoaderCircle className="animate-spin" /> : <FileText />}
              {brief?.text ? t("重新生成", "Make again") : t("生成会前简报", "Make the brief")}
            </Button>
          </div>
        </div>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          {brief?.status === "error" && <p className="text-[15px] text-danger">{brief.error}</p>}
          {brief?.text ? (
            <article className="rounded-xl bg-surface p-3.5 shadow-[0_0_0_1px_var(--line)] dark:bg-white/[0.04]">
              <AnswerMarkdown text={brief.text} pending={pending} className="text-[15px] leading-7" />
              <Sources sources={(brief.sources ?? []) as HistorySource[]} />
              {brief.totalMs !== undefined && (
                <p className="mt-2 font-mono text-[12px] text-faint">
                  {(brief.totalMs / 1000).toFixed(1)}s
                  {brief.usage?.cost !== undefined ? ` · ${formatCost(brief.usage.cost)}` : ""}
                  {brief.model ? ` · ${brief.model}` : ""}
                </p>
              )}
            </article>
          ) : (
            pending && <p className="shimmer-text px-1 text-[15px]">{t("正在翻找会议库和资料", "Looking through the meeting library and documents")}</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
