// Two modes, setup_status, setup_wizard action github and the v2 init example (SPEC 4.2, 9, 17 items 13–15).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { initEventYaml } from "../src/ops/read.js";
import { loadEvent } from "../src/config/load.js";
import { loadV2Event } from "../src/event/source.js";
import { appCredentials, modeOf } from "../src/setup/settings.js";
import { closeWizard, startGithubWizard } from "../src/setup/wizard.js";
import { connectTo, exampleHome, REPO } from "./v2-helpers.js";

const EVENT = "example-2027";
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ENV = ["HACKATHON_OPS_MODE", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_PRIVATE_KEY_PATH", "GITHUB_TOKEN", "HACKATHON_OPS_GITHUB_FROM_GH", "HACKATHON_OPS_NO_KEYCHAIN", "HACKATHON_OPS_HOME"];

describe("modes, setup_status and the GitHub wizard", () => {
  let home: string;
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    for (const k of ENV) delete process.env[k];
    process.env.HACKATHON_OPS_NO_KEYCHAIN = "1"; // keep the test machine's keychain out of it
    home = exampleHome();
  });
  afterEach(() => {
    closeWizard();
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    rmSync(home, { recursive: true, force: true });
  });

  it("is guided by default, takes config.json, and the environment wins", async () => {
    const { call, restore } = await connectTo(home);
    try {
      expect(modeOf()).toEqual({ mode: "guided", from: "default" });
      const set = await call("setup_wizard", { action: "mode", mode: "developer" });
      expect(set.json).toEqual({ mode: "developer" });
      expect(JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"))).toEqual({ mode: "developer" });
      expect(modeOf()).toEqual({ mode: "developer", from: "config.json" });
      process.env.HACKATHON_OPS_MODE = "guided";
      expect(modeOf()).toEqual({ mode: "guided", from: "env" });
    } finally {
      restore();
    }
  });

  it("exports the work folder into a git-ready folder when switching to developer mode (MODE-2)", async () => {
    const repo = mkdtempSync(path.join(tmpdir(), "hackathon-ops-repo-"));
    const { call, restore } = await connectTo(home);
    try {
      writeFileSync(path.join(home, "secrets.env"), "GITHUB_APP_PRIVATE_KEY=fake\n", { mode: 0o600 });
      expect((await call("setup_wizard", { action: "mode", mode: "guided", export_to: repo })).text).toMatch(/only goes with mode developer/);
      expect((await call("setup_wizard", { action: "mode", mode: "developer", export_to: "relative/dir" })).text).toMatch(/absolute path/);
      const done = await call("setup_wizard", { action: "mode", mode: "developer", export_to: repo });
      expect(done.json).toMatchObject({ mode: "developer", exported_to: repo, not_copied: ["secrets.env"] });
      expect(done.json.tracked).toContain("events/example-2027/event.yaml");
      expect(existsSync(path.join(repo, "secrets.env"))).toBe(false);
      expect(JSON.parse(readFileSync(path.join(repo, "config.json"), "utf8"))).toEqual({ mode: "developer" });
      expect(readFileSync(path.join(repo, ".gitignore"), "utf8")).toMatch(/binding\.json/);
      expect((await call("setup_wizard", { action: "mode", mode: "developer", export_to: repo })).text).toMatch(/not exported: .*비어 있지 않습니다/);
    } finally {
      restore();
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("shows the JSON Patch and file only in developer mode (MODE-3)", async () => {
    const { call, restore } = await connectTo(home);
    try {
      const guided = await call("event_plan", { event: EVENT });
      expect(guided.json.display).toBe("guided");
      expect(guided.json.info.patch).toEqual({ count: 1, note: expect.any(String) });
      expect(guided.json.info.layer).toBe("event");
      expect(guided.json.info.file).toBeUndefined();
      expect(guided.json.info.check).toBeDefined();
      process.env.HACKATHON_OPS_MODE = "developer";
      const dev = await call("event_plan", { event: EVENT });
      expect(dev.json.info.patch.ops).toHaveLength(1);
      expect(dev.json.info.file).toBe(`events/${EVENT}/event.yaml`);
    } finally {
      restore();
    }
  });

  it("setup_status says what is missing without values", async () => {
    const { call, restore } = await connectTo(home);
    try {
      const empty = await call("setup_status", {});
      expect(empty.json).toMatchObject({ ready: false, mode: { mode: "guided", from: "default" }, github: { app_id: null, private_key: null, auth: null } });
      expect(empty.json.events).toEqual([{ id: EVENT, format: "v2", errors: 0, warnings: expect.any(Number), github_ops: true, backend: null }]);
      expect(empty.json.next.join("\n")).toMatch(/setup_wizard action github/);

      process.env.GITHUB_TOKEN = "ghp_" + "x".repeat(36);
      const token = await call("setup_status", {});
      expect(token.json.github.auth).toBe("token");
      expect(token.json.warnings.join("\n")).toMatch(/SET-9/);
      expect(token.text).not.toContain("ghp_");

      process.env.GITHUB_APP_ID = "12345";
      process.env.GITHUB_APP_PRIVATE_KEY = "not a key";
      const bad = await call("setup_status", {});
      expect(bad.json.github.private_key).toEqual({ from: "env", valid: false });
      expect(bad.text).not.toContain("not a key");
    } finally {
      restore();
    }
  });

  it("serves the wizard only on its one-time path and Host, with a state check, and stores an existing App's key", async () => {
    process.env.HACKATHON_OPS_HOME = home;
    const { url, expires_at } = await startGithubWizard("example-org");
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}\/$/);
    expect(Date.parse(expires_at) - Date.now()).toBeGreaterThan(14 * 60_000);

    const port = new URL(url).port;
    expect((await fetch(`http://127.0.0.1:${port}/wrong/`)).status).toBe(404);
    // A page reached through another host name (DNS rebinding) is refused.
    const wrongHost = await new Promise<number>((resolve, reject) =>
      request(url, { headers: { host: `evil.example.com:${port}` } }, (res) => resolve(res.statusCode ?? 0)).on("error", reject).end(),
    );
    expect(wrongHost).toBe(404);

    const pageHtml = await (await fetch(url)).text();
    expect(pageHtml).toContain("https://github.com/organizations/example-org/settings/apps/new?state=");
    const state = pageHtml.match(/name="state" value="([\w-]+)"/)![1]!;
    expect(pageHtml).toContain("&#34;administration&#34;:&#34;write&#34;"); // the manifest asks for the github_ops permissions

    const post = (form: Record<string, string>) => fetch(`${url}key`, { method: "POST", body: new URLSearchParams(form) });
    expect((await post({ state: "forged", app_id: "12345", pem: PEM })).status).toBe(400);
    expect((await post({ state, app_id: "12345", pem: "not a key" })).status).toBe(400);
    expect(existsSync(path.join(home, "config.json"))).toBe(false);

    const ok = await post({ state, app_id: "12345", pem: PEM });
    expect(ok.status).toBe(200);
    expect(await ok.text()).not.toContain("PRIVATE KEY");
    expect(JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"))).toEqual({ github: { app_id: "12345" } });
    const secrets = path.join(home, "secrets.env");
    expect(statSync(secrets).mode & 0o777).toBe(0o600);
    expect(appCredentials()).toMatchObject({ appId: "12345", idFrom: "config.json", key: PEM, keyFrom: "secrets.env" });
    // Done: the page is closed.
    expect(await fetch(url).catch(() => null)).toBeNull();
  });

  it("turns the manifest code into an App and keeps the state check", async () => {
    process.env.HACKATHON_OPS_HOME = home;
    const calls: string[] = [];
    const fakeFetch = (async (u: string) => {
      calls.push(String(u));
      return new Response(JSON.stringify({ id: 777, slug: "hackathon-ops-example-org", client_id: "Iv1.abc", pem: PEM }), { status: 201 });
    }) as typeof fetch;
    const { url } = await startGithubWizard("example-org", { fetch: fakeFetch });
    const state = (await (await fetch(url)).text()).match(/name="state" value="([\w-]+)"/)![1]!;
    expect((await fetch(`${url}callback?code=abc&state=forged`)).status).toBe(400);
    expect(calls).toEqual([]);
    const done = await fetch(`${url}callback?code=abc&state=${state}`);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("https://github.com/apps/hackathon-ops-example-org/installations/new");
    expect(calls).toEqual(["https://api.github.com/app-manifests/abc/conversions"]);
    expect(JSON.parse(readFileSync(path.join(home, "config.json"), "utf8")).github).toEqual({ app_id: "777", slug: "hackathon-ops-example-org", client_id: "Iv1.abc" });
  });

  it("returns the wizard link from setup_wizard action github", async () => {
    const { call, restore } = await connectTo(home);
    try {
      const res = await call("setup_wizard", { action: "github", org: "example-org" });
      expect(res.json.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
      expect(res.json.next).toMatch(/setup_status/);
    } finally {
      restore();
    }
  });
});

describe("the v2 init example (config/event.example.yaml)", () => {
  it("fills id, name and org and has no check errors or warnings; the GitHub tools read it, with the roster in the event sheet", () => {
    const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-init-"));
    const previous = process.env.HACKATHON_OPS_HOME;
    process.env.HACKATHON_OPS_HOME = home;
    try {
      mkdirSync(path.join(home, "events", "my-hack-2027"), { recursive: true });
      const text = initEventYaml(readFileSync(path.join(REPO, "config", "event.example.yaml"), "utf8"), "my-hack-2027", "my-hack-org");
      writeFileSync(path.join(home, "events", "my-hack-2027", "event.yaml"), text);
      const v2 = loadV2Event("my-hack-2027");
      // 0.4.0 writes no 0.3.0 roster section, so a new event starts without ROSTER_DEPRECATED (SPEC 17 #15).
      expect(v2.diagnostics.filter((d) => d.severity !== "info").map((d) => d.id)).toEqual([]);
      expect(text).not.toMatch(/^roster:/m);
      expect(v2.config?.event).toMatchObject({ id: "my-hack-2027", name: "my-hack-2027" });
      expect(loadEvent("my-hack-2027").cfg.github.org).toBe("my-hack-org");
      expect(loadEvent("my-hack-2027").cfg.roster.source).toBe("backend");
    } finally {
      if (previous === undefined) delete process.env.HACKATHON_OPS_HOME;
      else process.env.HACKATHON_OPS_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });
});
