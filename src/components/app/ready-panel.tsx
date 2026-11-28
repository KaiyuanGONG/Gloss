import { BookA, BookOpen, FileText, LoaderCircle, Mic } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/segmented";
import { PreflightList } from "./preflight-list";
import { SessionForm } from "./top-bar";
import { useTr } from "@/lib/i18n";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { GlossMark } from "./gloss-mark";

/** One thing the answers will draw on, and whether it is there yet. */
function Source({
  icon: Icon,
  label,
  value,
  ready,
  onClick,
}: {
  icon: typeof BookOpen;
  label: string;
  value: string;
  ready: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group grid min-w-0 gap-1 rounded-xl bg-surface dark:bg-white/[0.04] px-3 py-2.5 text-left shadow-[0_0_0_1px_var(--line)] transition-[box-shadow,background-color] duration-200 hover:shadow-[0_0_0_1px_var(--line-strong)]"
    >
      <span className="flex items-center gap-1.5 text-[11.5px] text-muted">
        <Icon className="size-3.5" />
        {label}
      </span>
      <span className={cn("truncate text-[13px]", ready ? "text-fg" : "text-faint")}>{value}</span>
    </button>
  );
}

/**
 * Before the meeting: what Gloss will listen to and what its answers will
 * draw on, then one clear way to begin.
 */
export function ReadyPanel({ onStart, preparing }: { onStart: () => void; preparing: boolean }) {
  const { tr: t } = useTr();
  const loaded = useGlossStore((s) => s.loaded);
  const starting = useGlossStore((s) => s.starting);
  const docs = useGlossStore((s) => s.docs);
  const terms = useGlossStore((s) => s.glossary.length);
  const brief = useGlossStore((s) => s.brief);
  const userDocs = docs.filter((d) => !d.builtin).length;
  return (
    <div className="h-full overflow-y-auto">
      <div className="enter-rise mx-auto grid w-full max-w-[540px] gap-5 px-5 pt-8 md:pt-12">
        <div className="grid gap-1.5">
          <GlossMark variant="full" label="Gloss" className="mb-2 h-9 w-auto justify-self-start" />
          <h1 className="font-display text-[26px] leading-tight font-semibold tracking-[-0.02em]">
            {t("新会议", "New meeting")}
          </h1>
          <p className="text-[13.5px] leading-relaxed text-muted">
            {t(
              "确认收音和语言，然后开始。会上说的话会实时转写和翻译，被问到时右侧给出回复建议。",
              "Check the audio and languages, then start. What is said is transcribed and translated as it happens; when someone asks you something, a suggested reply appears on the right.",
            )}
          </p>
        </div>
        <SessionForm preparing={preparing} />
        <div className="grid gap-2">
          <p className="px-1 text-[12px] font-semibold text-muted">{t("回答会参考", "Answers draw on")}</p>
          <div className="grid grid-cols-3 gap-2">
            <Source
              icon={BookOpen}
              label={t("资料", "Documents")}
              value={docs.length ? t(`${docs.length} 份`, `${docs.length} added`) : t("还没有", "None yet")}
              ready={userDocs > 0}
              onClick={() => useGlossStore.getState().setKnowledgeOpen(true)}
            />
            <Source
              icon={BookA}
              label={t("术语表", "Glossary")}
              value={terms ? t(`${terms} 个术语`, `${terms} terms`) : t("还没有", "None yet")}
              ready={terms > 0}
              onClick={() => useGlossStore.setState({ glossaryOpen: true })}
            />
            <Source
              icon={FileText}
              label={t("会前简报", "Brief")}
              value={
                brief?.status === "pending"
                  ? t("正在生成", "Generating")
                  : brief?.status === "ready"
                    ? brief.topic || t("已准备", "Ready")
                    : t("未生成", "Not made")
              }
              ready={brief?.status === "ready"}
              onClick={() => useGlossStore.setState({ historyOpen: true })}
            />
          </div>
        </div>
        <div className="sticky bottom-0 -mx-5 bg-gradient-to-t from-surface from-60% to-transparent px-5 pt-6 pb-6">
        <Button
          size="lg"
          variant="brand"
          className="w-full rounded-xl"
          disabled={!loaded || preparing || starting}
          onClick={onStart}
        >
          {preparing || starting ? <LoaderCircle className="animate-spin" /> : <Mic />}
          {t("开始聆听", "Start listening")}
          <Kbd className="ml-1 bg-white/15 text-brand-fg shadow-none">L</Kbd>
        </Button>
        <PreflightList className="mt-3 px-1" />
        </div>
      </div>
    </div>
  );
}
