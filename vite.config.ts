import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { target: "es2022" },
  // Meeting data, benchmarks and desktop builds are not source files; a running
  // desktop build even locks its DLLs, which crashes the file watcher.
  server: {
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
