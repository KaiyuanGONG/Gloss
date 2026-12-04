import { useEffect, useState } from "react";
import { CloudAlert, Database, FolderOpen, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Callout, Group, Row } from "@/components/ui/form-list";
import { Input } from "@/components/ui/input";
import { useTr } from "@/lib/i18n";
import { moveLibrary, openLibraryFolder, readLibrary, type LibraryInfo } from "@/lib/library";
import { native } from "@/lib/platform";

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
// The online version keeps meetings in the browser: there is no folder on a disk to show or change.
const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";

/**
 * Where saved meetings are kept: the current folder, opening it, and
 * choosing another one (the system's folder dialog in the desktop app, a
 * path typed in elsewhere). The change is saved at once. Online, they are
 * kept in the browser, and this says so.
 */
export function LibraryLocation({ onChanged }: { onChanged?: (info: LibraryInfo) => void }) {
  return isWebOnly ? <BrowserLibrary /> : <FolderLibrary onChanged={onChanged} />;
}

/** The online version: meetings and documents stay in this browser's own database. */
function BrowserLibrary() {
  const { tr: t } = useTr();
  return (
    <div className="grid gap-3" data-library-location="browser">
      <Group
        footer={t(
          "清除浏览器里这个网站的数据会把它们一起删掉；换浏览器或换设备时看不到这里的会议。",
          "Clearing this site's data in the browser deletes them too, and another browser or device does not see these meetings.",
        )}
      >
        <Row stack label={t("会议保存在", "Meetings are saved in")}>
          <p className="flex items-center gap-2 text-[15px] leading-6 text-fg" data-library-dir>
            <Database className="size-4 shrink-0 text-muted" />
            {t("当前浏览器的本地数据库（IndexedDB）", "This browser's local database (IndexedDB)")}
          </p>
        </Row>
        <p className="px-3.5 py-3 text-[13px] leading-[1.55] text-muted">
          {t(
            "在线版会议与资料保存在当前浏览器的本地数据库（IndexedDB）中，不会上传到服务器；可在会议库中随时导出 Markdown。",
            "In the online version, meetings and documents are kept in this browser's local database (IndexedDB) and are never uploaded to a server. Any meeting can be exported as Markdown from the meeting library.",
          )}
        </p>
      </Group>
    </div>
  );
}

function FolderLibrary({ onChanged }: { onChanged?: (info: LibraryInfo) => void }) {
  const { tr: t } = useTr();
  const [info, setInfo] = useState<LibraryInfo | null>(null);
  const [typing, setTyping] = useState(false);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void readLibrary()
      .then(setInfo)
      .catch(() => {});
  }, []);
  async function move(dir: string) {
    setBusy(true);
    try {
      const next = await moveLibrary(dir);
      setInfo(next);
      setTyping(false);
      onChanged?.(next);
      toast.success(t("之后保存的会议放在这里", "Meetings saved from now on go here"));
    } catch (e) {
      toast.error(errorText(e, t("更改失败", "Could not change it")));
    } finally {
      setBusy(false);
    }
  }
  async function change() {
    if (!native?.pickFolder) {
      setPath(info?.dir ?? "");
      return setTyping(true);
    }
    const chosen = await native.pickFolder(info?.dir).catch(() => null);
    if (chosen) await move(chosen);
  }
  if (!info)
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted">
        <LoaderCircle className="size-3.5 animate-spin" />
        {t("正在读取…", "Loading…")}
      </p>
    );
  return (
    <div className="grid gap-3" data-library-location>
      <Group
        footer={
          info.fixed
            ? t("这个位置由环境变量 GLOSS_LIBRARY_DIR 指定。", "This location is set by the GLOSS_LIBRARY_DIR environment variable.")
            : t("每场会议一个文件夹，里面是可以直接打开的 Markdown 文件。更改位置后，已经保存的会议留在原来的文件夹里，不会自动搬过去。", "One folder per meeting, with Markdown files you can open directly. After a change, meetings already saved stay in the old folder; they are not moved.")
        }
      >
        <Row stack label={t("会议保存在", "Meetings are saved in")}>
          <p className="font-mono text-[13px] leading-5 break-all text-fg" data-library-dir>
            {info.dir}
          </p>
        </Row>
        <div className="flex flex-wrap gap-2 px-3.5 py-2.5">
          <Button
            variant="secondary"
            size="sm"
            data-action="open-library"
            onClick={() => void openLibraryFolder().catch((e) => toast.error(errorText(e, t("打不开", "Could not open it"))))}
          >
            <FolderOpen />
            {t("打开文件夹", "Open folder")}
          </Button>
          {!info.fixed && (
            <Button variant="secondary" size="sm" data-action="change-library" disabled={busy} onClick={() => void change()}>
              {t("更改", "Change")}
            </Button>
          )}
          {!info.fixed && info.custom && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void move("")}>
              {t("恢复默认位置", "Back to the default")}
            </Button>
          )}
        </div>
        {typing && (
          <form
            className="grid gap-2 px-3.5 py-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              void move(path.trim());
            }}
          >
            <Input
              autoFocus
              data-field="library-path"
              aria-label={t("文件夹路径", "Folder path")}
              value={path}
              spellCheck={false}
              placeholder={info.defaultDir}
              onChange={(e) => setPath(e.target.value)}
            />
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 text-[13px] text-faint">{t("填完整路径；文件夹不存在会新建。", "Enter a full path; the folder is created if it is not there.")}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setTyping(false)}>
                {t("取消", "Cancel")}
              </Button>
              <Button type="submit" variant="brand" size="sm" data-action="use-folder" disabled={busy || !path.trim()}>
                {busy && <LoaderCircle className="animate-spin" />}
                {t("使用这个文件夹", "Use this folder")}
              </Button>
            </div>
          </form>
        )}
      </Group>
      {info.synced && (
        <div data-library-synced>
          <Callout tone="warn">
            <CloudAlert />
            <span>{t("这个文件夹可能会被同步到云端。", "This folder may be synced to the cloud.")}</span>
          </Callout>
        </div>
      )}
    </div>
  );
}
