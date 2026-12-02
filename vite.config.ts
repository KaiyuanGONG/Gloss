import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("./", import.meta.url));
const customDataDir = process.env.GLOSS_DATA_DIR?.trim();
const relDataDir = customDataDir
  ? path.relative(rootDir, path.resolve(rootDir, customDataDir)).replace(/\\/g, "/").replace(/\/+$/, "")
  : "";
const extraDeny =
  relDataDir && !relDataDir.startsWith("..") && !path.isAbsolute(relDataDir)
    ? [`${relDataDir}/**`, `${relDataDir}/*`]
    : [];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { target: "es2022" },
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
      ],
    },
  },
});
