import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRuntime } from "../../core/scripts/build-runtime.mjs";
import { createShells } from "../src/shell.mjs";

export const source = fileURLToPath(new URL("../", import.meta.url));
const root = new URL("../../../", import.meta.url);
const readJson = url => JSON.parse(readFileSync(url, "utf8"));
export const strings = Object.fromEntries(["ko", "en"].map(lang => [lang, readJson(join(source, "i18n", lang + ".json"))]));
export const kitVersion = readJson(new URL("packages/mcp/package.json", root)).version;

export async function writeKit(destination) {
  mkdirSync(destination, { recursive: true });
  for (const name of ["app", "home", "ui", "rules-page", "notices", "apply", "me", "api", "demo-backend"]) {
    cpSync(join(source, "src", name + ".js"), join(destination, name + ".js"));
  }
  cpSync(join(source, "assets/tokens.css"), join(destination, "assets/tokens.css"));
  cpSync(join(source, "assets/theme.css"), join(destination, "theme.css"));
  cpSync(join(source, "src/shell.mjs"), join(destination, "shell.mjs"));
  cpSync(join(source, "i18n"), join(destination, "i18n"), { recursive: true });
  const rules = await buildRuntime({ write: false });
  writeFileSync(join(destination, "rules.min.js"), rules["rules.min.js"]);
}

export async function writeDemo(destination) {
  const event = readJson(new URL("../demo/event.json", import.meta.url));
  event.kit = { version: kitVersion };
  const shells = createShells({ event, strings, kitVersion, demo: true });
  for (const [name, html] of Object.entries(shells)) {
    const file = join(destination, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  writeFileSync(join(destination, "event.json"), JSON.stringify(event) + "\n");
  cpSync(join(source, "demo/notices.json"), join(destination, "notices.json"));
  await writeKit(join(destination, "kit", kitVersion));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeDemo(process.argv[2] ?? join(source, "dist"));
}
