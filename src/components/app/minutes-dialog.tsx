import { useEffect, useState } from "react";
import {
  CalendarClock,
  Check,
  CircleHelp,
  Copy,
  LoaderCircle,
  Mail,
  NotebookPen,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SCENE_IDS, presetLabel } from "@/lib/scenes.mjs";
import { selectClass } from "@/components/ui/form-list";
import { Segmented } from "@/components/ui/segmented";
import { useActions } from "@/hooks/meeting-context";
import { formatCost } from "@/lib/ai";
import { tr, useTr } from "@/lib/i18n";
import { langLabel } from "@/lib/languages.mjs";
import { displayMinutes, minutesMarkdown, ownerLabel, type MinutesData } from "@/lib/minutes.mjs";
import { useGlossStore } from "@/lib/store";
import { formatClock } from "@/lib/utils";

/** Scrolls the transcript to the sentence said at "HH:MM:SS". */
export function focusLine(time: string) {
  const { utterances } = useGlossStore.getState();
  const hit =
    utterances.find((u) => formatClock(u.at) === time) ??
    utterances.find((u) => formatClock(u.at).slice(0, 5) === time.slice(0, 5));
  if (hit)
    useGlossStore.setState({
      focusUtteranceId: hit.id,
      minutesOpen: false,
      answersOpen: false,
      screensOpen: false,
    });
  else toast.message(tr("转写里没有找到这一句。", "That line isn't in the transcript."));
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  const { tr: t } = useTr();
  const [done, setDone] = useState(false);
  return (
    <Button
      size="xs"
      variant="quiet"
      onClick={() =>
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1600);
          })
          .catch(() => toast.error(t("复制失败", "Could not copy")))
      }
    >
      {done ? <Check /> : <Copy />}
      {done ? t("已复制", "Copied") : (label ?? t("复制", "Copy"))}
    </Button>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  return <span className="font-mono tabular-nums">{Math.round((now - since) / 1000)}s</span>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="text-[13px] font-semibold text-muted">{title}</h3>
      {children}
    </section>
  );
}

/** The languages a meeting was held and translated in; "" when not known. */
export type MinutesLangs = { meeting: string; target: string };
function Email({ data, langs }: { data: MinutesData; langs?: MinutesLangs }) {
  const { lang, tr: t } = useTr();
  // A saved meeting says its own languages; today's settings may differ.
  const configMeeting = useGlossStore((s) => s.config?.meetingLang ?? "en");
  const configTarget = useGlossStore((s) => s.config?.targetLang ?? "zh");
  const meetingLang = langs ? langs.meeting || "auto" : configMeeting;
  const targetLang = langs ? langs.target : configTarget;
  const same = data.emailTranslation.body === data.email.body || !data.emailTranslation.body;
  const [which, setWhich] = useState<"original" | "translation">("original");
  const mail = which === "translation" && !same ? data.emailTranslation : data.email;
  const full = `${mail.subject}\n\n${mail.body}`;
  return (
    <div className="rounded-xl bg-surface dark:bg-white/[0.04] p-3.5 shadow-[0_0_0_1px_var(--line)]">
      <div className="flex flex-wrap items-center gap-1.5">
        {!same && (
          <Segmented
            size="sm"
            label={t("邮件语言", "Email language")}
            value={which}
            onChange={setWhich}
            options={[
              {
                value: "original",
                label: t(
                  `发送用（${meetingLang === "auto" ? "会议语言" : langLabel(meetingLang, lang)}）`,
                  `To send (${meetingLang === "auto" ? "meeting language" : langLabel(meetingLang, lang)})`,
                ),
              },
              {
                value: "translation",
                label: targetLang ? t(`对照（${langLabel(targetLang, lang)}）`, `Reference (${langLabel(targetLang, lang)})`) : t("对照", "Reference"),
              },
            ]}
          />
        )}
        <div className="ml-auto flex gap-0.5">
          <CopyButton text={full} label={t("复制邮件", "Copy email")} />
          <Button size="xs" variant="quiet" asChild>
            <a
              href={`mailto:?subject=${encodeURIComponent(data.email.subject)}&body=${encodeURIComponent(data.email.body)}`}
            >
              <Mail />
              {t("用邮件打开", "Open in Mail")}
            </a>
          </Button>
        </div>
      </div>
      <p className="mt-2.5 text-[15px] font-medium">{mail.subject}</p>
      <p className="mt-1.5 text-[15px] leading-7 whitespace-pre-wrap text-fg/90">{mail.body}</p>
    </div>
  );
}

/** The minutes as they are read; `onLine` finds the sentence an action item points at. */
export function MinutesBody({ data, onLine = focusLine, langs }: { data: MinutesData; onLine?: (time: string) => void; langs?: MinutesLangs }) {
  const { lang, tr: t } = useTr();
  return (
    <div className="grid gap-5">
      {data.summary.length > 0 && (
        <Section title={t("概要", "Summary")}>
          <ul className="grid gap-1.5 text-[15px] leading-6">
            {data.summary.map((s, i) => (
              <li key={i} className="flex gap-2">
                <span className="text-faint">·</span>
                {s}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {data.decisions.length > 0 && (
        <Section title={t("决定", "Decisions")}>
          <ul className="grid gap-1.5 text-[15px] leading-6">
            {data.decisions.map((s, i) => (
              <li key={i} className="flex gap-2">
                <Check className="mt-1 size-3.5 shrink-0 text-live" />
                {s}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title={t(`行动项（${data.actions.length}）`, `Action items (${data.actions.length})`)}>
        {data.actions.length ? (
          <ul className="grid gap-1.5">
            {data.actions.map((a, i) => (
              <li key={i} className="flex flex-wrap items-start gap-2 rounded-xl bg-surface dark:bg-white/[0.04] px-3 py-2 text-[15px] leading-6 shadow-[0_0_0_1px_var(--line)]">
                <Badge variant={/^me$/i.test(a.owner) ? "brand" : "default"} className="mt-0.5">
                  {ownerLabel(a.owner, lang)}
                </Badge>
                <span className="min-w-0 flex-1">{a.task}</span>
                {(a.due || a.dueText) && (
                  <span className="inline-flex items-center gap-1 text-[13px] text-warn" title={a.dueText}>
                    <CalendarClock className="size-3.5" />
                    {a.due || a.dueText}
                  </span>
                )}
                {a.at && (
                  <button
                    type="button"
                    title={t("在转写里找到这一句", "Find this line in the transcript")}
                    onClick={() => onLine(a.at)}
                    className="font-mono text-[12px] text-faint underline-offset-2 hover:text-fg hover:underline"
                  >
                    {a.at}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[15px] text-muted">{t("没有明确的待办。", "No clear action items.")}</p>
        )}
      </Section>
      {data.open.length > 0 && (
        <Section title={t("待解决的问题", "Open questions")}>
          <ul className="grid gap-1.5 text-[15px] leading-6">
            {data.open.map((s, i) => (
              <li key={i} className="flex gap-2">
                <CircleHelp className="mt-1 size-3.5 shrink-0 text-faint" />
                {s}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {data.email.body && (
        <Section title={t("跟进邮件", "Follow-up email")}>
          <Email data={data} langs={langs} />
        </Section>
      )}
    </div>
  );
}

export function MinutesDialog() {
  const { makeMinutes } = useActions();
  const { lang, tr: t } = useTr();
  const open = useGlossStore((s) => s.minutesOpen);
  const minutes = useGlossStore((s) => s.minutes);
  const lines = useGlossStore((s) => s.utterances.length);
  const listening = useGlossStore((s) => s.listening);
  const deepModel = useGlossStore((s) => s.config?.resolved.deep?.model);
  const template = useGlossStore(s => s.minutesTemplate);
  const scene = useGlossStore(s => s.config?.scene ?? "general");
  const pending = minutes?.status === "pending";
  const speakers = useGlossStore(s => s.speakers);
  const data = minutes?.data ? displayMinutes(minutes.data, speakers, lang) : undefined;
  return (
    <Dialog open={open} onOpenChange={(v) => useGlossStore.setState({ minutesOpen: v })}>
      <DialogContent className="flex max-h-[calc(90dvh/var(--ui-zoom,1))] max-w-2xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{data?.title || t("会后整理", "Minutes")}</DialogTitle>
          <DialogDescription>
            {t(
              "概要、决定、行动项（负责人和截止日期）和一封双语跟进邮件。停止聆听后自动生成，也可以随时手动生成。",
              "Summary, decisions, action items (owner and due date) and a bilingual follow-up email. Made when listening stops, or whenever you ask.",
            )}
          </DialogDescription>
        </DialogHeader>
        <label className="flex flex-wrap items-center gap-2 text-sm text-muted">
          {t("纪要和邮件模板", "Minutes and email template")}
          <select className={selectClass} value={template ?? ""} disabled={pending}
            onChange={(e) => useGlossStore.setState({ minutesTemplate: e.target.value || undefined })}>
            <option value="">{t("跟随会议场景", "Use meeting scene")} · {presetLabel(scene, lang)}</option>
            {SCENE_IDS.map(id => <option value={id} key={id}>{presetLabel(id, lang)}</option>)}
          </select>
        </label>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1">
          {pending && (
            <p className="swap-in mb-4 flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-[15px] text-muted">
              <LoaderCircle className="size-4 animate-spin" />
              {data ? t("正在更新会后整理", "Updating the minutes") : t("正在整理整场会议", "Writing up the whole meeting")}
              {t("，通常 15–40 秒 · ", ", usually 15–40 s · ")}
              <Elapsed since={minutes.at} />
            </p>
          )}
          {minutes?.status === "error" && (
            <p className="mb-4 rounded-xl bg-danger/10 px-3 py-2 text-[15px] text-danger">{minutes.error}</p>
          )}
          {data ? (
            <MinutesBody data={data} />
          ) : (
            !pending && (
              <div className="grid justify-items-start gap-3 py-6">
                <p className="text-[15px] leading-7 text-muted">
                  {lines >= 2
                    ? t(
                        `会用深度模型（${deepModel ?? "未设置"}）读完整场会议的转写、画面和小结，一次请求。`,
                        `The deep model (${deepModel ?? "not set"}) reads the whole transcript, screens and notes in one request.`,
                      )
                    : t("会议里还没有足够的内容。", "There isn't enough in the meeting yet.")}
                </p>
              </div>
            )
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          {minutes?.status === "ready" && (
            <span className="truncate font-mono text-[12px] text-faint" title={minutes.model}>
              {formatClock(minutes.at).slice(0, 5)} · {((minutes.totalMs ?? 0) / 1000).toFixed(1)}s
              {minutes.usage?.cost !== undefined ? ` · ${formatCost(minutes.usage.cost)}` : ""}
              {minutes.model ? ` · ${minutes.model}` : ""}
            </span>
          )}
          <div className="ml-auto flex gap-2">
            {data && <CopyButton text={minutesMarkdown(data, lang)} label={t("复制全部", "Copy all")} />}
            <Button
              size="sm"
              variant={data ? "secondary" : "brand"}
              disabled={pending || lines < 2}
              title={listening ? t("会议还在进行，会整理到目前为止的内容", "The meeting is still on; this covers it so far") : undefined}
              onClick={() => void makeMinutes()}
            >
              {data ? <RotateCcw /> : <NotebookPen />}
              {data ? t("重新生成", "Make again") : t("生成会后整理", "Make minutes")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
