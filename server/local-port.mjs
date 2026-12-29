import { createServer } from "node:net";

// Windows can exclude whole ranges even when no process is listening.
// Prefer stable origins so browser storage and permissions survive a restart.
function bindError(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", error => {
      if (error.code === "EACCES" || error.code === "EADDRINUSE") resolve(error.code);
      else reject(error);
    });
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(null)));
  });
}

async function runningGloss(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      redirect: "error", signal: AbortSignal.timeout(1500),
    });
    return response.ok && (await response.json()).app === "gloss-local";
  } catch {
    return false;
  }
}

async function windowsDefault(probe, isGloss) {
  for (const candidate of [3210, 23210, 33210, 43210]) {
    const error = await probe(candidate);
    if (!error) return { port: candidate, running: false };
    if (error === "EADDRINUSE" && await isGloss(candidate)) return { port: candidate, running: true };
  }
  return null;
}

export async function localPort(port, { platform = process.platform, probe = bindError, isGloss = runningGloss } = {}) {
  if (platform !== "win32" || port !== 3210) return port;
  const selected = await windowsDefault(probe, isGloss);
  if (selected) return selected.port;
  throw new Error("Windows has reserved or occupied all Gloss ports. Set PORT in .env to a free port.");
}

// Mirror the launcher's selection when a source build is already running.
// Otherwise the desktop binds its own server, including for an isolated PORT=0.
export async function runningLocalPort(port, { platform = process.platform, probe = bindError, isGloss = runningGloss } = {}) {
  if (port === 0) return null;
  if (platform !== "win32" || port !== 3210) return await isGloss(port) ? port : null;
  const selected = await windowsDefault(probe, isGloss);
  return selected?.running ? selected.port : null;
}

export function desktopPorts(preferred, platform = process.platform) {
  if (preferred === 0) return [0];
  return platform === "win32" && preferred === 3210
    ? [3210, 3219, 23219, 33219, 43219, 0]
    : [preferred, 3219, 0];
}
