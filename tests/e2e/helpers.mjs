// Shared by the browser tests: a fake model provider, a Gloss server on a
// temporary data folder, a browser whose microphone plays a generated WAV.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const cleanups = [];

/** Runs after the test file, last registered first. */
export function onExit(fn) {
  cleanups.push(fn);
}
export async function cleanup() {
  for (const fn of cleanups.splice(0).reverse()) await fn().catch(() => {});
}

export function tempDir(name) {
  const dir = mkdtempSync(path.join(tmpdir(), `gloss-e2e-${name}-`));
  onExit(async () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}

// Ports >= 1024 rejected by WHATWG Fetch (Node's undici) and Chromium (ERR_UNSAFE_PORT).
// Windows dynamic TCP range can start at 1024 and randomly hand these out.
const BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080,
]);
const isSafePort = (port) => port >= 1024 && !BLOCKED_PORTS.has(port);

async function listenSafe(server) {
  const held = [];
  try {
    for (let attempt = 0; attempt < 25; attempt++) {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      const { port } = server.address();
      if (isSafePort(port)) return port;
      const blocker = createTcpServer();
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => {
        blocker.once("error", resolve);
        blocker.listen(port, "127.0.0.1", resolve);
      });
      held.push(blocker);
    }
    throw new Error("Could not allocate a Fetch-safe loopback port.");
  } finally {
    await Promise.all(held.map((s) => (s.listening ? new Promise((resolve) => s.close(resolve)) : undefined)));
  }
}

async function freePort() {
  const held = [];
  try {
    for (let attempt = 0; attempt < 25; attempt++) {
      const probe = createTcpServer();
      await new Promise((resolve, reject) => {
        probe.once("error", reject);
        probe.listen(0, "127.0.0.1", () => {
          probe.off("error", reject);
          resolve();
        });
      });
      const { port } = probe.address();
      if (isSafePort(port)) {
        await new Promise((resolve) => probe.close(resolve));
        return port;
      }
      held.push(probe);
    }
    throw new Error("Could not allocate a Fetch-safe loopback port.");
  } finally {
    await Promise.all(held.map((s) => (s.listening ? new Promise((resolve) => s.close(resolve)) : undefined)));
  }
}

/**
 * Speech-like audio for the fake microphone: 1.1 s voiced (180 Hz with
 * harmonics, uneven loudness), 0.7 s silence, for 9 s; 48 kHz mono 16-bit.
 * The segmenter cuts one segment per voiced stretch.
 */
export function speechWav() {
  const rate = 48000,
    seconds = 9,
    samples = new Int16Array(rate * seconds);
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate,
      inCycle = t % 1.8;
    if (inCycle >= 1.1) continue;
    const envelope = Math.sin((Math.PI * inCycle) / 1.1) * (0.75 + 0.25 * Math.sin(2 * Math.PI * 7 * t));
    const wave =
      Math.sin(2 * Math.PI * 180 * t) + 0.5 * Math.sin(2 * Math.PI * 360 * t) + 0.25 * Math.sin(2 * Math.PI * 540 * t);
    samples[i] = Math.round(0.3 * envelope * wave * 32767);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.byteLength, 40);
  const file = path.join(tempDir("audio"), "speech.wav");
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]));
  return file;
}

const MODELS = [
  "google/gemini-2.5-flash-lite",
  "google/gemini-3.5-flash-lite",
  "google/gemini-3.1-flash-lite",
  "anthropic/claude-sonnet-5.5",
  "openai/gpt-4.1-mini",
].map((id) => ({
  id,
  name: id.split("/")[1],
  created: 1780000000,
  context_length: 1_000_000,
  pricing: { prompt: "0.0000001", completion: "0.0000004" },
  architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
  supported_parameters: ["temperature", "max_tokens", "response_format"],
}));
const STT_MODELS = ["nvidia/parakeet-tdt-0.6b-v3", "qwen/qwen3-asr-0.6b"].map((id) => ({
  id,
  name: id.split("/")[1],
  created: 1780000000,
}));

const MINUTES = {
  title: "Northline 企业版洽谈",
  summary: ["对方有 140 名坐席，预算上限每年 19 万美元。", "讨论了 SLA、定价和 Salesforce 集成。"],
  decisions: ["会后发送安全评审说明。"],
  actions: [{ owner: "ME", task: "发送安全评审说明", due: "", dueText: "", at: "" }],
  open: ["Salesforce 集成的工作量"],
  email: { subject: "Follow-up", body: "Thanks for your time today. The security review notes are attached." },
  emailTranslation: { subject: "跟进", body: "感谢今天的时间，附上安全评审说明。" },
};

/** What the fake chat model says, chosen by the system prompt of the request. */
function chatReply(body, state) {
  const system = String(body.messages?.[0]?.content ?? "");
  if (/literal .*-to-English translator/.test(system)) return "We can start the pilot next week.";
  if (/literal .*translator/.test(system)) return "我们可以下周开始试点。";
  if (/eyes of a live meeting assistant/.test(system))
    return "TITLE: 企业版方案\nSUMMARY: 这一页介绍方案和关键数字。\n- 140 名坐席\n- 预算上限每年 19 万美元";
  if (/running notes of a live meeting/.test(system)) return "TITLE: 需求和预算\n- 对方有 140 名坐席\n- → 会后发送安全评审说明";
  if (/minutes of a meeting/.test(system)) return JSON.stringify(MINUTES);
  if (/build the glossary/.test(system)) return JSON.stringify({ terms: state.glossary(body) });
  if (/Output only JSON: \{"words"/.test(system)) return JSON.stringify({ words: [] });
  if (/one web search query/.test(system)) return "Acme SLA 2026";
  if (/real-time meeting copilot/.test(system))
    return "- 标准 SLA 是 99.9%\n- 未达标按月费抵扣\n---REPLY---\nOur standard SLA is 99.9 percent, with service credits if we miss it.";
  return "好的。";
}

/**
 * A stand-in for OpenRouter on this computer. `requests` records what the
 * server sent; `transcribe` may be replaced to change the speech replies.
 */
export async function fakeProvider() {
  const state = {
    requests: [],
    /** @type {(n: number, body: any) => { status?: number, json: any }} */
    transcribe: (n) => ({ json: { text: `Sentence ${n}.` } }),
    /** @type {(body: any) => any[]} */
    glossary: () => [],
  };
  let transcriptions = 0;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url, "http://localhost");
      const route = url.pathname.replace(/^\/v1/, "");
      let body = null;
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
      } catch {
        /* not JSON */
      }
      state.requests.push({ route, body });
      const json = (status, value) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.method === "GET" && route === "/models")
        return json(200, { data: url.searchParams.get("output_modalities") === "transcription" ? STT_MODELS : MODELS });
      if (route === "/audio/transcriptions") {
        const reply = state.transcribe(++transcriptions, body);
        return json(reply.status ?? 200, reply.json);
      }
      if (route === "/embeddings") {
        const inputs = Array.isArray(body?.input) ? body.input : [body?.input];
        return json(200, { data: inputs.map((_, index) => ({ index, embedding: [1, 0, 0, 0] })) });
      }
      if (route === "/chat/completions") {
        const text = chatReply(body, state);
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const half = Math.ceil(text.length / 2);
        for (const delta of [text.slice(0, half), text.slice(half)])
          res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: delta } }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({ choices: [{ finish_reason: "stop" }], usage: { prompt_tokens: 800, completion_tokens: 40, cost: 0.0002 } })}\n\n`,
        );
        return res.end("data: [DONE]\n\n");
      }
      json(404, { error: { message: `no such route: ${route}` } });
    });
  });
  await listenSafe(server);
  onExit(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    get requests() {
      return state.requests;
    },
    /** Requests to one route ("/chat/completions", "/audio/transcriptions"). */
    to: (route) => state.requests.filter((r) => r.route === route),
    set transcribe(fn) {
      state.transcribe = fn;
    },
    set glossary(fn) {
      state.glossary = fn;
    },
  };
}

/**
 * A stand-in for an OpenAI-compatible service (DeepSeek, SiliconFlow…) that
 * accepts one key. `models` is what GET /models lists; null means the
 * service has no model list (404).
 */
export async function fakeOpenAI({ key = "sk-fake-compat-000000000000", models = ["deepseek-chat"], text = "我们下周开始试点。" } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const route = new URL(req.url, "http://localhost").pathname.replace(/^\/v1/, "");
      const raw = Buffer.concat(chunks);
      const type = req.headers["content-type"] ?? "";
      const json = (status, value) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      // Form fields of a multipart body, enough to see what was asked for.
      const field = (name) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(raw.toString("latin1"))?.[1];
      requests.push({
        route,
        method: req.method,
        type,
        authorization: req.headers.authorization,
        ...(type.startsWith("multipart/form-data") ? { model: field("model"), language: field("language"), hasFile: /name="file"; filename="audio\.wav"/.test(raw.toString("latin1")) } : {}),
        ...(type.startsWith("application/json") ? { body: JSON.parse(raw.toString("utf8") || "null") } : {}),
      });
      if (req.headers.authorization !== `Bearer ${key}`) return json(401, { error: { message: "Incorrect API key provided" } });
      if (req.method === "GET" && route === "/models")
        return models ? json(200, { object: "list", data: models.map((id) => ({ id, object: "model" })) }) : json(404, { error: { message: "Not Found" } });
      if (route === "/audio/transcriptions") return json(200, { text });
      if (route === "/chat/completions") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chatReply(JSON.parse(raw.toString("utf8"))) } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
      json(404, { error: { message: `no such route: ${route}` } });
    });
  });
  await listenSafe(server);
  onExit(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    key,
    requests,
    to: (route) => requests.filter((r) => r.route === route),
  };
}

/** The fake provider as the service a new OpenRouter user has. */
export const openrouterService = (provider) => ({
  id: "openrouter",
  name: "OpenRouter",
  kind: "openrouter",
  preset: "openrouter",
  baseUrl: provider.url,
  defaults: {
    chat: "google/gemini-3.5-flash-lite",
    vision: "google/gemini-3.1-flash-lite",
    stt: "nvidia/parakeet-tdt-0.6b-v3",
    embed: "openai/text-embedding-3-small",
  },
  caps: { text: true, vision: true, stt: true, embed: true },
});

/**
 * A Gloss server on a fresh data folder whose models are the fake provider's.
 * `settings.providers` replaces the services ([] for none); `keys` are the
 * keys of other services by id; `files` are written into the data folder
 * first (to start from older data).
 */
export async function startGloss(provider, settings = {}, { key = true, keys = {}, files, extraFiles, env: extraEnv = {} } = {}) {
  const dir = tempDir("data");
  mkdirSync(dir, { recursive: true });
  if (files) for (const [name, value] of Object.entries(files)) writeFileSync(path.join(dir, name), JSON.stringify(value));
  else {
    writeFileSync(
      path.join(dir, "settings.json"),
      JSON.stringify({
        version: 2,
        providers: [openrouterService(provider)],
        roles: { stt: "auto", translate: "auto", answer: "auto", screen: "auto", deep: "openrouter::anthropic/claude-sonnet-5.5" },
        // The first-run guide has its own tests.
        onboarded: true,
        ...settings,
      }),
    );
    // Never a real key: the provider is on this computer.
    writeFileSync(
      path.join(dir, "secrets.json"),
      JSON.stringify({ providers: { ...(key ? { openrouter: `sk-or-v1-${"0".repeat(64)}` } : {}), ...keys } }),
    );
  }
  // Files of an earlier version, next to the settings (paths inside the data folder).
  for (const [name, value] of Object.entries(extraFiles ?? {})) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), JSON.stringify(value));
  }
  // Saved meetings go to a folder of the test's own, never the real Documents.
  const library = tempDir("library");
  for (let startAttempt = 0; startAttempt < 2; startAttempt++) {
    const port = await freePort();
    const env = { ...process.env, PORT: String(port), GLOSS_DATA_DIR: dir, GLOSS_LIBRARY_DIR: library, ...extraEnv };
    // The server loads the project's .env on startup. Explicit empty values
    // keep it from restoring developer credentials or a proxy in this fixture.
    for (const name of ["OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"])
      if (!(name in extraEnv)) env[name] = "";
    const child = spawn(process.execPath, [path.join(root, "server", "index.mjs")], {
      cwd: root, env, stdio: ["ignore", "pipe", "pipe"],
    });
    const startup = new AbortController();
    const closed = new Promise((resolve) => child.once("close", resolve));
    let childError;
    child.once("error", (error) => {
      childError = error;
      startup.abort();
    });
    child.once("exit", () => startup.abort());

    const output = { stdout: "", stderr: "" };
    for (const stream of ["stdout", "stderr"]) {
      child[stream].setEncoding("utf8").on("data", (chunk) => {
        output[stream] = (output[stream] + chunk).slice(-4096);
      });
    }
    const stop = async () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    };

    const url = `http://127.0.0.1:${port}`;
    const maxProbes = 75;
    let lastProbeError;
    for (let i = 0; i < maxProbes && !startup.signal.aborted; i++) {
      try {
        await delay(200, undefined, { signal: startup.signal });
        const response = await fetch(`${url}/api/health`, { signal: startup.signal });
        const health = await response.json();
        if (!response.ok || health?.app !== "gloss-local") {
          throw new Error(`HTTP ${response.status}, expected a successful Gloss health response`);
        }
        if (!startup.signal.aborted) {
          onExit(stop);
          return { url, dir, library, stop, api: (route) => fetch(url + route).then((r) => r.json()) };
        }
      } catch (error) {
        if (!startup.signal.aborted) lastProbeError = error;
      }
    }

    const reason = childError ? `Child process error: ${childError.message}`
      : startup.signal.aborted ? "Child exited before the health check passed."
      : `Health check timed out after ${maxProbes} probes.`;
    await stop();
    if (startAttempt === 0 && output.stderr.includes("EADDRINUSE")) continue;
    const cause = lastProbeError?.cause;
    const lastProbe = [lastProbeError?.message, cause?.code, cause?.message].filter(Boolean).join(" / ");
    const details = [
      `The Gloss server did not start at ${url}.`,
      reason,
      `Child exit code ${child.exitCode ?? "unavailable"}, signal ${child.signalCode ?? "none"}.`,
      `Last health probe: ${lastProbe || "none completed"}`,
      `Child stdout (tail): ${output.stdout.trim() || "(empty)"}`,
      `Child stderr (tail): ${output.stderr.trim() || "(empty)"}`,
    ].join("\n");
    throw new Error(details
      .replace(/\b(Bearer)\s+[^\s"',;]+/gi, "$1 ***")
      .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "***"));
  }
}

/**
 * A browser whose microphone is the WAV file, or null when none can start
 * (the tests are then skipped). Same order as scripts/readme-screenshots.mjs.
 */
export async function launchBrowser(wav) {
  const args = [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    ...(wav ? [`--use-file-for-fake-audio-capture=${wav}`] : []),
  ];
  // Without a UTF-8 locale, Chromium on Linux names a download with a
  // non-ASCII name just "download".
  const env = process.platform === "win32" || process.env.LANG ? undefined : { ...process.env, LANG: "C.UTF-8" };
  for (const options of [{}, { channel: "msedge" }, { channel: "chrome" }]) {
    try {
      const browser = await chromium.launch({ ...options, args, ...(env && { env }) });
      onExit(() => browser.close());
      return browser;
    } catch {
      /* try the next browser */
    }
  }
  return null;
}

/** A page on the app, in the Chinese interface unless told otherwise. */
export async function openApp(browser, url, { uiLang = "zh", width = 1440, height = 900, theme = "light" } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    locale: uiLang === "zh" ? "zh-CN" : "en-US",
    permissions: ["microphone"],
  });
  // Merged into what the page saved, so a reload keeps the page's own choices.
  await context.addInitScript(
    ([theme, lang]) => {
      let saved = {};
      try {
        saved = JSON.parse(localStorage.getItem("gloss-appearance") || "{}");
      } catch {
        /* start over */
      }
      localStorage.setItem("gloss-appearance", JSON.stringify({ ...saved, theme, uiLang: lang }));
    },
    [theme, uiLang],
  );
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "networkidle" });
  return { page, close: () => context.close() };
}
