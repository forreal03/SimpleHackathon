// Builds the runtime bundles of design doc 1.2 from src/runtime:
//   dist/rules.gs.js   global SHK: the rules the backend and the site decide with (the backend's Rules.gs)
//   dist/rules.min.js  the same code minified (the site's kit/<version>/rules.js)
//   dist/engine.gs.js  global SHK_ENGINE: the whole runtime, for the parity tests and other JS hosts
// rules.gs.js and engine.gs.js are not minified: people read them in the Apps Script editor, and the deployed file
// has to be byte for byte the release's (sha256, SPEC BE-8). Run directly (npm run build) or import buildRuntime().
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BUNDLES = ["rules.gs.js", "rules.min.js", "engine.gs.js"];

/** Builds the three bundles and returns { name: text }. With `write: false` nothing is written to disk. */
export async function buildRuntime({ write = true } = {}) {
  const pkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  const one = async (entry, globalName, label, minify) => {
    const result = await build({
      // Module path comments are relative to the package wherever the build runs from, and Korean
      // messages stay readable in the Apps Script editor instead of becoming \u escapes.
      absWorkingDir: pkgDir,
      charset: "utf8",
      entryPoints: [path.join(pkgDir, "src", "runtime", entry)],
      bundle: true,
      format: "iife",
      globalName,
      target: "es2019",
      platform: "neutral",
      minify,
      banner: { js: `// ${pkg.name} ${label} v${pkg.version}. Generated from src/runtime by scripts/build-runtime.mjs; do not edit.` },
      write: false,
      logLevel: "warning",
    });
    return result.outputFiles[0].text;
  };
  const out = {
    "rules.gs.js": await one("rules.ts", "SHK", "rules", false),
    "rules.min.js": await one("rules.ts", "SHK", "rules", true),
    "engine.gs.js": await one("index.ts", "SHK_ENGINE", "engine", false),
  };
  if (write) {
    mkdirSync(path.join(pkgDir, "dist"), { recursive: true });
    for (const [name, text] of Object.entries(out)) writeFileSync(path.join(pkgDir, "dist", name), text);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = await buildRuntime();
  for (const name of Object.keys(out)) console.log(`built dist/${name}`);
}
