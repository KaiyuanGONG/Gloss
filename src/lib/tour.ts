import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { resolvedUiLang, useAppearance } from "./appearance";
import { saveConfig } from "./config-client";
import { tr } from "./i18n";
import { enterSample, leaveSample, playSample } from "./sample-meeting";
import { useGlossStore } from "./store";

// The first-run tour: four stops on the built-in example meeting, one part of
// the window lit at a time. Nothing is requested from any service.

let active: Driver | null = null;
export const tourRunning = () => !!active?.isActive();

/**
 * Starts the tour on the example meeting. Returns false when it cannot start
 * (a meeting is being listened to).
 */
export function startTour() {
  if (tourRunning()) return true;
  const lang = resolvedUiLang(useAppearance.getState().uiLang);
  if (!enterSample(lang)) return false;
  // The tour's stops are on the meeting, not in the library.
  useGlossStore.setState({ view: "meeting" });
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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
    showButtons: ["next"],
    showProgress: true,
    progressText: "{{current}} / {{total}}",
    nextBtnText: tr("下一步", "Next"),
    doneBtnText: tr("完成", "Done"),
    onPopoverRender: (popover, { driver: current }) => {
      if (current.isLastStep()) return;
      const skip = document.createElement("button");
      skip.type = "button";
      skip.className = "gloss-tour-skip";
      skip.textContent = tr("跳过", "Skip");
      skip.addEventListener("click", () => current.destroy());
      popover.footerButtons.prepend(skip);
    },
    onDestroyed: () => {
      active = null;
      leaveSample();
      // Finished or skipped, it is not shown again by itself.
      if (!useGlossStore.getState().config?.onboarded) void saveConfig({ onboarded: true }).catch(() => {});
    },
    steps: [
      {
        element: '[data-tour="start"]',
        popover: {
          title: tr("从这里开始", "Start here"),
          description: tr(
            "点「开始」，Gloss 就开始听会。听什么、会上说什么语言、要不要翻译，都在这一页选好。",
            "Press Start and Gloss begins to listen. What to listen to, the language spoken and whether to translate are chosen on this page.",
          ),
          side: "bottom",
          align: "end",
          // The example plays as the tour moves on to it.
          onNextClick: (_, __, { driver: current }) => {
            void playSample(lang);
            current.moveNext();
          },
        },
      },
      {
        element: '[data-tour="transcript"]',
        waitForElement: 4000,
        popover: {
          title: tr("字幕", "Captions"),
          description: tr(
            "这是一场示例会议。对方说的话逐句出现在这里，下面是译文；每隔几分钟插入一条小结，走神了也能跟上。",
            "This is an example meeting. What is said appears here line by line, with its translation below; every few minutes a short note is added, so you can catch up at a glance.",
          ),
          side: "right",
          align: "start",
        },
      },
      {
        element: '[data-tour="answers"]',
        onHighlightStarted: () => useGlossStore.setState({ answersOpen: true }),
        popover: {
          title: tr("回答", "Answers"),
          description: tr(
            "有人提问或叫到你时，这里给出要点和一句可以直接说的回复。你也可以在下面的输入框里自己问。",
            "When someone asks a question or turns to you, the key points and a reply you can say appear here. You can also ask in the box below.",
          ),
          side: "left",
          align: "start",
        },
      },
      {
        element: '[data-tour="share"]',
        popover: {
          title: tr("共享画面", "Share screen"),
          description: tr(
            "点「共享画面」，Gloss 会读对方共享的幻灯片，字幕上方的「这一页」随时告诉你现在讲到哪。",
            "Press Share screen and Gloss reads the slides being shown; This page above the captions tells you where the meeting is.",
          ),
          side: "bottom",
          align: "end",
        },
      },
    ],
  });
  active = tour;
  tour.drive();
  return true;
}
