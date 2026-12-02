// A stand-in for the file manager that works on every system: Node itself is
// the program, and a preloaded script records the folder it was asked to open
// and exits before Node would try to run that folder. A shell script cannot be
// started without a shell on Windows, and the server starts the file manager
// without one on purpose.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const RECORDER = `const { appendFileSync, statSync } = require("node:fs");
const [, target, ...rest] = process.argv;
// Only a folder: Node processes started with these options for anything else
// (the Gloss server in the browser tests) carry on as usual.
if (target && statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
  appendFileSync(process.env.GLOSS_OPENED_LOG, \`\${rest.length + 1}|\${target}\\n\`);
  process.exit(0);
}
`;

/**
 * Writes the recorder into `dir`. `env` makes the server start it as its file
 * manager; `opened()` lists "<number of arguments>|<folder>" per start.
 */
export function fakeFileManager(dir, name = "opened") {
  const log = path.join(dir, `${name}.log`);
  const recorder = path.join(dir, `${name}-recorder.cjs`);
  writeFileSync(recorder, RECORDER);
  // NODE_OPTIONS takes a quoted path; backslashes there escape, so forward slashes.
  const preload = `--require "${recorder.replace(/\\/g, "/")}"`;
  return {
    log,
    env: {
      GLOSS_FILE_MANAGER: process.execPath,
      GLOSS_OPENED_LOG: log,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, preload].filter(Boolean).join(" "),
    },
    opened: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []),
  };
}
