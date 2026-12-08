import { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTr } from "@/lib/i18n";
import { buildMemory } from "@/lib/meeting-memory";
import { estimateTokens, memoryLine } from "@/lib/memory.mjs";
import { isUtteranceDownstreamReady, useGlossStore } from "@/lib/store";
import { enCount } from "@/lib/count.mjs";

/** The meeting memory exactly as the question model reads it. */
export function MemoryDialog() {
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.memoryOpen);
  const utterances = useGlossStore((s) => s.utterances);
  const screens = useGlossStore((s) => s.screens);
  const [copied, setCopied] = useState(false);
  const { text, entries } = useMemo(() => {
    if (!open) return { text: "", entries: [] };
    const entries = buildMemory(utterances.filter(isUtteranceDownstreamReady), screens);
    return { entries, text: entries.map(memoryLine).join("\n") };
  }, [open, utterances, screens]);
  const screenCount = entries.filter((e) => e.kind === "screen").length;
  const lines = entries.length - screenCount;
  return (
    <Dialog open={open} onOpenChange={(v) => useGlossStore.setState({ memoryOpen: v })}>
      <DialogContent className="max-h-[calc(88dvh/var(--ui-zoom,1))] max-w-3xl grid-rows-[auto_auto_minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>{t("会议记忆", "Meeting memory")}</DialogTitle>
          <DialogDescription>
            {t(
              "说过的话和读过的画面，按时间排列，提问时连同资料一起交给模型。新内容只追加在末尾，模型可以复用缓存，更快也更省钱。",
              "What was said and the screens that were read, in order. It goes to the model with every question, along with your documents. New content is only appended, so the model can reuse its cache: faster and cheaper.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted tabular-nums">
          <span>{t(`${lines} 句话`, enCount(lines, "line"))}</span>
          <span>{t(`${screenCount} 个画面`, enCount(screenCount, "screen"))}</span>
          <span>{t(`约 ${estimateTokens(text).toLocaleString()} tokens`, `about ${estimateTokens(text).toLocaleString()} tokens`)}</span>
          <Button
            size="xs"
            variant="secondary"
            className="ml-auto"
            disabled={!text}
            onClick={() =>
              void navigator.clipboard
                .writeText(text)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1600);
                })
                .catch(() => toast.error(t("复制失败", "Could not copy")))
            }
          >
            {copied ? <Check /> : <Copy />}
            {copied ? t("已复制", "Copied") : t("复制全部", "Copy all")}
          </Button>
        </div>
        <pre className="min-h-40 overflow-auto rounded-xl bg-bg p-3.5 font-mono text-[13px] leading-6 whitespace-pre-wrap text-fg/90 shadow-[0_0_0_1px_var(--line)]">
          {text || t("还没有内容。开始聆听或识别屏幕后，这里会实时累积。", "Nothing yet. Once you start listening or watching the screen, it builds up here.")}
        </pre>
      </DialogContent>
    </Dialog>
  );
}
