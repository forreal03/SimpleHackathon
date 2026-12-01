// The fake clasp's contract: the commands the kit runs, their state, and the failure modes (SPEC 8.2, 8.6).
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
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
    expect(clasp("push").stdout).toBe("Pushed 2 files.\n");
    expect(clasp("create-version", "v1").stdout).toBe("Created version 1.\n");
    const deployed = clasp("create-deployment", "--versionNumber", "1").stdout;
    const id = /Deployed (\S+) @1/.exec(deployed)![1]!;
    clasp("push");
    clasp("create-version", "v2");
    expect(clasp("update-deployment", id, "--versionNumber", "2").stdout).toBe(`Deployed ${id} @2.\nWeb app: https://script.google.com/macros/s/${id}/exec\n`);
    const [project] = Object.values(readState(ws.home).projects) as { files: { name: string }[]; deployments: unknown[] }[];
    expect(project!.files.map((f) => f.name)).toEqual(["Core.gs", "appsscript.json"]);
    expect(project!.deployments).toHaveLength(1);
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
