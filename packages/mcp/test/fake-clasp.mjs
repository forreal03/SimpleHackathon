#!/usr/bin/env node
// A stand-in for clasp 3.4.1 (SPEC 8.2 Tier 1) in tests: only the commands the kit runs, with the state in
// $FAKE_CLASP_HOME/state.json. `push` stores the project's files there, so a test can load the pushed code into
// the backend harness and serve it with the fake web app. Setting "fail" in the state makes every command fail the
// way that situation does. The output and error texts are stand-ins; M3 step B replaces them with what the real
// clasp prints, and the kit's parsing is tested against those.
//
// The e2e preload (test/e2e/preload.mjs) runs this file in place of `npx -y @google/clasp@<version>`.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FAILURES = {
  not_downloaded: 'npm error npx canceled due to missing packages and no YES option: ["@google/clasp@3.4.1"]',
  not_logged_in: "Error: No credentials found. Run clasp login.",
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
    if (command === "show-authorized-user") out.push(state.user ? `You are logged in as ${state.user}.` : "You are not logged in.");
    else if (command === "create-script") {
      if (flag("type") !== "sheets") throw new Error("the kit always creates a sheets-bound script");
      const scriptId = id("script-");
      const parentId = id("sheet-");
      state.projects[scriptId] = { parentId, title: flag("title") ?? "Untitled", files: [], versions: [], deployments: [] };
      writeFileSync(path.join(cwd, ".clasp.json"), JSON.stringify({ scriptId, rootDir: flag("rootDir") ?? ".", parentId: [parentId] }));
      out.push(`Created new document: https://drive.google.com/open?id=${parentId}`, `Created new script: https://script.google.com/d/${scriptId}/edit`);
    } else if (command === "push") {
      const { conf, p } = project();
      const dir = path.resolve(cwd, conf.rootDir ?? ".");
      p.files = readdirSync(dir)
        .filter((f) => /\.(gs|js|html)$/.test(f) || f === "appsscript.json")
        .sort()
        .map((name) => ({ name, source: readFileSync(path.join(dir, name), "utf8") }));
      out.push(`Pushed ${p.files.length} files.`);
    } else if (command === "create-version") {
      const { p } = project();
      if (p.versions.length >= 200) return { code: 1, stdout: "", stderr: FAILURES.version_limit };
      p.versions.push({ versionNumber: p.versions.length + 1, description: rest.find((a) => !a.startsWith("--")) ?? "", files: p.files });
      out.push(`Created version ${p.versions.length}.`);
    } else if (command === "list-versions") {
      const { p } = project();
      out.push(...p.versions.map((v) => `${v.versionNumber} - ${v.description}`));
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
      // B: whether clasp 3.4.1 prints the web app address; the kit only uses an address it is given (SPEC 8.4 step 4).
      out.push(`Deployed ${d.deploymentId} @${versionNumber}.`, `Web app: https://script.google.com/macros/s/${d.deploymentId}/exec`);
    } else if (command === "list-deployments") {
      const { p } = project();
      out.push(`${p.deployments.length} Deployments.`, ...p.deployments.map((d) => `- ${d.deploymentId} @${d.versionNumber} - ${d.description}`));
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
