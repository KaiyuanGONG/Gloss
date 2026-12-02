import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/ai";
import { saveConfig } from "@/lib/config-client";
import { useTr } from "@/lib/i18n";
import { hasSavableContent } from "@/lib/history";
import { formatBytes, readLibrary } from "@/lib/library";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/** true: saved; `pictures`: saved without that many screenshots, so still open; false: not saved. */
export type SaveOutcome = boolean | { pictures: number };

/**
 * Ending a meeting: it is saved to the library as a folder, with its
 * screenshots only when asked for, and a new meeting begins.
 */
export function EndMeetingDialog({
  open,
  onOpenChange,
  onSave,
  onCancelSave,
  onDiscard,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (saveScreens: boolean, skipMinutes: boolean, forcePartial?: boolean) => Promise<SaveOutcome>;
  onCancelSave?: () => void;
  onDiscard: (saved?: boolean) => Promise<boolean>;
}) {
  const { tr: t } = useTr();
  const preferred = useGlossStore((s) => !!s.config?.saveScreens);
  // Questions that were never answered, screens that were never read: nothing the library keeps.
  const savable = useGlossStore(hasSavableContent);
  const [keep, setKeep] = useState(preferred);
  const [remember, setRemember] = useState(false);
  const [saving, setSaving] = useState(false);
  const [archived, setArchived] = useState(false);
  const [failed, setFailed] = useState(false);
  // Screenshots that could not be copied on the last try.
  const [pictures, setPictures] = useState(0);
  const minutesFailed = useGlossStore((s) => s.minutes?.status === "error");
  const [skipMinutes, setSkipMinutes] = useState(false);
  const [forcePartial, setForcePartial] = useState(false);
  const [sizes, setSizes] = useState<{ count: number; bytes: number } | null>(null);
  const [dir, setDir] = useState("");
  useEffect(() => {
    if (!open) return;
    setKeep(preferred);
    setRemember(false);
    setFailed(false);
    setPictures(0);
    setArchived(false);
    setSkipMinutes(false);
    setForcePartial(false);
    setSizes(null);
    const screens = useGlossStore.getState().screens.map(({ id, status, repeatOf, ocr }) => ({ id, status, repeatOf, ocr }));
    void api<{ count: number; bytes: number }>("/api/screens/sizes", { method: "POST", body: JSON.stringify({ screens }) })
      .then(setSizes)
      .catch(() => setSizes({ count: 0, bytes: 0 }));
    void readLibrary()
      .then((info) => setDir(info.dir))
      .catch(() => {});
  }, [open]);
  const none = sizes?.count === 0;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-md" hideClose data-end-meeting>
        <DialogHeader className="pr-0">
          <DialogTitle>{t("结束这场会议？", "End this meeting?")}</DialogTitle>
          <DialogDescription>
            {savable
              ? t(
                  "转写、画面文字、小结、回答和会后整理会存进会议库的一个文件夹，之后可以回放、搜索原话、跨会议提问。资料库、术语表和设置都会保留。",
                  "The transcript, screen text, notes, answers and minutes go into a folder of the meeting library, where you can replay the meeting, search it and ask across meetings. Documents, glossary and settings stay as they are.",
                )
              : t(
                  "没有可保存的内容：没有转写，没有识别出的画面，也没有完成的回答。可以清空，开始新会议。",
                  "There is nothing to save: no transcript, no screen that was read and no finished answer. You can clear it and start a new meeting.",
                )}
          </DialogDescription>
        </DialogHeader>
        {savable && dir && <p className="font-mono text-[12px] leading-5 break-all text-faint">{dir}</p>}
        <div className={cn("grid gap-1 rounded-xl bg-surface-2 px-3.5 py-2.5", !savable && "hidden")}>
          <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[15px] text-fg">
            <input
              type="checkbox"
              data-save-screens
              className="size-4 shrink-0 accent-[var(--brand)]"
              checked={keep && !none}
              disabled={none || saving}
              onChange={(e) => setKeep(e.target.checked)}
            />
            <span>
              {none
                ? t("本场没有可以保存的画面截图", "This meeting has no screenshots to keep")
                : sizes
                  ? t(`保存本场画面截图（${sizes.count} 张，约 ${formatBytes(sizes.bytes)}）`, `Keep this meeting's screenshots (${sizes.count}, about ${formatBytes(sizes.bytes)})`)
                  : t("保存本场画面截图", "Keep this meeting's screenshots")}
            </span>
          </label>
          {!none && (
            <label className="flex min-h-8 cursor-pointer items-center gap-2.5 pl-[26px] text-[13px] text-muted">
              <input type="checkbox" data-remember className="size-4 shrink-0 accent-[var(--brand)]" checked={remember} disabled={saving} onChange={(e) => setRemember(e.target.checked)} />
              {t("记住我的选择", "Remember my choice")}
            </label>
          )}
        </div>
        {saving && <p role="status">{t("正在收尾，处理已收到的发言并保存…", "Finishing the transcript and saving…")}</p>}
        {failed && !saving && <p role="alert">{archived
          ? t("会议已保存。请重试清理本场资料，再开始新会议。", "The meeting was saved. Retry clearing its documents to start a new one.")
          : pictures
            ? t(
                `有 ${pictures} 张截图没能存进会议文件夹。会议和截图都还在这里。可以重试，或取消勾选截图、只保存文字。`,
                `${pictures === 1 ? "1 screenshot" : `${pictures} screenshots`} could not be copied into the meeting's folder. The meeting and its screenshots are still here. Retry, or untick the screenshots to save the text only.`,
              )
            : t("当前会议仍保留，可以重试。", "The meeting is still open. Retry when you're ready.")}</p>}
        {failed && !archived && !pictures && minutesFailed &&
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={skipMinutes} disabled={saving} onChange={(e) => setSkipMinutes(e.target.checked)} />
            {t("跳过会后整理，保存已完成的会议内容", "Skip minutes and save the completed meeting content")}
          </label>}
        {failed && !archived && !pictures && !minutesFailed &&
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={forcePartial} disabled={saving} onChange={(e) => setForcePartial(e.target.checked)} />
            {t("直接保存已有内容（跳过未完成收尾）", "Save completed content now (skip unfinished tail)")}
          </label>}
        <DialogFooter className="pt-1">
          <Button
            variant="ghost"
            disabled={saving}
            size="sm"
            className="mr-auto text-danger hover:bg-danger/10 hover:text-danger"
            onClick={async () => {
              setSaving(true);
              try {
                if (await onDiscard()) onOpenChange(false);
                else setFailed(true);
              } finally { setSaving(false); }
            }}
          >
            {savable ? t("不保存，直接清空", "Discard") : t("清空", "Clear")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={saving && !onCancelSave}
            onClick={() => {
              if (saving) onCancelSave?.();
              else onOpenChange(false);
            }}
          >
            {saving ? t("取消等待", "Cancel waiting") : t("取消", "Cancel")}
          </Button>
          {savable && (
          <Button
            variant="brand"
            size="sm"
            autoFocus
            disabled={saving}
            data-action="save-meeting"
            onClick={async () => {
              const screens = keep && !none;
              setSaving(true);
              try {
                if (!archived) {
                  const outcome = await onSave(screens, skipMinutes, forcePartial);
                  if (outcome !== true) {
                    setPictures(typeof outcome === "object" ? outcome.pictures : 0);
                    setFailed(true);
                    return;
                  }
                }
                setArchived(true);
                if (!await onDiscard(true)) { setFailed(true); return; }
                if (remember && screens !== preferred) void saveConfig({ saveScreens: screens }).catch(() => {});
                onOpenChange(false);
              } finally {
                setSaving(false);
              }
            }}
          >
            {archived ? t("重试开始新会议", "Retry starting a new meeting") : failed ? t("重试保存", "Retry save") : t("保存并开始新会议", "Save and start new")}
          </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
