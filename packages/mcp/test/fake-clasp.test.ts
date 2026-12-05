// The fake clasp's contract: the commands the kit runs, their state, and the failure modes (SPEC 8.2, 8.6).
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs test helper without type declarations
import { FAILURES, readState, run, writeState } from "./fake-clasp.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-clasp.mjs");

function workspace() {
  const home = mkdtempSync(path.join(tmpdir(), "fake-clasp-"));
  const cwd = path.join(home, "project");
  mkdirSync(path.join(cwd, "src"), { recursive: true });
  writeFileSync(path.join(cwd, "src", "Core.gs"), "function doGet() {}");
  writeFileSync(path.join(cwd, "src", "appsscript.json"), "{}");
  return { home, cwd };
}

describe("fake clasp", () => {
  it("creates a sheet-bound script, pushes, versions and deploys to one deployment id", () => {
    const ws = workspace();
    const clasp = (...argv: string[]) => run(argv, ws);
    expect(clasp("show-authorized-user").stdout).toContain("logged in as owner@example.com");
    expect(clasp("create-script", "--type", "sheets", "--title", "Event", "--rootDir", "src").stdout).toMatch(/Created new script: https:\/\/script\.google\.com\/d\/script-\d+\/edit/);
    writeFileSync(path.join(ws.cwd, "src", "appsscript.json"), "{}");
    expect(clasp("push").stdout).toBe("Pushed 2 files at 3:47:49 AM.\n└─ src/Core.gs\n└─ src/appsscript.json\n");
    expect(clasp("list-versions").stdout).toBe("No deployed versions of script.\n");
    expect(clasp("create-version", "v1").stdout).toBe("Created version 1\n");
    const deployed = clasp("create-deployment", "--versionNumber", "1").stdout;
    const id = /^Deployed (\S+) @1\n$/.exec(deployed)![1]!;
    expect(clasp("open-web-app", id).stdout).toBe(`Open https://script.google.com/macros/s/${id}/exec in your browser to continue.\n`);
    clasp("push");
    clasp("create-version", "v2");
    expect(clasp("update-deployment", id, "--versionNumber", "2").stdout).toBe(`Redeployed ${id} @2\n`);
    expect(clasp("list-versions").stdout).toBe("Found 2 versions.\n1 - v1\n2 - v2\n");
    const [project] = Object.values(readState(ws.home).projects) as { files: { name: string }[]; deployments: unknown[] }[];
    expect(project!.files.map((f) => f.name)).toEqual(["Core.gs", "appsscript.json"]);
    expect(project!.deployments).toHaveLength(1);
  });

  it("prints what the real clasp 3.4.1 printed in M3 step B", () => {
    const real = JSON.parse(readFileSync(path.join(path.dirname(CLI), "../../backend/test/fixtures/google-real.json"), "utf8")).clasp;
    const ws = workspace();
    const clasp = (...argv: string[]) => run(argv, ws);
    // Ids differ; the words around them must not.
    const shape = (lines: string[]) => lines.map((l) => l.replace(/<[A-Z_]+>|script-\d+|sheet-\d+|AKfycb-[\w-]+|\d+ files at [\d:]+ [AP]M/g, "*"));
    expect(clasp("show-authorized-user").stdout.trim().replace(/owner@example\.com/, "<ACCOUNT>")).toBe(real["show-authorized-user"].logged_in.stdout);
    const created = clasp("create-script", "--type", "sheets", "--title", "Event", "--rootDir", "src").stdout.trim().split("\n");
    expect(shape(created)).toEqual(shape(real["create-script --type sheets --title <TITLE> --rootDir src"].stdout));
    const conf = JSON.parse(readFileSync(path.join(ws.cwd, ".clasp.json"), "utf8"));
    expect(typeof conf.parentId).toBe(typeof real["create-script --type sheets --title <TITLE> --rootDir src"].clasp_json.parentId);
    expect(clasp("list-versions").stdout.trim()).toBe(real["list-versions"].none.stdout[0]);
    expect(clasp("create-version", "v1").stdout.trim()).toBe(real["create-version <description>"].stdout[0]);
    const id = /Deployed (\S+) @1/.exec(clasp("create-deployment", "--versionNumber", "1").stdout)![1]!;
    expect(shape([clasp("open-web-app", id).stdout.trim()])).toEqual(shape(real["open-web-app <DEPLOYMENT_ID>"].stdout));
    clasp("create-version", "v2");
    expect(shape([clasp("update-deployment", id, "--versionNumber", "2").stdout.trim()])).toEqual(shape(real["update-deployment <DEPLOYMENT_ID> --versionNumber 2 --description <description>"].stdout));
    writeState(ws.home, { ...readState(ws.home), user: null });
    expect(clasp("show-authorized-user").stdout.trim()).toBe(real["show-authorized-user"].logged_out.stdout);
    expect(FAILURES.not_downloaded).toBe(real.not_downloaded.stderr);
  });

  it("fails every command the way the situation does, as a separate process", () => {
    const ws = workspace();
    writeState(ws.home, { ...readState(ws.home), fail: "api_disabled" });
    let stderr = "";
    try {
      execFileSync(process.execPath, [CLI, "show-authorized-user"], { cwd: ws.cwd, env: { ...process.env, FAKE_CLASP_HOME: ws.home }, stdio: "pipe" });
    } catch (e) {
      stderr = String((e as { stderr: Buffer }).stderr);
    }
    expect(stderr).toContain(FAILURES.api_disabled);
  });
});
