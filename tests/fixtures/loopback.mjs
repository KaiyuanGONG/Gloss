import { once } from "node:events";
import { createServer } from "node:net";

// Fetch, WebSocket and Chromium reject these ports even on loopback.
// Windows may allocate any of them to listen(0) if its dynamic range starts at 1024.
const BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);
export const isSafePort = port => Number.isInteger(port) && port >= 1024 && port <= 65535 && !BLOCKED_PORTS.has(port);
const close = server => new Promise(resolve => server.close(resolve));

/** Start an Express app or an unbound server, preserving its own listen/upgrade hooks. */
export async function listenSafe(target) {
  const held = [];
  try {
    let server = target;
    for (let attempt = 0; attempt < 25; attempt++) {
      server = server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = server.address();
      if (isSafePort(port)) return server;
      await close(server);
      // Keep rejected ports out of the allocator until we have a usable listener.
      const blocker = createServer().listen(port, "127.0.0.1");
      try {
        await once(blocker, "listening");
        held.push(blocker);
      } catch (error) {
        if (error.code !== "EADDRINUSE") throw error;
      }
    }
    throw new Error("Could not allocate a Fetch-safe loopback port.");
  } finally {
    await Promise.all(held.map(close));
  }
}

/** For child processes which take a port via the environment. */
export async function freePort() {
  const probe = await listenSafe(createServer());
  const { port } = probe.address();
  await close(probe);
  return port;
}
