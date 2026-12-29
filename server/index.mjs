import express from "express";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createApp } from "./app.mjs";
import { root } from "./config.mjs";
import { modelCatalog } from "./llm.mjs";
import { redact } from "./errors.mjs";
import { localPort } from "./local-port.mjs";

const app = createApp();
if (process.argv.includes("--dev")) {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
  });
  app.use(vite.middlewares);
  app.get("/{*path}", async (req, res) => {
    const html = await readFile(path.join(root, "index.html"), "utf8");
    res.type("html").send(await vite.transformIndexHtml(req.originalUrl, html));
  });
} else {
  app.use(express.static(path.join(root, "dist")));
  app.get("/{*path}", (_, res) =>
    // Relative to its folder, so a checkout under a dot folder still serves it.
    res.sendFile("index.html", { root: path.join(root, "dist") }),
  );
}
// The launcher has already picked the exact origin it will open and poll.
const selected = process.argv.find(arg => /^--port=\d+$/.test(arg));
const port = selected ? Number(selected.slice(7)) : await localPort(Number(process.env.PORT || 3210));
app.listen(port, "127.0.0.1", (error) => {
  if (error) {
    console.error(redact(`Gloss could not start on 127.0.0.1:${port}: ${error.message}`));
    process.exitCode = 1;
    return;
  }
  console.log(`Gloss is ready: http://127.0.0.1:${port}`);
  // Model capabilities decide request parameters; until loaded, defaults apply.
  modelCatalog().catch((catalogError) =>
    console.error(redact(`Model catalog unavailable: ${catalogError.message}`)),
  );
});
