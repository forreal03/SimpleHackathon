// The kit's backend code and the clasp steps that put it on Google (SPEC 8.4 steps 2–4, 8.5, PROV-2, PROV-3, PROV-7,
// BE-8). The code comes from the tarball's dist/backend/, checked file by file against dist/SHA256SUMS before any
// push; the manifest is built for the add-ons that are on. Deployment ids and web app addresses come from clasp's
// output (never assembled); the output is what the real clasp 3.4.1 printed in M3 step B (test/fake-clasp.mjs).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ADDON_SCOPES, manifest } from "../../../backend/src/manifest.mjs";
import { eventDir } from "../config/load.js";
import { UserError } from "../lib/util.js";
import { readBinding, writeBinding, type Binding } from "./binding.js";
import { ClaspError, type ClaspRunner } from "./clasp.js";
import { WEB_APP_URL } from "./backend-client.js";

/** Apps Script keeps at most 200 versions per project and they cannot be deleted through the API (SPEC 8.5). */
export const VERSION_LIMIT = 200;
export const VERSION_WARN = 180;
const CODE_FILES = ["Core.gs", "Rules.gs", "Build.gs"];
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export interface KitCode {
  kit: string;
  files: { name: string; source: string }[];
  /** sha256 of the whole set (each file's sha256 and name, sorted), what binding.json and the plan compare. */
  sha256: string;
  files_sha256: Record<string, string>;
  scopes: string[];
}

/** dist/backend/ and dist/SHA256SUMS next to the bundle, or, running from src/, in the package's dist/. */
function distDir(): string {
  for (const rel of ["./", "../../dist/"]) {
    const dir = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(path.join(dir, "SHA256SUMS"))) return dir;
  }
  throw new UserError("The kit's backend files (dist/backend/ and dist/SHA256SUMS) are missing from this installation. Reinstall the package.");
}

/** The shipped code, refused when a file does not match the release's SHA256SUMS (BE-8), with the add-ons' manifest. */
export function kitCode(kit: string, addons: string[], dir = distDir()): KitCode {
  const sums = new Map(
    readFileSync(path.join(dir, "SHA256SUMS"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(66).trim(), l.slice(0, 64)] as const),
  );
  const files = CODE_FILES.map((name) => {
    const file = path.join(dir, "backend", name);
    const source = existsSync(file) ? readFileSync(file, "utf8") : null;
    if (source === null || sha256(source) !== sums.get(`backend/${name}`)) {
      throw new UserError(`backend/${name} does not match the kit's SHA256SUMS, so it is not pushed. Reinstall the package (npx -y simple-hackathon-ops-mcp@<version>).`);
    }
    return { name, source };
  });
  const m = manifest({ addons });
  files.push({ name: "appsscript.json", source: `${JSON.stringify(m, null, 2)}\n` });
  return codeSet(kit, files, m.oauthScopes);
}

export function codeSet(kit: string, files: { name: string; source: string }[], scopes: string[]): KitCode {
  const files_sha256 = Object.fromEntries(files.map((f) => [f.name, sha256(f.source)]));
  const lines = Object.entries(files_sha256).sort(([a], [b]) => a.localeCompare(b)).map(([n, h]) => `${h}  ${n}\n`);
  return { kit, files, sha256: sha256(lines.join("")), files_sha256, scopes };
}

/** Add-ons that add scopes to the manifest (SPEC ADD-5). */
export const scopedAddons = (on: string[]) => on.filter((id) => Object.hasOwn(ADDON_SCOPES, id));

// ---------------------------------------------------------------- clasp steps

export interface Steps {
  event: string;
  clasp: ClaspRunner;
  code: KitCode;
}
const projectDir = (event: string) => path.join(eventDir(event), "backend");
const STEP_MS = 180_000;

async function clasp(s: Steps, args: string[]) {
  return s.clasp(args, { cwd: projectDir(s.event), download: true, timeoutMs: STEP_MS });
}

/** .clasp.json for the bound project; a Tier 0 backend gets one from its binding (promotion to Tier 1, SPEC 8.5). */
function ensureProject(event: string, b: Binding | null) {
  const dir = projectDir(event);
  mkdirSync(path.join(dir, "src"), { recursive: true });
  const conf = path.join(dir, ".clasp.json");
  if (!existsSync(conf)) {
    if (!b?.script_id) throw new UserError("The event has no Apps Script project yet: run backend_plan action create.");
    writeFileSync(conf, JSON.stringify({ scriptId: b.script_id, rootDir: "src" }));
  }
}

export async function createProject(s: Steps): Promise<string> {
  mkdirSync(path.join(projectDir(s.event), "src"), { recursive: true });
  const out = await clasp(s, ["create-script", "--type", "sheets", "--title", `SimpleHackathon-${s.event}`, "--rootDir", "src"]);
  const conf = JSON.parse(readFileSync(path.join(projectDir(s.event), ".clasp.json"), "utf8")) as { scriptId?: string; parentId?: string | string[] };
  // clasp 3.4.1 writes parentId as one string; older versions wrote a list.
  const parent = Array.isArray(conf.parentId) ? conf.parentId[0] : conf.parentId;
  const sheet = parent || /drive\.google\.com\/open\?id=([\w-]+)/.exec(out)?.[1] || /spreadsheets\/d\/([\w-]+)/.exec(out)?.[1];
  if (!conf.scriptId) throw new UserError("clasp created a project but .clasp.json has no scriptId.");
  writeBinding(s.event, { provisioning_mode: "tier1", script_id: conf.scriptId, ...(sheet ? { sheet_id: sheet } : {}) });
  return "Created the sheet and its bound Apps Script project.";
}

export async function pushCode(s: Steps): Promise<string> {
  ensureProject(s.event, readBinding(s.event));
  const src = path.join(projectDir(s.event), "src");
  for (const f of s.code.files) writeFileSync(path.join(src, f.name), f.source);
  await clasp(s, ["push", "--force"]);
  writeBinding(s.event, { kit: s.code.kit, code_sha256: s.code.sha256, scopes: s.code.scopes });
  return `Pushed ${s.code.files.length} files (sha256 ${s.code.sha256.slice(0, 12)}).`;
}

export async function createVersion(s: Steps): Promise<string> {
  ensureProject(s.event, readBinding(s.event));
  const listed = (await clasp(s, ["list-versions"])).split("\n").filter((l) => /^\s*\d+\s+-/.test(l)).length;
  if (listed >= VERSION_LIMIT) throw new ClaspError("version_limit", `The project already has ${listed} versions (limit ${VERSION_LIMIT}).`);
  const out = await clasp(s, ["create-version", `kit-${s.code.kit}-${s.code.sha256.slice(0, 8)}`]);
  const number = Number(/Created version (\d+)/.exec(out)?.[1]);
  if (!number) throw new UserError(`clasp did not say which version it created: ${out.slice(0, 200)}`);
  const versions = [...(readBinding(s.event)?.versions ?? []), { number, kit: s.code.kit, code_sha256: s.code.sha256, at: new Date().toISOString() }];
  writeBinding(s.event, { versions });
  return `Created version ${number} (${listed + 1} of ${VERSION_LIMIT}).`;
}

/**
 * The deployment's web app address. clasp's deploy commands do not print it; `open-web-app` reads it from the Apps
 * Script API and, its output not being a terminal, prints it instead of opening a browser (SPEC 8.4 step 4).
 */
async function webAppAddress(s: Steps, id: string): Promise<string | undefined> {
  const out = await clasp(s, ["open-web-app", id]).catch(() => "");
  const url = out.match(/https:\/\/script\.google\.com\/\S+\/exec/)?.[0];
  return url && WEB_APP_URL.test(url) ? url : undefined;
}

/** Creates the web app deployment, or points the existing one at `version` so its address stays (SPEC 8.5). */
export async function deploy(s: Steps, version: number): Promise<string> {
  const b = readBinding(s.event);
  ensureProject(s.event, b);
  const out = b?.deployment_id
    ? await clasp(s, ["update-deployment", b.deployment_id, "--versionNumber", String(version), "--description", `kit-${s.code.kit}`])
    : await clasp(s, ["create-deployment", "--versionNumber", String(version), "--description", `kit-${s.code.kit}`]);
  // "Deployed <id> @N" for a new deployment, "Redeployed <id> @N" for an update.
  const id = /(?:Re)?[Dd]eployed (\S+) @\d+/.exec(out)?.[1] ?? b?.deployment_id;
  if (!id) throw new UserError(`clasp did not say which deployment it made: ${out.slice(0, 200)}`);
  const address = b?.web_app_url ?? (await webAppAddress(s, id));
  writeBinding(s.event, { deployment_id: id, deployed_version: version, deployed_at: new Date().toISOString(), pending_health: true, ...(address ? { web_app_url: address } : {}) });
  return address
    ? `Deployment ${id} now serves version ${version}.`
    : `Deployment ${id} now serves version ${version}, but clasp gave no web app address: copy it from the editor (Deploy › Manage deployments) into setup_wizard action google.`;
}
