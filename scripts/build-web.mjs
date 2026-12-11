import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const root = new URL("../", import.meta.url);
const out = new URL("dist-web/", root);
const vite = fileURLToPath(new URL("node_modules/vite/bin/vite.js", root));
const built = spawnSync(process.execPath, [vite, "build", "--outDir", "dist-web", "--emptyOutDir"], {
  cwd: root,
  env: { ...process.env, VITE_WEB_ONLY: "1" },
  stdio: "inherit",
});
if (built.error) throw built.error;
if (built.status !== 0) process.exit(built.status ?? 1);

const write = (name, value) => writeFile(new URL(name, out), value);
const logo = await loadImage(await readFile(new URL("public/favicon.svg", root)));
const icons = await Promise.all([192, 512].map(async (size) => {
  const canvas = createCanvas(size, size);
  canvas.getContext("2d").drawImage(logo, 0, 0, size, size);
  const src = `/icon-${size}.png`;
  await write(src.slice(1), await canvas.encode("png"));
  return { src, sizes: `${size}x${size}`, type: "image/png", purpose: "any" };
}));
await write("manifest.webmanifest", JSON.stringify({
  id: "/", name: "Gloss", short_name: "Gloss", start_url: "/", scope: "/",
  display: "standalone", background_color: "#f5f5f7", theme_color: "#f5f5f7", icons,
}, null, 2) + "\n");

const pdfjs = new URL("node_modules/pdfjs-dist/", root);
await mkdir(new URL("pdfjs/", out), { recursive: true });
await Promise.all(["cmaps", "standard_fonts", "iccs", "wasm", "LICENSE"].map((name) =>
  cp(new URL(name, pdfjs), new URL(`pdfjs/${name}`, out), { recursive: true }),
));

// Keep the first-paint theme script allowed without granting inline script access.
const html = await readFile(new URL("index.html", out), "utf8");
const inlineHashes = Array.from(html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi), ([, script]) =>
  `'sha256-${createHash("sha256").update(script.replace(/\r\n?/g, "\n")).digest("base64")}'`,
);
const csp = [
  "default-src 'self'",
  `script-src 'self' 'wasm-unsafe-eval' ${inlineHashes.join(" ")}`.trim(),
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

// Pages accepts individual assets up to 25 MiB. Keep ONNX Runtime's exact
// WASM bytes and content type by serving their existing URLs with gzip.
const maxAssetBytes = 25 * 1024 * 1024;
const outputPath = fileURLToPath(out);
const compressed = [];
for (const entry of await readdir(out, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = join(entry.parentPath, entry.name);
  if ((await stat(file)).size <= maxAssetBytes) continue;
  const route = "/" + relative(outputPath, file).replace(/\\/g, "/");
  if (!entry.name.endsWith(".wasm")) throw new Error(`Cloudflare Pages asset exceeds 25 MiB: ${route}`);
  const gzip = gzipSync(await readFile(file));
  if (gzip.length > maxAssetBytes) throw new Error(`Compressed Pages asset exceeds 25 MiB: ${route}`);
  await writeFile(file, gzip);
  compressed.push(`${route}
  Content-Type: application/wasm
  Content-Encoding: gzip
  Cache-Control: public, max-age=31536000, immutable, no-transform
`);
}
await write("_headers", `/*
  Content-Security-Policy: ${csp}
  X-Robots-Tag: noindex, follow
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(self), microphone=(self), display-capture=(self), geolocation=()

/web-assets-worker.js
  Cache-Control: no-cache

/api/health
  Content-Type: application/json
  Cache-Control: no-store
${compressed.length ? "\n" + compressed.join("\n") : ""}
`);
await write("robots.txt", "User-agent: *\nDisallow:\n");
await mkdir(new URL("api/", out), { recursive: true });
await write("api/health", JSON.stringify({ app: "gloss-web", ready: true }));
