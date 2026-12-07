// B7: the tarball npm publishes, installed into an empty folder and started with npx, shows the same surface (B1).
// npm pack skips the prepack build (--ignore-scripts): the test runs on the bundle that is already built.
// The last test starts the tarball the way an MCP client config does, `npx -y <package>` with no command (SPEC 18.1).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { REPO, startServer } from "./harness.js";
import { expectSurface, VERSION } from "./surface.js";

const npm = (args: string[], cwd: string) => execFileSync("npm", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });

describe("npm pack -> npm install -> npx", () => {
  let dir: string;
  let app: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "hackathon-ops-pack-"));
    npm(["pack", "--workspace", "packages/mcp", "--ignore-scripts", "--pack-destination", dir], REPO);
    app = path.join(dir, "app");
    mkdirSync(app);
    writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "e2e-install", version: "0.0.0", private: true }));
    npm(["install", "--offline", "--no-audit", "--no-fund", path.join(dir, `simple-hackathon-ops-mcp-${VERSION}.tgz`)], app);
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("installs the package alone and serves the same tools through npx", async () => {
    expect(readdirSync(path.join(app, "node_modules")).filter((n) => !n.startsWith("."))).toEqual(["simple-hackathon-ops-mcp"]);
    const server = await startServer({ command: { command: "npx", args: ["--no-install", "simple-hackathon-ops-mcp"], cwd: app } });
    try {
      await expectSurface(server.client);
      expect(server.stderr()).toContain(`v${VERSION} ready on stdio`);
      const status = await server.call("setup_status");
      expect(status.json).toMatchObject({ ready: false, home: server.home, events: [] });
    } finally {
      await server.close();
    }
  });

  it("installs the simple-hackathon CLI with it (SPEC 18.1)", () => {
    const example = path.join(REPO, "examples", "company-internal", "events", "corp-hack-2027", "event.yaml");
    const npx = (args: string[]) => execFileSync("npx", ["--no-install", ...args], { cwd: app, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    expect(npx(["simple-hackathon", "check", example])).toContain("검사 결과: 오류 0개");
    expect(npx(["simple-hackathon-ops-mcp", "check", example])).toContain("검사 결과: 오류 0개");
  });

  // `npx -y simple-hackathon-ops-mcp@<version>` installs the package and runs the bin npm picks from its manifest. The
  // registry stores the bin keys sorted, so this tarball goes in with them sorted. In 0.4.0 both bins named one file,
  // npx took the first key, simple-hackathon, and every MCP client config started the CLI instead of the server.
  it("starts the server from npx -y <package> without a command, with the bin keys in the registry's order", async () => {
    const copy = path.join(dir, "registry-order");
    cpSync(path.join(app, "node_modules", "simple-hackathon-ops-mcp"), copy, { recursive: true });
    const manifest = JSON.parse(readFileSync(path.join(copy, "package.json"), "utf8"));
    manifest.bin = Object.fromEntries(Object.entries(manifest.bin).sort(([a], [b]) => (a < b ? -1 : 1)));
    expect(Object.keys(manifest.bin)[0]).toBe("simple-hackathon");
    writeFileSync(path.join(copy, "package.json"), JSON.stringify(manifest, null, 2));
    const registry = path.join(dir, "registry");
    mkdirSync(registry);
    npm(["pack", copy, "--ignore-scripts", "--pack-destination", registry], dir);
    const spec = `file:${path.join(registry, `simple-hackathon-ops-mcp-${VERSION}.tgz`)}`;
    const empty = path.join(dir, "empty");
    mkdirSync(empty);
    const env = { npm_config_cache: path.join(dir, "npx-cache"), npm_config_update_notifier: "false" };

    const server = await startServer({ command: { command: "npx", args: ["-y", spec], cwd: empty }, env });
    try {
      await expectSurface(server.client);
      expect(server.stderr()).toContain(`v${VERSION} ready on stdio`);
    } finally {
      await server.close();
    }

    // The CLI stays the CLI: with a command, and as the simple-hackathon bin (without a command it prints the usage).
    const example = path.join(REPO, "examples", "company-internal", "events", "corp-hack-2027", "event.yaml");
    const npx = (args: string[]) =>
      spawnSync("npx", ["-y", ...args], { cwd: empty, env: { ...process.env, ...env }, encoding: "utf8", input: "", timeout: 60_000, shell: process.platform === "win32" });
    for (const args of [[spec, "check", example], ["-p", spec, "simple-hackathon", "check", example]]) {
      const out = npx(args);
      expect(out.status, out.stderr).toBe(0);
      expect(out.stdout).toContain("검사 결과: 오류 0개");
    }
    const usage = npx(["-p", spec, "simple-hackathon"]);
    expect(usage.status).toBe(2);
    expect(usage.stderr).toMatch(/^명령이 없습니다\.\n\n사용법:/);
    expect(usage.stderr).not.toContain("ready on stdio");
  }, 120_000);
});
