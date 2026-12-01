import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export function violations(source, { strings = false } = {}) {
  const found = [];
  if (/\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}|\b)/.test(source)) found.push("ISO date");
  for (const [, host] of source.matchAll(/https?:\/\/([\w.-]+)/gi)) {
    if (!/(^|\.)(google\.com|googleapis\.com|googleusercontent\.com)$/i.test(host)) found.push("non-Google URL: " + host);
  }
  if (!strings && /[\p{Script=Hangul}]/u.test(source)) found.push("Korean outside the string table");
  return found;
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  for (const dir of ["packages/site/src", "packages/site/assets", "packages/backend/src", "packages/site/i18n", "packages/backend/i18n"]) {
    for (const path of walk(join(root, dir))) {
      for (const problem of violations(readFileSync(path, "utf8"), { strings: dir.endsWith("/i18n") })) {
        console.error(relative(root, path) + ": " + problem);
        process.exitCode = 1;
      }
    }
  }
  if (!process.exitCode) console.log("Runtime configuration lint passed (LEAN-7)");
}
