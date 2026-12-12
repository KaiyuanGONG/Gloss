import path from "node:path";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("./", import.meta.url));
const appVersion = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8")).version;
const customDataDir = process.env.GLOSS_DATA_DIR?.trim();
const relDataDir = customDataDir
  ? path.relative(rootDir, path.resolve(rootDir, customDataDir)).replace(/\\/g, "/").replace(/\/+$/, "")
  : "";
const extraDeny =
  relDataDir && !relDataDir.startsWith("..") && !path.isAbsolute(relDataDir)
    ? [`${relDataDir}/**`, `${relDataDir}/*`]
    : [];

function webAssets(): Plugin {
  return {
    name: "gloss-web-assets",
    apply: "build",
    buildStart() {
      this.emitFile({
        type: "chunk",
        id: fileURLToPath(new URL("./src/web-runtime/asset-worker.ts", import.meta.url)),
        fileName: "web-assets-worker.js",
      });
    },
    transformIndexHtml() {
      return [
        { tag: "link", attrs: { rel: "manifest", href: "/manifest.webmanifest" } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/icon-192.png" } },
      ];
    },
  };
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [
    react(), tailwindcss(),
    {
      name: "gloss-third-party-notices",
      apply: "build",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "THIRD_PARTY_NOTICES.md",
          source: readFileSync(path.join(rootDir, "THIRD_PARTY_NOTICES.md"), "utf8") });
      },
    },
    ...(process.env.VITE_WEB_ONLY === "1" ? [webAssets()] : []),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { target: "es2022", license: { fileName: "frontend-licenses.md" } },
  // Meeting data, benchmarks and desktop builds are not source files; a running
  // desktop build even locks its DLLs, which crashes the file watcher.
  server: {
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "**/data/**",
        "**/data/*",
        "**/.projectmem/**",
        "**/.codegraph/**",
        ...extraDeny,
      ],
    },
    watch: {
      ignored: [
        "**/data/**",
        "**/output/**",
        "**/bench/**",
        "**/release/**",
        "**/dist-app/**",
        "**/dist-web/**",
      ],
    },
  },
});
