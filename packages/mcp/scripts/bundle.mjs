// Bundles the server into one ESM file, dist/index.js, with every npm library it uses inside, so the
// published package has no runtime dependencies (SPEC 13.3, D1). Node built-ins stay imports.
//
//   node scripts/bundle.mjs            writes dist/index.js and build/metafile.json
//   node scripts/bundle.mjs --compare  prints raw and gzip sizes of the minify options, writes nothing
//
// core (packages/core) is not published on its own: tsconfig.json's "paths" points the import at its source and
// esbuild follows it, so the engines are part of the bundle. Their preset files are copied to dist/presets/,
// which is where core looks next to the module that holds it (import.meta.url of the bundle).
//
// build/metafile.json is esbuild's record of every file that went into the bundle. scripts/third-party.mjs
// turns it into THIRD_PARTY_LICENSES and dist/sbom.cdx.json, and scripts/check-package.mjs checks both
// against it. build/ is not published.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { writeKit } from "../../site/scripts/build.mjs";
import { buildBackend, sha256 } from "../../backend/scripts/build.mjs";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = path.join(pkgDir, "dist", "index.js");
// The simple-hackathon bin (SPEC 18.1): a file of its own that only loads the bundle. When both bins name one
// file, npx takes the first key of the registry's sorted bin, simple-hackathon, so `npx -y simple-hackathon-ops-mcp`
// started the CLI instead of the server (0.4.0). With two files npx takes the bin named after the package.
const CLI_BIN = path.join(pkgDir, "dist", "cli.js");
const CLI_SOURCE = "#!/usr/bin/env node\n// simple-hackathon: dist/index.js runs core's commands when started from this file (SPEC 18.1).\nimport \"./index.js\";\n";
const METAFILE = path.join(pkgDir, "build", "metafile.json");
const PRESETS_FROM = path.resolve(pkgDir, "..", "core", "src", "config", "presets");
const PRESETS_TO = path.join(pkgDir, "dist", "presets");
// One package, one version (SPEC 18.2): the kit version core writes into event.json is this package's.
const VERSION = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;

// ESM has no `require`, but the CommonJS libraries in the bundle (ajv, yaml, ...) call it
// for Node built-ins. The alias keeps clear of a `createRequire` that bundled code imports itself.
const BANNER = [
  'import { createRequire as __bundleCreateRequire } from "node:module";',
  "const require = __bundleCreateRequire(import.meta.url);",
].join("\n");

// zod's namespace `z` carries every locale (z.locales, about 200 KB minified), because a namespace object cannot
// be tree-shaken. core reads only Korean (z.locales.ko, schema.ts) and zod sets English as its default, so the
// locale index is cut to those two. Another z.locales.xx would be undefined at runtime; core's tests catch it.
const ZOD_LOCALES = {
  name: "zod-locales",
  setup(b) {
    b.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, (args) => ({
      contents: 'export { default as en } from "./en.js";\nexport { default as ko } from "./ko.js";\n',
      resolveDir: path.dirname(args.path),
      loader: "js",
    }));
  },
};

// The MCP SDK's Node shims bring its ajv-based JSON Schema validator (about 160 KB minified, ajv inlined in the SDK's
// own dist without its notice). The SDK uses it only in Server.elicitInput, to check an accepted form against its
// schema. This server never calls elicitInput: it asks through input_required and reads the one approval field
// itself (src/server.ts). So the shim gets a validator that fails loudly if anything ever asks it for a check, and
// node:process, the other thing the Node shims export.
const SDK_SHIMS = {
  name: "mcp-sdk-shims",
  setup(b) {
    b.onResolve({ filter: /^@modelcontextprotocol\/server\/_shims$/ }, () => ({ path: "mcp-sdk-shims", namespace: "mcp-sdk-shims" }));
    b.onLoad({ filter: /.*/, namespace: "mcp-sdk-shims" }, () => ({
      contents: [
        'export { default as process } from "node:process";',
        "export class DefaultJsonSchemaValidator {",
        '  getValidator() { throw new Error("this build of simple-hackathon-ops-mcp has no JSON Schema validator (scripts/bundle.mjs)"); }',
        "}",
      ].join("\n"),
      resolveDir: pkgDir,
      loader: "js",
    }));
  },
};

const VARIANTS = {
  "no minify": {},
  minify: { minify: true },
  "minify + keepNames": { minify: true, keepNames: true },
};
// keepNames keeps function and class names (stack traces, error names). It cost about 5% over plain minify
// when chosen (2026-11-17); the rule was to drop it above 15%. --compare shows the current numbers.
const CHOSEN = "minify + keepNames";

function options(variant) {
  return {
    absWorkingDir: pkgDir,
    entryPoints: ["src/index.ts"],
    outfile: "dist/index.js",
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    // Built-ins with and without the node: prefix (node:sqlite only exists with it).
    external: ["node:*", ...builtinModules],
    // esbuild keeps the entry's `#!/usr/bin/env node` as the first line, above the banner.
    banner: { js: BANNER },
    define: { __SHK_KIT_VERSION__: JSON.stringify(VERSION) },
    charset: "utf8",
    legalComments: "eof",
    metafile: true,
    write: false,
    plugins: [ZOD_LOCALES, SDK_SHIMS],
    logLevel: "warning",
    // A require() or import() whose argument is not a string literal stays a runtime lookup that the bundle
    // cannot satisfy. esbuild reports one inside node_modules, where all the third-party code is, only at
    // debug level; raise it to a warning so the check in bundle() fails the build.
    logOverride: { "unsupported-require-call": "warning", "unsupported-dynamic-import": "warning" },
    ...VARIANTS[variant],
  };
}

async function bundle(variant) {
  const result = await build(options(variant));
  // A warning (say, a require() esbuild cannot follow) usually means the bundle would need a file at runtime.
  if (result.warnings.length > 0) throw new Error(`esbuild gave ${result.warnings.length} warning(s); see above`);
  const [out] = result.outputFiles;
  return { contents: out.contents, metafile: result.metafile, gzip: gzipSync(out.contents).length };
}

const fmt = (n) => n.toLocaleString("en-US");

if (process.argv.includes("--compare")) {
  const rows = [];
  for (const variant of Object.keys(VARIANTS)) {
    const { contents, gzip } = await bundle(variant);
    rows.push({ variant, raw: contents.length, gzip });
  }
  const base = rows.find((r) => r.variant === "minify");
  const pct = (a, b) => `${a >= b ? "+" : ""}${((a / b - 1) * 100).toFixed(1)}%`;
  for (const r of rows) {
    const vs = r === base ? "" : `  (${pct(r.raw, base.raw)} raw, ${pct(r.gzip, base.gzip)} gzip vs minify)`;
    console.log(`${r.variant.padEnd(20)} ${fmt(r.raw).padStart(10)} B raw ${fmt(r.gzip).padStart(9)} B gzip${vs}${r.variant === CHOSEN ? "  <- used" : ""}`);
  }
} else {
  const { contents, metafile, gzip } = await bundle(CHOSEN);
  // Everything in dist/ is published ("files" in package.json), so start from an empty folder.
  rmSync(path.dirname(BUNDLE), { recursive: true, force: true });
  mkdirSync(path.dirname(BUNDLE), { recursive: true });
  writeFileSync(BUNDLE, contents);
  writeFileSync(CLI_BIN, CLI_SOURCE);
  cpSync(PRESETS_FROM, PRESETS_TO, { recursive: true });
  await writeBackend();
  await writeKit(path.join(pkgDir, "dist", "site"));
  mkdirSync(path.dirname(METAFILE), { recursive: true });
  writeFileSync(METAFILE, JSON.stringify(metafile, null, 1) + "\n");
  console.log(`bundled dist/index.js: ${fmt(contents.length)} B, gzip ${fmt(gzip)} B (${CHOSEN})`);
}

/**
 * The generic backend goes into the tarball as separate files (owner decision 6, SPEC 18.1): dist/backend/ holds
 * what clasp pushes, and dist/SHA256SUMS lists them by path so `shasum -a 256 -c` and doctor can compare (BE-8).
 */
async function writeBackend() {
  const files = await buildBackend({ write: false });
  const dir = path.join(pkgDir, "dist", "backend");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const shipped = ["Core.gs", "Rules.gs", "Build.gs", "appsscript.json"];
  for (const name of shipped) writeFileSync(path.join(dir, name), files[name]);
  writeFileSync(path.join(pkgDir, "dist", "SHA256SUMS"), shipped.map((name) => `${sha256(files[name])}  backend/${name}\n`).join(""));
  console.log(`backend: dist/backend/ ${shipped.join(", ")} and dist/SHA256SUMS`);
}

