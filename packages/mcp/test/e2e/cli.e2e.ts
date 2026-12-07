// SPEC 18.1 and CFG-5: the simple-hackathon CLI ships in the npm package as the same file. With a command the bundle
// runs core's commands instead of the MCP server, and under the bin name simple-hackathon it prints the usage alone.
// Without an argument it is the server, which every other e2e file starts.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DIST, REPO } from "./harness.js";
import { VERSION } from "./surface.js";

const COMPANY = path.join(REPO, "examples", "company-internal", "events", "corp-hack-2027", "event.yaml");
const REFERENCE = path.join(REPO, "examples", "reference-2track", "events", "example-2027", "event.yaml");

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), "hackathon-ops-cli-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the bundle (or another path to it) with stdin closed, as a terminal or CI would. */
const run = (args: string[], file = DIST) => spawnSync(process.execPath, [file, ...args], { cwd: dir, encoding: "utf8", input: "", timeout: 20_000 });

describe("the simple-hackathon CLI in the bundle", () => {
  it("checks a config and exits 0 without starting the server", () => {
    const out = run(["check", COMPANY]);
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).toMatch(/^INFO  V3 {9}scoring\.criteria: /);
    expect(out.stdout).toContain("검사 결과: 오류 0개, 경고 0개, 정보 1개");
    expect(out.stderr).not.toContain("ready on stdio");

    const json = run(["check", REFERENCE, "--json"]);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout).summary).toEqual({ errors: 0, warnings: 1, infos: 1 });
  });

  it("builds event.json into the site folder with this package's kit version and the revision", () => {
    const site = path.join(dir, "site");
    const out = run(["build", REFERENCE, "--site", site, "--revision", "2"]);
    expect(out.status, out.stderr).toBe(0);
    const json = JSON.parse(readFileSync(path.join(site, "event.json"), "utf8"));
    expect(json).toMatchObject({ revision: 2, schema: 2, kit: { version: VERSION }, event: { id: "example-2027" } });
    expect(json).not.toHaveProperty("roster");
    expect(json).not.toHaveProperty("github");
  });

  it("migrates a 0.1.0 event.yaml, which event_get points to, and exports a work folder", () => {
    const old = path.join(dir, "old.yaml");
    writeFileSync(old, readFileSync(path.join(REPO, "packages", "core", "test", "vectors", "mcp-0.1.0-event.yaml")));
    const migrated = run(["migrate", old, "--from", "0.1.0", "--out", path.join(dir, "v2")]);
    expect(migrated.status, migrated.stderr).toBe(0);
    expect(existsSync(path.join(dir, "v2", "events", "example", "event.yaml"))).toBe(true);

    const home = path.join(dir, "home");
    cpSync(path.join(REPO, "examples", "company-internal"), home, { recursive: true });
    const exported = run(["export", "--dev", path.join(dir, "repo"), "--home", home]);
    expect(exported.status, exported.stderr).toBe(0);
    expect(exported.stdout).toContain("HACKATHON_OPS_HOME");
    expect(readFileSync(path.join(dir, "repo", ".gitignore"), "utf8")).toContain("secrets.env");
  });

  it("exits 1 for a config with errors and 2 with the usage for bad arguments", () => {
    expect(run(["check", path.join(dir, "missing.yaml")]).status).toBe(1);
    for (const args of [["lint"], ["build", COMPANY], ["build", COMPANY, "--out", dir]]) {
      const out = run(args);
      expect(out.status, args.join(" ")).toBe(2);
      expect(out.stderr).toContain("사용법:");
    }
  });

  it.skipIf(process.platform === "win32")("prints the usage when called as simple-hackathon with no command", () => {
    const bin = path.join(dir, "simple-hackathon");
    symlinkSync(DIST, bin);
    const out = run([], bin);
    expect(out.status).toBe(2);
    expect(out.stderr).toMatch(/^명령이 없습니다\.\n\n사용법:/);
    expect(out.stderr).not.toContain("ready on stdio");
  });

  // The simple-hackathon bin is dist/cli.js (SPEC 18.1), which npm's Windows shim runs by its own path.
  it("prints the usage from dist/cli.js with no command", () => {
    const out = run([], path.join(path.dirname(DIST), "cli.js"));
    expect(out.status).toBe(2);
    expect(out.stderr).toMatch(/^명령이 없습니다\.\n\n사용법:/);
    expect(out.stderr).not.toContain("ready on stdio");
  });
});
