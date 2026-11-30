// B2 and B3: setup_status reports state and next steps without secret values, and setup_wizard action github opens a
// one-time page on 127.0.0.1 over HTTP that closes after one use or 15 minutes. GitHub is a fake server in this test.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { clock, exampleHome, startServer } from "./harness.js";

const pem = () => generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
/** The lines of a PEM that are key material, and its base64 as secrets.env stores it. */
const secretParts = (key: string) => [...key.split("\n").filter((l) => l && !l.startsWith("-----")), Buffer.from(key).toString("base64").slice(0, 60)];
// Built at run time so that no token-shaped string sits in the repository (secret scan).
const FAKE_TOKEN = ["ghp", randomBytes(27).toString("base64url").replace(/[-_]/g, "a")].join("_");

/** Whether something accepts TCP connections on host:port. */
const listening = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
/** Whether the listener on 127.0.0.1:port is gone within two seconds (server.close() finishes asynchronously). */
async function closed(port: number) {
  for (let i = 0; i < 40; i++) {
    if (!(await listening("127.0.0.1", port))) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
    request(url, { headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body }));
    })
      .on("error", reject)
      .end();
  });
const stateOf = (html: string) => html.match(/name="state" value="([\w-]+)"/)![1]!;

describe("setup_status", () => {
  it("reports state and next steps but no secret values", async () => {
    const appKey = pem();
    const fileKey = pem();
    const home = exampleHome();
    writeFileSync(path.join(home, "config.json"), JSON.stringify({ github: { app_id: "860413579" }, operator: "e2e" }));
    writeFileSync(path.join(home, "secrets.env"), `GITHUB_APP_PRIVATE_KEY=${Buffer.from(fileKey).toString("base64")}\n`, { mode: 0o600 });

    const fromFile = await startServer({ home });
    const byEnv = await startServer({ home, env: { GITHUB_TOKEN: FAKE_TOKEN, GITHUB_APP_ID: "912837465", GITHUB_APP_PRIVATE_KEY: appKey.replace(/\n/g, "\\n") } });
    const tokenOnly = await startServer({ env: { GITHUB_TOKEN: FAKE_TOKEN } });
    try {
      const file = await fromFile.call("setup_status");
      expect(file.json).toMatchObject({
        ready: true,
        mode: { mode: "guided", from: "default" },
        settings: { file: "present", operator: true },
        github: { app_id: { from: "config.json" }, private_key: { from: "secrets.env", valid: true }, token: null, auth: "app" },
        events: [{ id: "example-2027", format: "v2", errors: 0 }],
      });
      expect(file.json.next).toEqual([expect.stringMatching(/Run doctor/)]);

      const env = await byEnv.call("setup_status");
      expect(env.json.github).toEqual({ app_id: { from: "env" }, private_key: { from: "env", valid: true }, token: "GITHUB_TOKEN", auth: "app" });

      const token = await tokenOnly.call("setup_status");
      expect(token.json).toMatchObject({ ready: true, github: { auth: "token", token: "GITHUB_TOKEN" } });
      expect(token.json.warnings.join("\n")).toMatch(/SET-9/);
      expect(token.json.next.join("\n")).toMatch(/setup_wizard \(action init\)/);

      for (const out of [file.text, env.text, token.text]) {
        expect(out).not.toContain(FAKE_TOKEN);
        expect(out).not.toContain("860413579");
        expect(out).not.toContain("912837465");
        for (const part of [...secretParts(appKey), ...secretParts(fileKey)]) expect(out).not.toContain(part);
        expect(out).not.toMatch(/PRIVATE KEY/);
      }
    } finally {
      await Promise.all([fromFile.close(), byEnv.close(), tokenOnly.close()]);
    }
  });
});

describe("setup_wizard action github", () => {
  const key = pem();
  const conversions: string[] = [];
  let github: Server;
  let githubUrl: string;
  beforeAll(async () => {
    // The fake GitHub API: only the manifest conversion the wizard calls.
    github = createServer((req, res) => {
      conversions.push(`${req.method} ${req.url}`);
      const ok = req.method === "POST" && /^\/app-manifests\/[\w-]+\/conversions$/.test(req.url ?? "");
      res.writeHead(ok ? 201 : 404, { "content-type": "application/json" });
      res.end(ok ? JSON.stringify({ id: 9001, slug: "hackathon-ops-example-org", client_id: "Iv1.e2e", pem: key }) : "{}");
    });
    await new Promise<void>((r) => github.listen(0, "127.0.0.1", r));
    githubUrl = `http://127.0.0.1:${(github.address() as { port: number }).port}`;
  });
  afterAll(() => github.close());

  it("opens a one-time HTTP page on 127.0.0.1 only, and closes it once the existing App is connected", async () => {
    const server = await startServer();
    try {
      const res = await server.call("setup_wizard", { action: "github", org: "example-org" });
      const url = new URL(res.json.url);
      expect(url.protocol).toBe("http:");
      expect(url.hostname).toBe("127.0.0.1");
      expect(url.pathname).toMatch(/^\/[\w-]{32}\/$/);
      expect(Date.parse(res.json.expires_at) - Date.now()).toBeGreaterThan(14 * 60_000);
      expect(Date.parse(res.json.expires_at) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
      const port = Number(url.port);

      const page = await get(url.href);
      expect(page.status).toBe(200);
      expect(page.type).toMatch(/^text\/html/);
      expect(page.body).toContain("https://github.com/organizations/example-org/settings/apps/new?state=");

      // Bound to 127.0.0.1 alone: not to ::1, not to the machine's other addresses; another Host name is refused.
      expect(await listening("127.0.0.1", port)).toBe(true);
      expect(await listening("::1", port)).toBe(false);
      const others = Object.values(networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === "IPv4");
      for (const i of others) expect(await listening(i!.address, port), i!.address).toBe(false);
      expect((await get(url.href, { host: `localhost:${port}` })).status).toBe(404);
      expect((await get(`http://127.0.0.1:${port}/not-the-token/`)).status).toBe(404);

      const post = (form: Record<string, string>) => fetch(`${url.href}key`, { method: "POST", body: new URLSearchParams(form) });
      expect((await post({ state: "forged", app_id: "12345", pem: key })).status).toBe(400);
      const done = await post({ state: stateOf(page.body), app_id: "12345", pem: key });
      expect(done.status).toBe(200);
      expect(await done.text()).not.toMatch(/PRIVATE KEY/);

      // Used once: the page is gone.
      expect(await closed(port)).toBe(true);
      expect(JSON.parse(readFileSync(path.join(server.home, "config.json"), "utf8"))).toEqual({ github: { app_id: "12345" } });
      expect(statSync(path.join(server.home, "secrets.env")).mode & 0o777).toBe(0o600);
      const status = await server.call("setup_status");
      expect(status.json.github).toMatchObject({ app_id: { from: "config.json" }, private_key: { from: "secrets.env", valid: true }, auth: "app" });
      for (const part of secretParts(key)) expect(status.text).not.toContain(part);
    } finally {
      await server.close();
    }
  });

  it("turns the manifest code into an App through (fake) GitHub and closes", async () => {
    const server = await startServer({ env: { E2E_FAKE_GITHUB: githubUrl } });
    try {
      const { json } = await server.call("setup_wizard", { action: "github", org: "example-org" });
      const url = new URL(json.url);
      const state = stateOf((await get(url.href)).body);
      expect((await get(`${url.href}callback?code=abc&state=forged`)).status).toBe(400);
      expect(conversions).toEqual([]);
      const done = await get(`${url.href}callback?code=abc&state=${state}`);
      expect(done.status).toBe(200);
      expect(done.body).toContain("https://github.com/apps/hackathon-ops-example-org/installations/new");
      expect(done.body).not.toMatch(/PRIVATE KEY/);
      expect(conversions).toEqual(["POST /app-manifests/abc/conversions"]);
      expect(await closed(Number(url.port))).toBe(true);
      expect(JSON.parse(readFileSync(path.join(server.home, "config.json"), "utf8")).github).toEqual({ app_id: "9001", slug: "hackathon-ops-example-org", client_id: "Iv1.e2e" });
      expect(existsSync(path.join(server.home, "secrets.env"))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("closes the page 15 minutes after it opened (the server's clock is moved)", async () => {
    const time = clock();
    const server = await startServer({ env: time.env });
    try {
      const { json } = await server.call("setup_wizard", { action: "github", org: "example-org" });
      const url = new URL(json.url);
      const state = stateOf((await get(url.href)).body);

      await time.set(14 * 60_000 + 50_000);
      expect((await get(url.href)).status).toBe(200);

      // The 15-minute timer runs on the moved clock and closes the listener; the key form no longer reaches it.
      await time.set(15 * 60_000 + 5_000);
      expect(await closed(Number(url.port))).toBe(true);
      const post = await fetch(`${url.href}key`, { method: "POST", body: new URLSearchParams({ state, app_id: "12345", pem: key }) }).catch(() => null);
      expect(post).toBeNull();
      expect(existsSync(path.join(server.home, "config.json"))).toBe(false);
    } finally {
      await server.close();
      time.remove();
    }
  });
});
