import { driver, type Driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import { flushSync } from "react-dom";
import { showStarPrompt } from "@/components/app/star-prompt";
import { resolvedUiLang, useAppearance } from "./appearance";
import { saveConfig } from "./config-client";
import { tr } from "./i18n";
import { enterSample, leaveSample, showSample } from "./sample-meeting";
import { useGlossStore } from "./store";

type Translate = (zh: string, en: string) => string;

export function invitationGuide(t: Translate) {
  return t(
    "填入邀请码或邀请链接，就能免配置体验 7 天，从首次激活起计。手动提问默认使用邀请的联网额度。Gloss 普通和直连邀请默认用 Tavily，大陆邀请默认用 DeepSeek。随时可以换用自己的 API Key。",
    "Use your invite code or invitation link for 7 days from first activation, with no API Key setup. Manual questions use the invitation’s web search allowance by default. Gloss Standard and Direct invitations default to Tavily, and Mainland invitations default to DeepSeek. You can switch to your own API Key at any time.",
  );
}

/** Shared by the first-run example and the read-only guide inside Settings. */
export function meetingGuide(t: Translate) {
  return [
    { anchor: "start", title: t("从这里开始", "Start here"), description: t(
      "新会议先选声音来源和会议语言。线下选麦克风，线上可收电脑和自己的声音。英法混讲可选「英语＋法语」，然后点「开始」。",
      "Choose the audio source and meeting language. Use the microphone in person or capture computer audio and your microphone online. For a bilingual meeting choose English + French, then press Start.",
    ) },
    { anchor: "transcript", title: t("字幕", "Captions"), description: t(
      "原话和译文逐句出现在转写栏。想听译文，戴上耳机，点字幕栏的耳机按钮。旁边的「选择同传音色」可以试听和调语速。",
      "The transcript shows each line and its translation. To hear the translation, put on headphones and turn on the headphones button. Choose interpretation voice beside it to preview a voice and adjust its speed.",
    ) },
    { anchor: "answers", title: t("回答", "Answers"), description: t(
      "开会前可选只看字幕、点到我时给一句回应，或对每个问题给回答。会中也能在回答栏自己提问，用「联网」切换这次提问的网页查询。",
      "Before starting, choose captions only, replies when addressed, or answers to every question. You can also ask in the answers panel and use Web to switch search on or off for your question.",
    ) },
    { anchor: "share", title: t("共享画面", "Share screen"), description: t(
      "点「共享画面」，选好窗口和范围。在浏览器里分享声音时记得勾选音频。问到图表时会使用对应画面；停止共享后仍可打开「画面」回看。",
      "Share a window and choose the area to read. In a browser, select the audio checkbox to include sound. Visual questions use the relevant screen. Open Screens to review captures after sharing stops.",
    ) },
    { anchor: "end", title: t("结束并保存", "End and save"), description: t(
      "要休息一下，点「暂停」。散会后点「结束」保存字幕、画面记录和回答。会后整理单独生成，需要时可到会议库补生成。",
      "Press Pause for a break. End the meeting to save captions, screen records and answers. Minutes are generated separately and can be requested again in the library.",
    ) },
  ];
}

let active: Driver | null = null;
export const tourRunning = () => !!active?.isActive();

function visibleTarget(selector: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).find((element) => {
    if (getComputedStyle(element).visibility !== "visible") return false;
    const { width, height } = element.getBoundingClientRect();
    return element.offsetParent !== null || (width > 0 && height > 0);
  });
}

/**
 * Starts the tour on the example meeting. Returns false when it cannot start
 * (a meeting is being listened to).
 */
export function startTour() {
  if (tourRunning()) return true;
  const lang = resolvedUiLang(useAppearance.getState().uiLang);
  if (!enterSample(lang)) return false;
  // Commit the example layout before checking its responsive controls.
  flushSync(() => {
    showSample(lang);
    useGlossStore.setState({ view: "meeting" });
  });
  const steps = meetingGuide(tr).flatMap(({ anchor, title, description }): DriveStep[] => {
    const target = visibleTarget(`[data-tour="${anchor}"]`);
    const photo = !target && anchor === "share" ? visibleTarget("header [data-photo]") : undefined;
    const element = target ?? photo;
    if (!element) return [];
    return [{
      element,
      ...(anchor === "answers" && { onHighlightStarted: () => useGlossStore.setState({ answersOpen: true }) }),
      popover: {
        title: photo ? tr("拍照", "Take a photo") : title,
        description: photo
          ? tr("点顶栏的拍照按钮，拍下课件、讲义或白板。识别出的内容会插入转写记录，也能在「画面」里回看。", "Use the photo button in the toolbar to capture a slide, handout or whiteboard. Gloss adds the recognized text to the transcript, and you can revisit the photo in Screens.")
          : description,
        side: anchor === "answers" ? "left" : anchor === "transcript" ? "right" : "bottom",
        align: anchor === "answers" || anchor === "transcript" ? "start" : "end",
      },
    }];
  });
  if (!steps.length) {
    leaveSample();
    return false;
  }
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let doneButton: HTMLButtonElement | undefined;
  let clickedDone = false;
  // Driver also reports "done" for ArrowRight and handles its buttons at document capture.
  const recordDoneClick = (event: MouseEvent) => {
    clickedDone = !!doneButton && !doneButton.disabled && event.composedPath().includes(doneButton);
  };
  const tour = driver({
    animate: !still,
    smoothScroll: !still,
    allowClose: true,
    overlayClickBehavior: "none",
    // The example is for looking at: its buttons do nothing during the tour.
    disableActiveInteraction: true,
    stagePadding: 6,
    stageRadius: 12,
    popoverClass: "gloss-tour",
    showButtons: ["next", "close"],
    showProgress: true,
    progressText: "{{current}} / {{total}}",
    nextBtnText: tr("下一步", "Next"),
    doneBtnText: tr("完成", "Done"),
    closeBtnLabel: tr("关闭", "Close"),
    onPopoverRender: (popover, { driver: current }) => {
      doneButton = current.isLastStep() ? popover.nextButton : undefined;
      if (doneButton) return;
      const skip = document.createElement("button");
      skip.type = "button";
      skip.className = "gloss-tour-skip";
      skip.textContent = tr("跳过", "Skip");
      skip.addEventListener("click", () => current.destroy());
      popover.footerButtons.prepend(skip);
    },
    onDestroyed: (_element, _step, { reason }) => {
      window.removeEventListener("click", recordDoneClick, true);
      active = null;
      leaveSample();
      // Finished or skipped, it is not shown again by itself.
      if (!useGlossStore.getState().config?.onboarded) void saveConfig({ onboarded: true }).catch(() => {});
      if (clickedDone && reason === "done") showStarPrompt();
    },
    steps,
  });
  active = tour;
  window.addEventListener("click", recordDoneClick, true);
  tour.drive();
  return true;
}
