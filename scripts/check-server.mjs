// Plain JavaScript (the server, the desktop shell, shared modules, scripts) is
// not covered by `tsc --noEmit`, so a call to a function that was never
// imported would only fail when that line runs. This reports exactly that
// class of mistake: names that do not exist and imports that do not resolve.
//
//   node scripts/check-server.mjs            the whole project
//   node scripts/check-server.mjs a.mjs ...  only these files
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Cannot find name (2304, 2552), no such export (2305, 2614, 2724), cannot
// find module (2307). Everything else checkJs says about untyped code is noise.
const CODES = new Set([2304, 2552, 2305, 2614, 2724, 2307]);
const SCRIPT = /\.(mjs|cjs|js)$/;

function scripts(dir, deep) {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return deep ? scripts(file, deep) : [];
    return SCRIPT.test(entry.name) ? [path.join(root, file)] : [];
  });
}

export function projectFiles() {
  return [
    ...scripts("server", true),
    ...scripts("electron", true),
    ...scripts(path.join("src", "lib"), false),
    ...scripts("scripts", true),
  ];
}

/** Problems in `files`, each as "file:line:col message". */
export function check(files) {
  const program = ts.createProgram(files, {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    strict: false,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
    jsx: ts.JsxEmit.ReactJSX,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    types: ["node"],
    typeRoots: [path.join(root, "node_modules", "@types")],
    baseUrl: root,
    paths: { "@/*": ["./src/*"] },
  });
  const wanted = new Set(files.map((file) => path.resolve(file)));
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => CODES.has(d.code) && d.file && wanted.has(path.resolve(d.file.fileName)))
    .map((d) => {
      const { line, character } = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
      const file = path.relative(root, d.file.fileName);
      return `${file}:${line + 1}:${character + 1} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const given = process.argv.slice(2).map((file) => path.resolve(file));
  const files = given.length ? given : projectFiles();
  const problems = check(files);
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`\n${problems.length} undefined name(s) or import(s).`);
    process.exit(1);
  }
  console.log(`Checked ${files.length} script files: no undefined names or imports.`);
}
