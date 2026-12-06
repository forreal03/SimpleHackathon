// Starts the built server over stdio, lists its tools and runs the offline ones against a temp folder.
// Then does the same with a copy of the package (dist/, config/, package.json, licenses) in a temp folder
// with no node_modules on the way up, which shows the bundle needs nothing else at runtime.
// Each runs once as a 2025 client (initialize) and once as a 2026-07-28 client (server/discover), the two eras
// serveStdio takes (MCP-10).
// Usage: npm run build && node scripts/smoke.mjs
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE_VERSION = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
// The SPEC 12.4 tool surface: the 0.2.0 tools merged into these, picked by action or section. Change it together
// with the tools. The smoke folder has no events, so the add-on tools repo_activity and apps_review_plan are not
// listed (ADD-6); smoke:e2e checks them.
const EXPECTED_TOOLS = 16;
const EXPECTED_TOOL_NAMES = [
  "setup_status", "setup_wizard", "doctor", "status", "event_get", "google_preflight", "event_init_plan", "event_plan", "decisions_plan", "notice_plan", "participants_plan", "teams_plan", "repos_plan",
  "backend_plan", "privacy_plan", "plan_apply",
];
if (new Set(EXPECTED_TOOL_NAMES).size !== EXPECTED_TOOLS) throw new Error("EXPECTED_TOOL_NAMES does not hold EXPECTED_TOOLS names");
// The isolated copy gets what npm publishes (scripts/check-package.mjs has the full list) and nothing else.
const PACKAGE_FILES = ["dist", "config", "package.json", "README.md", "LICENSE", "THIRD_PARTY_LICENSES"];

/** Runs the offline checks against `entry` started in `cwd`; returns the result lines and tool names. */
async function smoke(entry, { cwd, env = process.env, print = () => {}, era = "2025" }) {
  const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-smoke-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    cwd,
    env: { ...env, HACKATHON_OPS_HOME: home, GITHUB_TOKEN: "", GITHUB_APP_ID: "" },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => (stderr += chunk));
  const client = new Client({ name: "smoke", version: "0.0.0" }, era === "2026" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {});
  const call = async (name, args) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: !!res.isError, text: res.content[0]?.text ?? "" };
  };
  const lines = [];
  const log = (line) => {
    lines.push(line);
    print(line);
  };
  const expect = (ok, what) => {
    if (!ok) throw new Error(`smoke (${entry}): ${what}\nserver stderr:\n${stderr}`);
  };

  try {
    await client.connect(transport).catch((err) => expect(false, `server did not start (${err.message})`));
    // The version the server reports must be the version npm publishes (SPEC 17, 0.2.0 release prep).
    const reported = client.getServerVersion()?.version;
    log(`server version: ${reported}`);
    expect(reported === PACKAGE_VERSION, `server reports version ${reported}, package.json is ${PACKAGE_VERSION}`);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    log(`tools (${tools.length}): ${names.join(", ")}`);
    expect(tools.length === EXPECTED_TOOLS, `expected ${EXPECTED_TOOLS} tools, got ${tools.length}`);
    const missing = EXPECTED_TOOL_NAMES.filter((n) => !names.includes(n));
    const unexpected = names.filter((n) => !EXPECTED_TOOL_NAMES.includes(n));
    expect(missing.length + unexpected.length === 0, `tool names changed: missing ${missing.join(", ") || "none"}; unexpected ${unexpected.join(", ") || "none"}`);
    const noSchema = tools.filter((t) => t.inputSchema?.type !== "object").map((t) => t.name);
    expect(noSchema.length === 0, `tools without an object inputSchema: ${noSchema.join(", ")}`);

    const init = await call("setup_wizard", { event_id: "smoke-test", org: "some-org" });
    log(`setup_wizard: ${init.isError ? "ERROR " + init.text : `${JSON.parse(init.text).status}, valid=${JSON.parse(init.text).valid}`}`);
    expect(!init.isError && JSON.parse(init.text).status === "created", "setup_wizard did not create the event");

    // Fill the placeholder sheet link the way an operator would.
    const yamlFile = path.join(home, "events", "smoke-test", "event.yaml");
    writeFileSync(yamlFile, readFileSync(yamlFile, "utf8").replace("<id>", "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"));

    const again = await call("setup_wizard", { event_id: "smoke-test", org: "some-org" });
    log(`setup_wizard again: ${again.isError ? "ERROR " + again.text : `${JSON.parse(again.text).status}, valid=${JSON.parse(again.text).valid}`}`);
    expect(!again.isError && JSON.parse(again.text).valid === true, "setup_wizard again did not find a valid event.yaml");

    const audit = await call("status", { event: "smoke-test", section: "audit" });
    log(`status section audit: ${audit.isError ? "ERROR " + audit.text : `${JSON.parse(audit.text).length} rows`}`);
    expect(!audit.isError && JSON.parse(audit.text).length === 0, "status section audit failed or returned rows for a new event");

    // A grouped tool's shared input fills no defaults (SPEC 12.4): in 0.3.0 the SDK filled audit's limit into every
    // status call, so section github and status without section refused it.
    const reviewers = await call("status", { event: "smoke-test", section: "github" });
    log(`status section github: ${reviewers.isError ? "ERROR " + reviewers.text : `${JSON.parse(reviewers.text).length} reviewers`}`);
    expect(!reviewers.isError && JSON.parse(reviewers.text).length === 0, "status section github failed or listed reviewers for a new event");
    const report = await call("status", { event: "smoke-test" });
    log(`status without credentials: ${report.isError ? report.text.split("\n")[0] : "unexpectedly ok"}`);
    expect(report.isError && !/does not apply/.test(report.text), "status without section refused its own arguments or ran without credentials");

    // core inside the bundle: the reference example (presets come from dist/presets, the profile from home).
    cpSync(path.join(root, "..", "..", "examples", "reference-2track"), home, { recursive: true });
    const got = await call("event_get", { event: "example-2027" });
    const view = got.isError ? null : JSON.parse(got.text);
    const hackathon = view?.view?.tracks?.find((t) => t.id === "hackathon")?.places?.[0];
    log(`event_get: ${got.isError ? "ERROR " + got.text : `${view.format}, ${view.check.errors} errors, kit ${view.view?.kit_version}, hackathon max_total ${hackathon?.max_total}`}`);
    expect(!got.isError && view.format === "v2" && view.check.errors === 0, "event_get did not read the reference example without errors");
    expect(view.view.kit_version === PACKAGE_VERSION, `event_get reports kit ${view.view.kit_version}, package.json is ${PACKAGE_VERSION}`);
    expect(hackathon?.max_total === 100, "event_get did not compute max_total 100 for the reference example");

    // The scoring engine on the golden case: team 03 judged 76 and 84 with 27 of 180 votes scores 80.99.
    const sheet = (judge, total) => ({ judge, team: "03", scores: { idea: total / 4, done: total / 4, ux: total / 4, arch: total / 4 } });
    const votes = [80, 36, 27, 18, 9, 3, 0, 4, 2, 1];
    const sample = {
      teams: votes.map((_, i) => ({ id: String(i + 1).padStart(2, "0"), track: "hackathon" })),
      scores: [sheet("j1", 76), sheet("j2", 84)],
      votes: Object.fromEntries(votes.map((v, i) => [String(i + 1).padStart(2, "0"), v])),
    };
    const planned = await call("event_plan", { event: "example-2027", sample });
    const plan = planned.isError ? null : JSON.parse(planned.text);
    const top = plan?.info?.simulation?.after?.teams?.[0];
    log(`event_plan: ${planned.isError ? "ERROR " + planned.text : `revision ${plan.info.target.revision}, ${plan.changes.length} change, top ${top?.id} ${top?.score}`}`);
    expect(!planned.isError && plan.plan_id && plan.info.target.revision === 1, "event_plan did not plan revision 1 of the reference example");
    expect(top?.id === "03" && top?.score === 80.99, "event_plan's trial did not give team 03 the golden score 80.99");

    const badId = await call("status", { event: "../etc", section: "audit" });
    log(`path traversal refused: ${badId.isError}`);
    expect(badId.isError, "status section audit accepted ../etc");

    const noCreds = await call("doctor", { event: "smoke-test" });
    log(`doctor without credentials: ${noCreds.isError ? noCreds.text.split("\n")[0] : "unexpectedly ok"}`);
    expect(noCreds.isError, "doctor ran without credentials");
    // Node 22 prints this warning when node:sqlite loads (Node 24.15+ and 26 do not). src/index.ts hides it by
    // loading node:sqlite only after its filter is set, so a bundle that hoisted the import would print it
    // here on Node 22. scripts/check-package.mjs checks the import itself on every Node version.
    expect(!stderr.includes("SQLite is an experimental feature"), "node:sqlite's ExperimentalWarning reached stderr");
    return { lines, tools: tools.map((t) => t.name) };
  } finally {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  }
}

/** A copy of the package in a fresh temp folder. Node looks for packages in every parent's node_modules. */
function isolatedCopy() {
  // It also looks in $HOME/.node_modules and $HOME/.node_libraries (the isolated run gets HOME set to the
  // copy) and in <prefix>/lib/node next to the Node binary, which no environment variable moves.
  const prefixLib = path.resolve(process.execPath, process.platform === "win32" ? ".." : "../..", "lib", "node");
  if (existsSync(prefixLib)) throw new Error(`${prefixLib} exists and Node loads packages from it, so no copy of the package is isolated`);
  const dir = mkdtempSync(path.join(tmpdir(), "hackathon-ops-isolated-"));
  for (let d = dir; ; d = path.dirname(d)) {
    if (existsSync(path.join(d, "node_modules"))) {
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`${d} has a node_modules folder, so a copy under ${tmpdir()} is not isolated; set TMPDIR elsewhere`);
    }
    if (path.dirname(d) === d) break;
  }
  try {
    for (const f of PACKAGE_FILES) cpSync(path.join(root, f), path.join(dir, f), { recursive: true });
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`could not copy the package (${err.message}); run npm run build first`);
  }
  return dir;
}

const repo = await smoke(path.join(root, "dist", "index.js"), { cwd: root, print: (line) => console.log(line) });
const modern = await smoke(path.join(root, "dist", "index.js"), { cwd: root, era: "2026" });
if (modern.lines.join("\n") !== repo.lines.join("\n")) throw new Error(`a 2026-07-28 client saw different results:\n${modern.lines.join("\n")}`);
console.log("2026-07-28 client (server/discover): same results");

const copy = isolatedCopy();
try {
  // No module search paths or preloads from this environment either: no NODE_PATH or NODE_OPTIONS, and a
  // home folder without .node_modules or .node_libraries.
  const { NODE_PATH, NODE_OPTIONS, ...env } = process.env;
  const isolated = await smoke(path.join(copy, "dist", "index.js"), { cwd: copy, env: { ...env, HOME: copy, USERPROFILE: copy }, era: "2026" });
  if (isolated.lines.join("\n") !== repo.lines.join("\n")) {
    throw new Error(`the isolated copy behaved differently:\n${isolated.lines.join("\n")}`);
  }
  console.log(`isolated copy (no node_modules, only ${PACKAGE_FILES.join(", ")}): same ${isolated.tools.length} tools, same results`);
} finally {
  rmSync(copy, { recursive: true, force: true });
}
