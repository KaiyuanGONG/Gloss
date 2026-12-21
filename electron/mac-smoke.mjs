import { setTimeout as delay } from "node:timers/promises";

// Invoked only by the packaged preview's isolated, hidden startup check.
// No inference models, real meeting data or media permissions are required.
export async function verifyMacPreview(contents, url, onStage) {
  onStage("health");
  const response = await fetch(new URL("/api/health", url), {
    redirect: "error", signal: AbortSignal.timeout(5000),
  });
  const health = await response.json();
  if (!response.ok || health.app !== "gloss-local" || !health.ready)
    throw new Error("Local server did not start");

  onStage("sherpa-onnx-node");
  const { default: sherpa } = await import("sherpa-onnx-node");
  onStage("@napi-rs/canvas");
  const { default: canvas } = await import("@napi-rs/canvas");
  if (typeof sherpa.OfflineTts !== "function" || !canvas.createCanvas(1, 1).getContext("2d"))
    throw new Error("Native modules did not initialize");

  // loadURL waits for navigation, but React may still be mounting.
  onStage("renderer");
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const mounted = await contents.executeJavaScript(
      'window.glossNative?.platform === "darwin" && window.glossNative.captureProtected === false && !!document.querySelector("#app button")',
    );
    if (mounted) return;
    await delay(100);
  }
  throw new Error("Mac preview did not render");
}
