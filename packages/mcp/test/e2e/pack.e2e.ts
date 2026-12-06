// B7: the tarball npm publishes, installed into an empty folder and started with npx, shows the same surface (B1).
// npm pack skips the prepack build (--ignore-scripts): the test runs on the bundle that is already built.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
});
