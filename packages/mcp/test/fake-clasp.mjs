#!/usr/bin/env node
// A stand-in for clasp 3.4.1 (SPEC 8.2 Tier 1) in tests: only the commands the kit runs, with the state in
// $FAKE_CLASP_HOME/state.json. `push` stores the project's files there, so a test can load the pushed code into
// the backend harness and serve it with the fake web app. Setting "fail" in the state makes every command fail the
// way that situation does. The output follows what the real clasp 3.4.1 printed in M3 step B (2026-12-06,
// packages/backend/test/fixtures/google-real.json); the failure texts of not_logged_in and not_downloaded are real,
// the other three are guesses no test account could produce.
//
// The e2e preload (test/e2e/preload.mjs) runs this file in place of `npx -y @google/clasp@<version>`.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FAILURES = {
  not_downloaded: 'npm error npx canceled due to missing packages and no YES option: ["@google/clasp@3.4.1"]',
  not_logged_in: "No credentials found.",
  api_disabled: "User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings then retry.",
  policy: "Error: Access blocked: your organization's policy does not allow this app.",
  version_limit: "Error: Version limit reached (200).",
};

const stateFile = (home) => path.join(home, "state.json");
export function readState(home) {
  return existsSync(stateFile(home)) ? JSON.parse(readFileSync(stateFile(home), "utf8")) : { user: "owner@example.com", fail: null, next: 1, projects: {} };
}
export function writeState(home, state) {
  mkdirSync(home, { recursive: true });
  writeFileSync(stateFile(home), JSON.stringify(state, null, 2));
}

/** Runs one clasp command line; returns { code, stdout, stderr }. */
export function run(argv, { home, cwd }) {
  const state = readState(home);
  const out = [];
  const flag = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const [command, ...rest] = argv;
  if (state.fail) return { code: 1, stdout: "", stderr: FAILURES[state.fail] ?? state.fail };
  const id = (prefix) => `${prefix}${String(state.next++).padStart(4, "0")}`;
  const project = () => {
    const conf = JSON.parse(readFileSync(path.join(cwd, ".clasp.json"), "utf8"));
    const p = state.projects[conf.scriptId];
    if (!p) throw new Error(`Script ${conf.scriptId} not found.`);
    return { conf, p };
  };
  try {
    if (command === "show-authorized-user") out.push(state.user ? `You are logged in as ${state.user}.` : "Not logged in.");
    else if (command === "create-script") {
      if (flag("type") !== "sheets") throw new Error("the kit always creates a sheets-bound script");
      const scriptId = id("script-");
      const parentId = id("sheet-");
      state.projects[scriptId] = { parentId, title: flag("title") ?? "Untitled", files: [], versions: [], deployments: [] };
      const rootDir = flag("rootDir") ?? ".";
      writeFileSync(path.join(cwd, ".clasp.json"), JSON.stringify({ scriptId, rootDir, parentId }));
      // Like the real one, it clones the new project's default manifest into rootDir.
      mkdirSync(path.join(cwd, rootDir), { recursive: true });
      writeFileSync(path.join(cwd, rootDir, "appsscript.json"), JSON.stringify({ timeZone: "America/New_York", dependencies: {}, exceptionLogging: "STACKDRIVER", runtimeVersion: "V8" }, null, 2));
      out.push(`Created new document: https://drive.google.com/open?id=${parentId}`, `Created new script: https://script.google.com/d/${scriptId}/edit`, `└─ ${rootDir}/appsscript.json`, "Cloned one file..");
    } else if (command === "push") {
      const { conf, p } = project();
      const dir = path.resolve(cwd, conf.rootDir ?? ".");
      p.files = readdirSync(dir)
        .filter((f) => /\.(gs|js|html)$/.test(f) || f === "appsscript.json")
        .sort()
        .map((name) => ({ name, source: readFileSync(path.join(dir, name), "utf8") }));
      out.push(`Pushed ${p.files.length} files at 3:47:49 AM.`, ...p.files.map((f) => `└─ ${conf.rootDir ?? "."}/${f.name}`));
    } else if (command === "create-version") {
      const { p } = project();
      if (p.versions.length >= 200) return { code: 1, stdout: "", stderr: FAILURES.version_limit };
      p.versions.push({ versionNumber: p.versions.length + 1, description: rest.find((a) => !a.startsWith("--")) ?? "", files: p.files });
      out.push(`Created version ${p.versions.length}`);
    } else if (command === "list-versions") {
      const { p } = project();
      const n = p.versions.length;
      out.push(n ? `Found ${n} version${n === 1 ? "" : "s"}.` : "No deployed versions of script.", ...p.versions.map((v) => `${v.versionNumber} - ${v.description}`));
    } else if (command === "create-deployment" || command === "update-deployment") {
      const { p } = project();
      const deploymentId = command === "update-deployment" ? rest[0] : flag("deploymentId");
      const versionNumber = Number(flag("versionNumber") ?? p.versions.length);
      if (!p.versions[versionNumber - 1]) throw new Error(`Version ${versionNumber} does not exist.`);
      let d = deploymentId ? p.deployments.find((x) => x.deploymentId === deploymentId) : null;
      if (deploymentId && !d) throw new Error(`Deployment ${deploymentId} not found.`);
      if (!d) p.deployments.push((d = { deploymentId: id("AKfycb-fake-deployment-"), versionNumber, description: "" }));
      d.versionNumber = versionNumber;
      d.description = flag("description") ?? d.description;
      // The real clasp prints no web app address here; `open-web-app` gives it (SPEC 8.4 step 4).
      out.push(`${deploymentId ? "Redeployed" : "Deployed"} ${d.deploymentId} @${versionNumber}`);
    } else if (command === "list-deployments") {
      const { p } = project();
      const n = p.deployments.length + 1;
      out.push(`Found ${n} deployment${n === 1 ? "" : "s"}.`, "- AKfycb-fake-head @HEAD ", ...p.deployments.map((d) => `- ${d.deploymentId} @${d.versionNumber} - ${d.description}`));
    } else if (command === "open-web-app") {
      const { p } = project();
      const d = p.deployments.find((x) => x.deploymentId === rest[0]);
      if (!d) throw new Error("No web app entry point found.");
      // Not a TTY: the real clasp prints the address instead of opening a browser.
      out.push(`Open https://script.google.com/macros/s/${d.deploymentId}/exec in your browser to continue.`);
    } else throw new Error(`Unknown command "clasp ${command}" (not one the kit runs).`);
  } catch (e) {
    return { code: 1, stdout: "", stderr: `Error: ${e.message}` };
  }
  writeState(home, state);
  return { code: 0, stdout: out.join("\n") + "\n", stderr: "" };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = process.env.FAKE_CLASP_HOME;
  if (!home) {
    process.stderr.write("fake clasp: FAKE_CLASP_HOME is not set\n");
    process.exit(2);
  }
  const result = run(process.argv.slice(2), { home, cwd: process.cwd() });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr ? `${result.stderr}\n` : "");
  process.exit(result.code);
}
