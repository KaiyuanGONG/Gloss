import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const preview = {
  id: "local.gloss.meeting.preview", name: "Gloss Preview", out: "release/mac-preview",
  revision: "r8",
};

const require = createRequire(import.meta.url);
const { build: shared, version } = require("../package.json");
export { version };
export const frontend = "output/mac-preview/frontend";
export const models = "output/mac-preview/asr-preview";

// In electron-builder 26.18.1, even identity "-" first searches the Keychain.
// Sign explicitly with its bundled signer and skip automatic identity/profile lookup.
export function adHocOptions(app) {
  return {
    app, platform: "darwin", identity: "-", identityValidation: false,
    preAutoEntitlements: false, preEmbedProvisioningProfile: false, strictVerify: true,
    optionsForFile: () => ({
      entitlements: path.join(root, "build/mac-preview.plist"),
      hardenedRuntime: true,
      timestamp: "none",
    }),
  };
}

export default {
  appId: preview.id,
  productName: preview.name,
  extraMetadata: { productName: preview.name },
  directories: { output: preview.out },
  // Keep the desktop's redeem-invite.mjs and invite-status.mjs. Gateway
  // modules have server-only dependencies and do not belong in the app.
  files: [
    ...shared.files.map(entry => entry.from === "dist-app" ? { ...entry, from: frontend } : entry),
    "!server/invite-mainland.mjs", "!server/invite-realtime.mjs",
    "!server/invite-route-health.mjs", "!server/invite-upstream-errors.mjs",
    "!server/invite-deep-answer.mjs",
  ],
  extraResources: shared.extraResources.map(entry => ({
    ...entry,
    from: entry.to === "asr-preview" ? models : entry.from.replace(/^dist-app\//, frontend + "/"),
  })),
  asarUnpack: [...shared.asarUnpack, "node_modules/sherpa-onnx-darwin-*/**", "electron/mac-probe.cjs"],
  mac: {
    minimumSystemVersion: "13.0.0",
    category: "public.app-category.productivity",
    icon: "electron/icon.png",
    identity: null, // afterPack supplies the ad-hoc signature before the DMG is created.
    notarize: false,
    extendInfo: {
      NSMicrophoneUsageDescription: "Gloss 使用麦克风转写你的发言。Gloss uses the microphone to transcribe your speech.",
      NSScreenCaptureUsageDescription: "Gloss 按你的选择读取屏幕或窗口并采集会议声音。Gloss captures your selected screen or window and meeting audio on request.",
      NSAudioCaptureUsageDescription: "Gloss 使用电脑声音转写会议中的发言。Gloss captures system audio to transcribe meeting participants.",
    },
  },
  dmg: { sign: false, writeUpdateInfo: false, artifactName: "Gloss-Preview-${version}-${arch}.${ext}" },
  publish: null,
  async afterPack({ appOutDir }) {
    const fromBuilder = createRequire(require.resolve("electron-builder"));
    const fromPackager = createRequire(fromBuilder.resolve("app-builder-lib"));
    const { signAsync } = fromPackager("@electron/osx-sign");
    await signAsync(adHocOptions(path.join(appOutDir, preview.name + ".app")));
  },
};
