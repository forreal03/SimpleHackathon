// Builds the backend the MCP ships in its tarball (SPEC 18.1, BE-8): dist/Core.gs (source and strings), dist/Rules.gs
// (core's rules bundle), dist/Build.gs (the kit version, both files' sha256 and the scopes, for the health check),
// dist/appsscript.json (the manifest without add-ons) and dist/SHA256SUMS (`shasum -a 256 -c` reads it).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildRuntime } from "../../core/scripts/build-runtime.mjs";
import { BASE_SCOPES, manifest } from "../src/manifest.mjs";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DIST = path.join(pkgDir, "dist");
/** Files Apps Script runs, in the order the build lists them. */
export const SCRIPT_FILES = ["Core.gs", "Rules.gs", "Build.gs"];

export const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** The backend files as { name: text }. With `write: false` nothing is written. */
export async function buildBackend({ write = true } = {}) {
  const kit = JSON.parse(readFileSync(path.join(pkgDir, "..", "mcp", "package.json"), "utf8")).version;
  const strings = JSON.parse(readFileSync(path.join(pkgDir, "i18n", "ko.json"), "utf8"));
  const core = "var SHK_TEXT = " + JSON.stringify(strings) + ";\n" + readFileSync(path.join(pkgDir, "src", "Core.gs"), "utf8");
  const rules = (await buildRuntime({ write: false }))["rules.gs.js"];
  const info = { kit, backend: 1, schema: 1, core: sha256(core), rules: sha256(rules), scopes: BASE_SCOPES };
  const files = {
    "Core.gs": core,
    "Rules.gs": rules,
    "Build.gs": `// Written by packages/backend/scripts/build.mjs; do not edit. The health check reports these values (BE-8).\nvar SHK_BUILD = ${JSON.stringify(info, null, 2)};\n`,
    "appsscript.json": `${JSON.stringify(manifest(), null, 2)}\n`,
  };
  files.SHA256SUMS = Object.entries(files).map(([name, text]) => `${sha256(text)}  ${name}\n`).join("");
  if (write) {
    mkdirSync(DIST, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(DIST, name), text);
  }
  return files;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await buildBackend();
  console.log(`backend: ${Object.keys(files).map((f) => `dist/${f} ${Buffer.byteLength(files[f])} B`).join(", ")}`);
}
