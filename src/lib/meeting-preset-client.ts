import type { AiConfig, MeetingPresetOptions } from "./ai";
import { normalizeScene, sceneDefaults } from "./scenes.mjs";

/** Snapshot the settings shared between the setup form and the persisted preset. */
export function presetConfigOptions(config: AiConfig) {
  return {
    scene: normalizeScene(config.scene),
    replyStyle: config.replyStyle ?? "balanced",
    meetingLang: config.meetingLang,
    targetLang: config.targetLang,
    translateMode: config.translateMode,
    alertOn: config.alertOn,
    askMode: config.askMode ?? sceneDefaults(config.scene).askMode,
  } satisfies Partial<MeetingPresetOptions>;
}

/** Restore setup choices supported by the current device without opening any capture. */
export function presetSessionOptions(
  preset: Pick<MeetingPresetOptions, "source" | "screenOn" | "autoAnswer">,
  canShareScreen: boolean,
) {
  const source = canShareScreen || preset.source === "demo" ? preset.source : "mic";
  return {
    source,
    screenOn: (canShareScreen || source === "demo") && preset.screenOn,
    qaMode: preset.autoAnswer,
    ...(source === "both" || source === "tab" ? { onlineMic: source === "both" } : {}),
  };
}
