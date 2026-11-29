import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Group, Row, selectClass } from "@/components/ui/form-list";
import { AddService } from "./ai-services";
import { LibraryLocation } from "./library-location";
import { GlossMark } from "./gloss-mark";
import { api } from "@/lib/ai";
import { saveConfig } from "@/lib/config-client";
import { readLibrary } from "@/lib/library";
import { useTr, type UiLang } from "@/lib/i18n";
import { LANGUAGES, MEETING_LANGS, TARGET_LANGS, langLabel } from "@/lib/languages.mjs";
import { useGlossStore } from "@/lib/store";
import { startTour } from "@/lib/tour";
import { cn } from "@/lib/utils";

const optionLabel = (code: string, lang: UiLang) => {
  const native = LANGUAGES[code]?.native ?? code;
  const label = langLabel(code, lang);
  return native === label ? native : `${native} · ${label}`;
};

/**
 * The first start: your languages, one AI service, where meetings are saved,
 * then a tour of the example meeting. Shown once, when nothing has been set
 * up or saved yet.
 */
export function Welcome() {
  const { lang, tr: t } = useTr();
  const loaded = useGlossStore((s) => s.loaded);
  const config = useGlossStore((s) => s.config);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const asked = useRef(false);
  // Set by GLOSS_LIBRARY_DIR: shown, but not offered for change.
  const [fixedLibrary, setFixedLibrary] = useState(false);
  useEffect(() => {
    if (open) void readLibrary().then((info) => setFixedLibrary(info.fixed)).catch(() => {});
  }, [open]);
  useEffect(() => {
    if (!loaded || !config || asked.current) return;
    asked.current = true;
    if (config.onboarded || config.providers.length) return;
    // Someone with saved meetings is not new, whatever the settings say.
    void api<unknown[]>("/api/meetings")
      .then((meetings) => !meetings.length && setOpen(true))
      .catch(() => {});
  }, [loaded, config]);
  if (!open || !config) return null;

  const save = (patch: Parameters<typeof saveConfig>[0]) => void saveConfig(patch).catch(() => {});
  /** Closes the guide and goes on to the tour of the example meeting. */
  const finish = () => {
    setOpen(false);
    // The dialog gives the page back before the tour lights it.
    setTimeout(() => {
      if (!startTour()) save({ onboarded: true });
    }, 250);
  };
  const skip = () => {
    setOpen(false);
    save({ onboarded: true });
  };
  const steps = [t("语言", "Languages"), t("AI 服务", "AI service"), t("保存位置", "Save location")];
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        hideClose
        data-welcome={step + 1}
        className="max-h-[calc(100dvh/var(--ui-zoom,1)-2rem)] max-w-[640px] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0"
        // The guide is left by its own buttons, not by a stray click or key.
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <header className="flex items-center gap-3 border-b border-line px-6 py-4">
          <GlossMark className="size-7 shrink-0" />
          <div className="grid min-w-0 flex-1 gap-0.5">
            <DialogTitle className="text-[18px]">{t("欢迎使用 Gloss", "Welcome to Gloss")}</DialogTitle>
            <DialogDescription className="text-[13px]">
              {t(`三步准备好，然后带你看一场示例会议。第 ${step + 1} 步，共 ${steps.length} 步：${steps[step]}`, `Three steps to get ready, then a look at an example meeting. Step ${step + 1} of ${steps.length}: ${steps[step]}`)}
            </DialogDescription>
          </div>
          <span className="flex shrink-0 gap-1.5" aria-hidden>
            {steps.map((label, i) => (
              <span key={label} className={cn("h-1.5 w-6 rounded-full", i <= step ? "bg-brand" : "bg-surface-3")} />
            ))}
          </span>
        </header>
        <div className="min-h-0 overflow-y-auto px-6 py-5">
          {step === 0 && (
            <div className="grid gap-4">
              <p className="text-[15px] leading-relaxed text-muted">
                {t("Gloss 听会议、把对方说的话翻译成你的语言，并在有人提问时帮你准备回答。先告诉它两件事。", "Gloss listens to a meeting, translates what is said into your language and prepares answers when someone asks. Tell it two things first.")}
              </p>
              <Group>
                <Row label={t("你的语言", "Your language")} hint={t("译文、要点和会后整理都用它。", "Translations, notes and minutes are written in it.")}>
                  <select aria-label={t("你的语言", "Your language")} className={cn(selectClass, "w-auto max-w-full min-w-52 [field-sizing:content]")} value={config.targetLang} onChange={(e) => save({ targetLang: e.target.value })}>
                    {TARGET_LANGS.map((code) => (
                      <option key={code} value={code}>
                        {optionLabel(code, lang)}
                      </option>
                    ))}
                  </select>
                </Row>
                <Row label={t("常开会的语言", "Language of most meetings")} hint={t("之后每场会都可以在新会议页改。", "It can be changed for each meeting on the New meeting page.")}>
                  <select aria-label={t("常开会的语言", "Language of most meetings")} className={cn(selectClass, "w-auto max-w-full min-w-52 [field-sizing:content]")} value={config.meetingLang} onChange={(e) => save({ meetingLang: e.target.value })}>
                    {MEETING_LANGS.map((code) => (
                      <option key={code} value={code}>
                        {code === "auto" ? t("自动识别", "Auto-detect") : optionLabel(code, lang)}
                      </option>
                    ))}
                  </select>
                </Row>
              </Group>
            </div>
          )}
          {step === 1 && (
            <div className="grid gap-4">
              <p className="text-[15px] leading-relaxed text-muted">
                {t("翻译和回答由你自己的 AI 服务完成：连接一个，填上密钥。还没有密钥也没关系，可以先看示例，之后在「设置 → AI 服务」里添加。", "Translation and answers come from an AI service of your own: connect one and enter its key. No key yet? Look at the example first and add a service later under Settings → AI services.")}
              </p>
              <AddService onDone={() => setStep(2)} />
            </div>
          )}
          {step === 2 && (
            <div className="grid gap-4">
              <p className="text-[15px] leading-relaxed text-muted">
                {t("会议结束并保存后，每场会议是这里的一个文件夹：转写、会后整理和回答都是可以直接打开的 Markdown 文件。", "When a meeting is ended and saved, it becomes a folder here: the transcript, minutes and answers are Markdown files you can open directly.")}{" "}
                {fixedLibrary
                  ? t("这个位置由环境变量 GLOSS_LIBRARY_DIR 指定。", "This place is set by the GLOSS_LIBRARY_DIR environment variable.")
                  : t("想放在别处，现在就可以改，之后也可以在「设置 → 保存位置」里改。", "Choose another place now if you like, or later under Settings → Save location.")}
              </p>
              <LibraryLocation />
            </div>
          )}
        </div>
        <footer className="flex flex-wrap items-center gap-2 border-t border-line bg-elevated px-6 py-3">
          <Button variant="ghost" size="sm" data-action="skip-welcome" onClick={skip}>
            {t("跳过向导", "Skip the guide")}
          </Button>
          <div className="ml-auto flex gap-2">
            {step > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setStep(step - 1)}>
                {t("上一步", "Back")}
              </Button>
            )}
            {/* Straight to the example: meetings go to the default place until changed in Settings. */}
            {step === 1 && (
              <Button variant="secondary" size="sm" data-action="see-example" onClick={finish}>
                {t("先看看示例", "See the example first")}
              </Button>
            )}
            {step === 2 && (
              <Button variant="brand" size="sm" data-action="welcome-done" onClick={finish}>
                {t("完成，看看示例", "Done, show me the example")}
                <ArrowRight />
              </Button>
            )}
            {step === 0 && (
              <Button variant="brand" size="sm" data-action="welcome-next" onClick={() => setStep(1)}>
                {t("下一步", "Next")}
                <ArrowRight />
              </Button>
            )}
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
