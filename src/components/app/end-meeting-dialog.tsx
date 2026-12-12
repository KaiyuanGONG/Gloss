import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/ai";
import { saveConfig } from "@/lib/config-client";
import { useTr } from "@/lib/i18n";
import { hasSavableContent } from "@/lib/history";
import { formatBytes, readLibrary } from "@/lib/library";
import { recordingSize } from "@/lib/meeting-recorder";
import { isWebOnly } from "@/lib/platform";
import { useActions } from "@/hooks/meeting-context";
import { isV2SpeechPipeline } from "@/hooks/use-meeting";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * true: saved; `pictures`: saved without that many screenshots, so still open;
 * `audio`: saved without its recording, so still open; false: not saved.
 */
export type SaveOutcome = boolean | { pictures: number } | { audio: true };

/**
 * Ending a meeting: it is saved to the library as a folder, with its
 * screenshots and its recording only when asked for, and a new meeting begins.
 * A recording that is not kept is deleted when the meeting is cleared.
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
  onSave: (saveScreens: boolean, skipMinutes: boolean, forcePartial?: boolean, saveAudio?: boolean) => Promise<SaveOutcome>;
  onCancelSave?: () => void;
  onDiscard: (saved?: boolean) => Promise<boolean>;
}) {
  const { tr: t } = useTr();
  const { reclusterSpeakers } = useActions();
  const v2Enabled = useGlossStore((s) => isV2SpeechPipeline(s.config));
  const speakerCount = useGlossStore((s) => Object.keys(s.speakers).length);
  const [reclustering, setReclustering] = useState(false);
  const preferred = useGlossStore((s) => !!s.config?.saveScreens);
  const preferredAudio = useGlossStore((s) => !!s.config?.saveAudio);
  // Questions that were never answered, screens that were never read: nothing the library keeps.
  const hasContent = useGlossStore(hasSavableContent);
  const [keep, setKeep] = useState(preferred);
  const [keepAudio, setKeepAudio] = useState(preferredAudio);
  // The recording made during the meeting, on this device: how large it is.
  const [recording, setRecording] = useState<{ bytes: number; seconds: number; atFileLimit?: boolean } | null>(null);
  // The recording could not be saved on the last try.
  const [audioFailed, setAudioFailed] = useState(false);
  const [remember, setRemember] = useState(false);
  const [saving, setSaving] = useState(false);
  const [archived, setArchived] = useState(false);
  const [failed, setFailed] = useState(false);
  // Screenshots that could not be copied on the last try.
  const [pictures, setPictures] = useState(0);
  const autoMinutes = useGlossStore((s) => s.config?.autoMinutes ?? true);
  const [skipMinutes, setSkipMinutes] = useState(false);
  const [forcePartial, setForcePartial] = useState(false);
  const [sizes, setSizes] = useState<{ count: number; bytes: number } | null>(null);
  const [dir, setDir] = useState("");
  useEffect(() => {
    if (!open) return;
    setKeep(preferred);
    setKeepAudio(preferredAudio);
    setRemember(false);
    setFailed(false);
    setPictures(0);
    setAudioFailed(false);
    setRecording(null);
    let active = true;
    void recordingSize(useGlossStore.getState().meetingId).then((size) => {
      if (active) setRecording(size);
    });
    setArchived(false);
    setSkipMinutes(!autoMinutes);
    setForcePartial(false);
    setSizes(null);
    const screens = useGlossStore.getState().screens.map(({ id, status, repeatOf, ocr }) => ({ id, status, repeatOf, ocr }));
    void api<{ count: number; bytes: number }>("/api/screens/sizes", { method: "POST", body: JSON.stringify({ screens }) })
      .then(setSizes)
      .catch(() => setSizes({ count: 0, bytes: 0 }));
    void readLibrary()
      .then((info) => setDir(info.dir))
      .catch(() => {});
    return () => { active = false; };
  }, [open]);
  const none = sizes?.count === 0;
  const noAudio = !recording || recording.bytes === 0;
  const savable = hasContent || !noAudio;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-md" hideClose data-end-meeting>
        <DialogHeader className="pr-0">
          <DialogTitle>{t("结束这场会议？", "End this meeting?")}</DialogTitle>
          <DialogDescription>
            {hasContent
              ? t(
                  "会议记录和你勾选的截图、录音会先保存到会议库。你也可以在回放里生成会后整理。",
                  "Your meeting record, plus the screenshots and recording you tick, are saved to the library first. You can also generate minutes from the replay.",
                )
              : !recording
                ? t("正在检查录音…", "Checking the recording…")
              : !noAudio
                ? t("还没有文字记录。勾选保存录音后，可以在会议库回放原音。清空会删除录音。", "No text was captured. Select the recording to keep it for replay in the library. Discarding deletes it.")
              : t(
                  "没有可保存的内容：没有转写，没有识别出的画面，也没有完成的回答。可以清空，开始新会议。",
                  "There is nothing to save: no transcript, no screen that was read and no finished answer. You can clear it and start a new meeting.",
                )}
          </DialogDescription>
        </DialogHeader>
        {savable && dir && <p className="font-mono text-[12px] leading-5 break-all text-faint">{dir}</p>}
        {hasContent && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!skipMinutes} disabled={saving} onChange={(e) => setSkipMinutes(!e.target.checked)} />
          {t("保存后在后台生成会后整理", "Generate minutes in the background after saving")}
        </label>}
        <div className={cn("grid gap-1 rounded-xl bg-surface-2 px-3.5 py-2.5", !savable && "hidden")}>
          {hasContent && <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[15px] text-fg">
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
          </label>}
          <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[15px] text-fg">
            <input
              type="checkbox"
              data-save-audio
              className="size-4 shrink-0 accent-[var(--brand)]"
              checked={keepAudio && !noAudio}
              disabled={noAudio || saving}
              onChange={(e) => setKeepAudio(e.target.checked)}
            />
            <span>
              {!recording
                ? t("正在检查录音…", "Checking the recording…")
                : noAudio
                ? t("本场没有可以保存的录音", "This meeting has no recording to keep")
                : recording
                  ? t(`保存本场录音（约 ${formatBytes(recording.bytes)}）`, `Keep this meeting's recording (about ${formatBytes(recording.bytes)})`)
                  : t("保存本场录音", "Keep this meeting's recording")}
            </span>
          </label>
          {recording?.atFileLimit && (
            <p role="alert" className="text-sm text-danger">
              {t("已达到本场录音文件数量上限。请先保存已有录音，再开始新会议。", "This meeting reached its recording file limit. Save the existing recording before starting a new meeting.")}
            </p>
          )}
          {hasContent && !noAudio && (
            <p className="-mt-1 pl-[26px] text-[12px] leading-[1.45] text-faint">
              {isWebOnly
                ? t("只存进这个浏览器的会议库，回放时可以点每句话听原音；不勾选则结束后立即删除。", "Kept only in this browser's library, where the replay plays each line's original audio. Unticked, it is deleted when the meeting ends.")
                : t("只存进本机这场会议的文件夹，回放时可以点每句话听原音；不勾选则结束后立即删除。", "Kept only in this meeting's folder on this computer, where the replay plays each line's original audio. Unticked, it is deleted when the meeting ends.")}
            </p>
          )}
          {(!none || !noAudio) && (
            <label className="flex min-h-8 cursor-pointer items-center gap-2.5 pl-[26px] text-[13px] text-muted">
              <input type="checkbox" data-remember className="size-4 shrink-0 accent-[var(--brand)]" checked={remember} disabled={saving} onChange={(e) => setRemember(e.target.checked)} />
              {t("记住我的选择", "Remember my choice")}
            </label>
          )}
        </div>
        {saving && <p role="status">{t("正在收尾，处理已收到的发言并保存…", "Finishing the transcript and saving…")}</p>}
        {failed && !saving && <p role="alert">{archived
          ? t("会议已保存。请重试清理本场资料，再开始新会议。", "The meeting was saved. Retry clearing its documents to start a new one.")
          : audioFailed
            ? t(
                "录音未能保存，会议仍然打开。请重试保存，或取消后检查录音。",
                "The recording was not saved. Your meeting is still open. Retry, or cancel to check the recording.",
              )
          : pictures
            ? t(
                `有 ${pictures} 张截图没能存进会议文件夹。会议和截图都还在这里。可以重试，或取消勾选截图、只保存文字。`,
                `${pictures === 1 ? "1 screenshot" : `${pictures} screenshots`} could not be copied into the meeting's folder. The meeting and its screenshots are still here. Retry, or untick the screenshots to save the text only.`,
              )
            : t("当前会议仍保留，可以重试。", "The meeting is still open. Retry when you're ready.")}</p>}
        {failed && !archived && !pictures && !audioFailed &&
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={forcePartial} disabled={saving} onChange={(e) => setForcePartial(e.target.checked)} />
            {t("直接保存已有内容（跳过未完成收尾）", "Save completed content now (skip unfinished tail)")}
          </label>}
        <DialogFooter className="pt-1">
          <Button
            variant="ghost"
            disabled={saving || !recording}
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
          {savable && v2Enabled && speakerCount > 1 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={saving || reclustering}
              data-action="recluster-speakers"
              onClick={async () => {
                setReclustering(true);
                try {
                  await reclusterSpeakers();
                } finally {
                  setReclustering(false);
                }
              }}
            >
              {t("复查说话人", "Review speakers")}
            </Button>
          )}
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
            disabled={saving || !recording || (!hasContent && !keepAudio)}
            data-action="save-meeting"
            onClick={async () => {
              const screens = hasContent && keep && !none;
              const audio = keepAudio && !noAudio;
              setSaving(true);
              try {
                if (!archived) {
                  const outcome = await onSave(screens, !hasContent || skipMinutes, forcePartial, audio);
                  if (outcome !== true) {
                    setPictures(typeof outcome === "object" && "pictures" in outcome ? outcome.pictures : 0);
                    setAudioFailed(typeof outcome === "object" && "audio" in outcome);
                    setFailed(true);
                    return;
                  }
                }
                setArchived(true);
                if (!await onDiscard(true)) { setFailed(true); return; }
                if (remember) {
                  const patch = {
                    ...(hasContent && !none && screens !== preferred ? { saveScreens: screens } : {}),
                    ...(!noAudio && audio !== preferredAudio ? { saveAudio: audio } : {}),
                  };
                  if (Object.keys(patch).length) void saveConfig(patch).catch(() => {});
                }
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
