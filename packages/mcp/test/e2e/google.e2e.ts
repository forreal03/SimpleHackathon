// M3 H: google_preflight runs clasp through npx (the fake clasp here), and setup_wizard action google opens its page
// (through URL-mode elicitation when the client has it) where the sheet menu's code becomes an operator key. The
// backend is the built Core.gs in the Apps Script harness behind the fake web app; the preload sends Google's hosts
// there and `npx @google/clasp@…` to test/fake-clasp.mjs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { exampleHome, PKG, startServer } from "./harness.js";
// @ts-expect-error: plain .mjs test helpers without type declarations
import { backend, codeFromDialog } from "../../../backend/test/helpers.mjs";
// @ts-expect-error: plain .mjs test helper without type declarations
import { startFakeWebapp } from "../../../backend/test/fake-webapp.mjs";
// @ts-expect-error: plain .mjs test helper without type declarations
import { readState, writeState } from "../fake-clasp.mjs";

const EVENT = "example-2027";
const WEB_APP = "https://script.google.com/macros/s/AKfycb-e2e-deployment-0001/exec";
const FAKE_CLASP = path.join(PKG, "test", "fake-clasp.mjs");
const stateOf = (html: string) => html.match(/name="state" value="([\w-]+)"/)![1]!;

function claspHome(fail: string | null = null) {
  const home = mkdtempSync(path.join(tmpdir(), "fake-clasp-e2e-"));
  writeState(home, { ...readState(home), fail });
  return { E2E_FAKE_CLASP: FAKE_CLASP, FAKE_CLASP_HOME: home };
}

describe("google_preflight in the bundle", () => {
  it("runs clasp through npx and recommends Tier 1, or Tier 0 with an admin request under a blocking policy", async () => {
    const ok = await startServer({ env: claspHome() });
    const blocked = await startServer({ env: claspHome("policy") });
    try {
      const a = await ok.call("google_preflight");
      expect(a.json).toMatchObject({ recommended_tier: 1, ready: true, checks: { npx: "found", clasp: { version: "3.4.1", downloaded: true, logged_in: true } } });
      expect(a.text).not.toContain("owner@example.com");
      const b = await blocked.call("google_preflight");
      expect(b.json).toMatchObject({ recommended_tier: 0, checks: { workspace_policy: "blocked" }, template: { published: true } });
      expect(b.json.human_steps[1].step).toMatch(/spreadsheets\/d\/[\w-]+\/copy[\s\S]*Deploy › New deployment/);
      expect(b.json.admin_request).toMatch(/관리자님께/);
    } finally {
      await Promise.all([ok.close(), blocked.close()]);
    }
  });

  it("recommends Tier 0 when npx is not on PATH", async () => {
    const server = await startServer({ env: { ...claspHome(), PATH: mkdtempSync(path.join(tmpdir(), "empty-path-")) } });
    try {
      const res = await server.call("google_preflight");
      expect(res.json).toMatchObject({ recommended_tier: 0, checks: { npx: "missing" } });
    } finally {
      await server.close();
    }
  });
});

describe("setup_wizard action google in the bundle", () => {
  const gas = backend();
  let web: { base: string; close(): Promise<void> };
  beforeAll(async () => {
    web = await startFakeWebapp(gas, { deployment: null, echo: "https://script.googleusercontent.com" });
  });
  afterAll(() => web.close());

  it.each(["2025", "2026"] as const)("opens the page through URL-mode elicitation and binds the backend with the code (%s protocol)", async (era) => {
    const home = exampleHome();
    writeFileSync(path.join(home, "events", EVENT, "binding.json"), JSON.stringify({ provisioning_mode: "tier1", web_app_url: WEB_APP }));
    const server = await startServer({ era, home, urlElicitation: "accept", env: { E2E_FAKE_GOOGLE: web.base } });
    try {
      const res = await server.call("setup_wizard", { action: "google", event: EVENT });
      expect(res.isError).toBe(false);
      expect(res.json.opened).toBe("accepted");
      expect(server.opened).toHaveLength(1);
      expect(server.opened[0]!.url).toBe(res.json.url); // the page the client opened is the one still open
      expect(server.opened[0]!.message).toMatch(/Google 연결/);

      const page = await fetch(res.json.url).then((r) => r.text());
      gas.run("menuConnect");
      const done = await fetch(`${res.json.url}connect`, { method: "POST", body: new URLSearchParams({ state: stateOf(page), code: codeFromDialog(gas) }) });
      expect(done.status).toBe(200);
      const binding = JSON.parse(readFileSync(path.join(home, "events", EVENT, "binding.json"), "utf8"));
      expect(binding).toMatchObject({ script_id: "script-test-0001", sheet_id: "sheet-test-0001", operators: { "e2e-operator": expect.stringMatching(/^op-/) } });

      const status = await server.call("setup_status");
      expect(status.json.events[0].backend).toMatchObject({ web_app_url: true, operator_key: "secrets.env" });
      const key = readFileSync(path.join(home, "secrets.env"), "utf8").split("\n").find((l) => l.startsWith("BACKEND_OPERATOR_KEY."))!.split("=")[1]!;
      const plain = Buffer.from(key, "base64").toString("utf8");
      for (const out of [status.text, res.text, await done.text()]) expect(out).not.toContain(plain);
    } finally {
      await server.close();
    }
  });

  it("gives a link when the client has no URL mode, and says so when the person declines", async () => {
    const plain = await startServer();
    const declines = await startServer({ urlElicitation: "decline" });
    try {
      const a = await plain.call("setup_wizard", { action: "google", event: "no-such-event" });
      expect(a.isError).toBe(true);
      const home = exampleHome();
      const linkOnly = await startServer({ home });
      try {
        const b = await linkOnly.call("setup_wizard", { action: "google", event: EVENT });
        expect(b.json).toMatchObject({ opened: "link", url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}\/$/) });
      } finally {
        await linkOnly.close();
      }
      const c = await declines.call("setup_wizard", { action: "github", org: "example-org" });
      expect(c.json.opened).toBe("declined");
      expect(declines.opened).toHaveLength(1);
    } finally {
      await Promise.all([plain.close(), declines.close()]);
    }
  });
});
