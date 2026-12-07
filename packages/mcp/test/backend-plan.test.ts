// backend_plan and doctor section backend (SPEC 8.4–8.5, PROV-2, PROV-4, PROV-7, BE-8, D99, MCP-4): Tier 1 with the
// fake clasp, the pushed code served by the fake web app, upgrade on the same deployment id, rollback, the version
// limit, an apply that stopped and continues, a plan made stale, and the sha256 check before any push.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { exchangeCode } from "../src/google/backend-client.js";
import { readBinding, storeOperatorKey, writeBinding } from "../src/google/binding.js";
import { codeSet, kitCode, type KitCode } from "../src/google/deploy.js";
import { backendCheck } from "../src/google/doctor.js";
import { TIER0_TEMPLATE_URL } from "../src/google/preflight.js";
import { backendPlan, tier0Guide, type BackendCtx } from "../src/plans/backend.js";
import { applyPlan, createPlan } from "../src/plans/engine.js";
import { eventCtxFor } from "../src/tools/common.js";
import { claspWebApp, fakeClasp } from "./google-fakes.js";
import { exampleHome, withoutVotes } from "./v2-helpers.js";

// @ts-expect-error: plain .mjs test helpers without type declarations
import { BUILT } from "../../backend/test/helpers.mjs";
// @ts-expect-error: plain .mjs test helper without type declarations
import { BASE_SCOPES } from "../../backend/src/manifest.mjs";

const EVENT = "example-2027";
const KIT = "0.3.0";
const built = BUILT as Record<string, string>;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
/** A code set whose Build.gs names its kit and Core.gs, so health reports what was pushed (BE-8). */
const files = (core = built["Core.gs"]!, kit = KIT) => [
  { name: "Core.gs", source: core },
  { name: "Rules.gs", source: built["Rules.gs"]! },
  { name: "Build.gs", source: built["Build.gs"]!.replace(/"kit": "[^"]*"/, `"kit": "${kit}"`).replace(/"core": "[0-9a-f]{64}"/, `"core": "${sha(core)}"`) },
  { name: "appsscript.json", source: built["appsscript.json"]! },
];
const CODE = codeSet(KIT, files(), BASE_SCOPES);

let home: string;
let clasp: ReturnType<typeof fakeClasp>;
let code: KitCode;
beforeEach(() => {
  home = withoutVotes(exampleHome());
  process.env.HACKATHON_OPS_HOME = home;
  process.env.HACKATHON_OPS_NO_KEYCHAIN = "1";
  clasp = fakeClasp();
  code = CODE;
});
afterEach(() => {
  delete process.env.HACKATHON_OPS_HOME;
  delete process.env.HACKATHON_OPS_NO_KEYCHAIN;
  rmSync(home, { recursive: true, force: true });
});

const ctx = async (): Promise<BackendCtx> => ({ ...(await eventCtxFor(EVENT)), clasp: clasp.runner, code: () => code });
async function plan(action: "create" | "upgrade" | "addons" | "rollback", version?: number) {
  return createPlan(await ctx(), backendPlan, { action, ...(version ? { version } : {}) }) as Promise<{ plan_id: string | null; confirm_code?: string; changes: { op: string; summary: string }[]; warnings: string[]; info?: Record<string, unknown> }>;
}
async function apply(p: { plan_id: string | null; confirm_code?: string }) {
  return applyPlan(await ctx(), backendPlan, p.plan_id!, p.confirm_code) as Promise<{ status: string; applied: { op: string; note?: string }[]; failed?: { op: string; error: string } }>;
}
const commands = () => clasp.calls.map((c) => c[0]);

describe("backend_plan create (Tier 1)", () => {
  it("makes the project, pushes the checked code, versions, deploys and checks health", async () => {
    const google = await claspWebApp(clasp);
    try {
      const p = await plan("create");
      expect(p.changes.map((c) => c.op)).toEqual(["project", "push", "version", "deploy", "health"]);
      expect(p.info).toMatchObject({ code: { kit: KIT, sha256: CODE.sha256 } });
      google.web.setState("unauthorized");
      const done = await apply(p);
      expect(done.status).toBe("done");
      expect(done.applied.at(-1)!.note).toMatch(/Not approved yet[\s\S]*연결/);
      expect(commands()).toEqual(["create-script", "push", "list-versions", "create-version", "create-deployment", "open-web-app"]);

      const b = readBinding(EVENT)!;
      expect(b).toMatchObject({ provisioning_mode: "tier1", script_id: "script-0001", sheet_id: "sheet-0002", deployed_version: 1, code_sha256: CODE.sha256, pending_health: false });
      expect(b.web_app_url).toBe(`https://script.google.com/macros/s/${b.deployment_id}/exec`);
      expect(b.versions).toEqual([expect.objectContaining({ number: 1, kit: KIT, code_sha256: CODE.sha256 })]);
      // The project got exactly the kit's files.
      const pushed = (Object.values(clasp.state().projects)[0] as { files: { name: string; source: string }[] }).files;
      expect(pushed.map((f) => f.name)).toEqual(["Build.gs", "Core.gs", "Rules.gs", "appsscript.json"]);
      expect(pushed.find((f) => f.name === "Core.gs")!.source).toBe(built["Core.gs"]);

      // Approved and connected: doctor sees health, the same sha256 and a key that signs.
      google.web.setState("ok");
      const got = await exchangeCode(b.web_app_url!, google.menuCode());
      storeOperatorKey(EVENT, "e2e", got.operator, got.key);
      const check = await backendCheck(EVENT, "e2e", code);
      expect(check).toMatchObject({ health: { ok: true, kit: KIT, script_id_matches: true, setup: true, operator_keys: true }, sha256: { match: true }, operator_request: "ok", problems: [] });
      expect(JSON.stringify(check)).not.toContain(got.key);

      // A second create is refused; the same plan again finds nothing left.
      await expect(plan("create")).rejects.toThrow(/already has a backend/);
      expect((await plan("upgrade")).plan_id).toBeNull();
    } finally {
      await google.close();
    }
  });

  it("continues an apply that stopped, without redoing finished steps", async () => {
    const google = await claspWebApp(clasp);
    try {
      const p = await plan("create");
      const real = clasp.runner;
      let failOnce = true;
      clasp.runner = async (args, o) => {
        if (args[0] === "create-version" && failOnce) {
          failOnce = false;
          throw new Error("network hiccup");
        }
        return real(args, o);
      };
      const first = await apply(p);
      expect(first).toMatchObject({ status: "partial", failed: { op: "version" } });
      const second = await apply(p);
      expect(second.status).toBe("done");
      expect(second.applied.map((a) => a.op)).toEqual(["version", "deploy", "health"]);
      expect(commands().filter((c) => c === "create-script" || c === "push")).toEqual(["create-script", "push"]);
    } finally {
      await google.close();
    }
  });

  it("refuses a plan whose binding changed, D99 add-ons, and code that does not match SHA256SUMS", async () => {
    const p = await plan("create");
    writeBinding(EVENT, { script_id: "script-made-elsewhere" });
    await expect(apply(p)).rejects.toThrow(/changed since this plan was made/);
    expect(clasp.calls).toEqual([]);

    const yaml = path.join(home, "events", EVENT, "event.yaml");
    writeFileSync(yaml, readFileSync(yaml, "utf8").replace("  github_ops: { enabled: true }\n", "  github_ops: { enabled: true }\n  popular_vote: { enabled: true }\n"));
    await expect(plan("upgrade")).rejects.toThrow(/does not have the add-on\(s\) popular_vote[\s\S]*D99/);
    await expect(plan("upgrade")).rejects.toThrow(/addons\.<id>\.enabled: false in events\/example-2027\/event\.yaml[\s\S]*formula: "judge"/);
    expect(() => tier0Guide(EVENT)).toThrow(/D99/);

    const dist = mkdtempSync(path.join(tmpdir(), "kit-dist-"));
    mkdirSync(path.join(dist, "backend"));
    const sums = files().slice(0, 3).map((f) => `${codeSet(KIT, [f], []).files_sha256[f.name]}  backend/${f.name}\n`).join("");
    writeFileSync(path.join(dist, "SHA256SUMS"), sums);
    for (const f of files().slice(0, 3)) writeFileSync(path.join(dist, "backend", f.name), f.source);
    expect(kitCode(KIT, [], dist).sha256).toBe(CODE.sha256);
    writeFileSync(path.join(dist, "backend", "Core.gs"), `${built["Core.gs"]}\n// changed`);
    expect(() => kitCode(KIT, [], dist)).toThrow(/backend\/Core\.gs does not match the kit's SHA256SUMS/);
  });
});

describe("backend_plan upgrade and rollback", () => {
  async function created() {
    const p = await plan("create");
    expect((await apply(p)).status).toBe("done");
    return readBinding(EVENT)!;
  }

  it("upgrades on the same deployment id, warns about added scopes, and rolls back", async () => {
    const google = await claspWebApp(clasp);
    try {
      const before = await created();
      const got = await exchangeCode(before.web_app_url!, google.menuCode());
      storeOperatorKey(EVENT, "e2e", got.operator, got.key);

      code = codeSet("0.3.1", files(`${built["Core.gs"]}\n// 0.3.1`, "0.3.1"), [...BASE_SCOPES, "https://www.googleapis.com/auth/script.send_mail"]);
      expect((await backendCheck(EVENT, "e2e", code)).problems.join("\n")).toMatch(/runs kit 0\.3\.0, this server is 0\.3\.1/);
      const up = await plan("upgrade");
      expect(up.changes.map((c) => c.op)).toEqual(["push", "version", "deploy", "health"]);
      expect(up.changes[2]!.summary).toMatch(/같은 배포 ID/);
      expect(up.info).toMatchObject({ scopes: { added: ["https://www.googleapis.com/auth/script.send_mail"], removed: [] } });
      expect(up.warnings.join("\n")).toMatch(/높은 영향: 권한이 늘어[\s\S]*다시 승인/);
      expect((await apply(up)).status).toBe("done");
      const after = readBinding(EVENT)!;
      expect(after).toMatchObject({ deployment_id: before.deployment_id, web_app_url: before.web_app_url, deployed_version: 2, kit: "0.3.1" });
      expect(commands().filter((c) => c.endsWith("-deployment"))).toEqual(["create-deployment", "update-deployment"]);
      // The new code is what the address serves, and the sheet and the key survived the move.
      expect((await backendCheck(EVENT, "e2e", code)).operator_request).toBe("ok");

      await expect(plan("rollback", 7)).rejects.toThrow(/Pick a version[\s\S]*1 \(kit 0\.3\.0\), 2 \(kit 0\.3\.1\)/);
      const back = await plan("rollback", 1);
      expect(back.changes.map((c) => c.op)).toEqual(["rollback", "health"]);
      expect((await apply(back)).status).toBe("done");
      expect(readBinding(EVENT)).toMatchObject({ deployment_id: before.deployment_id, deployed_version: 1 });
      // Rolled back to 0.3.0's code: doctor says the deployed sha256 differs from this (0.3.1) kit.
      expect((await backendCheck(EVENT, "e2e", code)).problems.join("\n")).toMatch(/runs kit 0\.3\.0/);
      // Upgrading again only moves the deployment back: version 2 already holds this code.
      expect((await plan("upgrade")).changes.map((c) => c.op)).toEqual(["deploy", "health"]);
    } finally {
      await google.close();
    }
  });

  it("asks health again while an updated deployment still answers with the old version (SPEC 8.5)", async () => {
    const google = await claspWebApp(clasp);
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);
    try {
      const before = await created();
      const got = await exchangeCode(before.web_app_url!, google.menuCode());
      storeOperatorKey(EVENT, "e2e", got.operator, got.key);
      const gets = () => google.web.requests.filter((r) => r.method === "GET" && r.path.endsWith("/exec")).length;

      // Two old answers, then the new code: the health step waits instead of reporting a different code.
      google.setSwitching(2);
      code = codeSet("0.3.1", files(`${built["Core.gs"]}\n// 0.3.1`, "0.3.1"), BASE_SCOPES);
      const up = await plan("upgrade");
      const n = gets();
      const done = (await applyPlan({ ...(await ctx()), wait }, backendPlan, up.plan_id!, up.confirm_code)) as { status: string; applied: { op: string; note?: string }[] };
      expect(done.status).toBe("done");
      expect(gets() - n).toBe(3);
      expect(waits).toEqual([10_000, 10_000]);
      expect(done.applied.at(-1)!.note).toMatch(/^Health answered: kit 0\.3\.1, script matches, missing scopes \[\]/);
      expect(readBinding(EVENT)!.deployed_at).toEqual(expect.any(String));

      // Still old after every try inside the two minutes: not a failure, and doctor says to look again.
      google.setSwitching(100);
      code = codeSet("0.3.2", files(`${built["Core.gs"]}\n// 0.3.2`, "0.3.2"), BASE_SCOPES);
      const again = await plan("upgrade");
      const late = (await applyPlan({ ...(await ctx()), wait }, backendPlan, again.plan_id!, again.confirm_code)) as { status: string; applied: { op: string; note?: string }[] };
      expect(late.status).toBe("done");
      expect(late.applied.at(-1)!.note).toMatch(/old version still answers some requests/);
      const switching = await backendCheck(EVENT, "e2e", code, wait);
      expect(switching).toMatchObject({ switching: true, problems: [] });
      expect(switching.next.join("\n")).toMatch(/less than 2 minutes ago/);

      // Long after the update the same answer is a problem, asked once.
      writeBinding(EVENT, { deployed_at: new Date(Date.now() - 10 * 60_000).toISOString() });
      const m = gets();
      const stale = await backendCheck(EVENT, "e2e", code, wait);
      expect(gets() - m).toBe(1);
      expect(stale.problems.join("\n")).toMatch(/runs kit 0\.3\.1, this server is 0\.3\.2/);
    } finally {
      await google.close();
    }
  });

  it("counts toward the 200-version limit", async () => {
    // The create's health step asks the web app: the fake one, never script.google.com over the network.
    const google = await claspWebApp(clasp);
    try {
      await created();
    } finally {
      await google.close();
    }
    const versions = Array.from({ length: 185 }, (_, i) => ({ number: i + 1, kit: "0.2.0", code_sha256: `old${i}`, at: "2026-11-01T00:00:00Z" }));
    writeBinding(EVENT, { versions, deployed_version: 185 });
    code = codeSet("0.3.1", files(`${built["Core.gs"]}\n// next`, "0.3.1"), BASE_SCOPES);
    const up = await plan("upgrade");
    expect(up.warnings.join("\n")).toMatch(/버전이 185개입니다[\s\S]*200개가 상한/);

    const state = clasp.state() as { projects: Record<string, { versions: unknown[] }> };
    const project = Object.values(state.projects)[0]!;
    project.versions = Array.from({ length: 200 }, (_, i) => ({ versionNumber: i + 1, description: "", files: [] }));
    writeFileSync(path.join(clasp.home, "state.json"), JSON.stringify(state));
    const stopped = await apply(up);
    expect(stopped).toMatchObject({ status: "partial", failed: { op: "version", error: expect.stringMatching(/200 versions|version_limit/) } });
  });

  it("refuses upgrade before create, and tier 0 guides to the kit's template", async () => {
    await expect(plan("upgrade")).rejects.toThrow(/no backend yet/);
    const guide = tier0Guide(EVENT);
    expect(guide).toMatchObject({ tier: 0, plan_id: null, template: { url: TIER0_TEMPLATE_URL, published: true } });
    expect(guide.steps[0]).toMatch(/\/copy signed in[\s\S]*Deploy › New deployment[\s\S]*\/exec/);
    expect(guide.steps.join("\n")).toMatch(/setup_wizard action google/);
  });

  it("doctor reports a backend that asks for approval again (U7) and a revoked key", async () => {
    const google = await claspWebApp(clasp);
    try {
      const b = await created();
      const got = await exchangeCode(b.web_app_url!, google.menuCode());
      storeOperatorKey(EVENT, "e2e", got.operator, got.key);
      google.web.setState("unauthorized");
      const asked = await backendCheck(EVENT, "e2e", code);
      expect(asked).toMatchObject({ health: "approval_needed" });
      expect(asked.problems!.join("\n")).toMatch(/approval again[\s\S]*U7/);
      google.web.setState("login");
      expect((await backendCheck(EVENT, "e2e", code)).problems!.join("\n")).toMatch(/not "Anyone"/);
      google.web.setState("ok");
      google.gas.stores.script.SHK_OPERATORS = "{}"; // revoked from the sheet menu
      const revoked = await backendCheck(EVENT, "e2e", code);
      expect(revoked.operator_request).toMatch(/^refused: .*unauthorized/);
      expect(await backendCheck(EVENT, "nobody", code)).toMatchObject({ operator_key: null, next: [expect.stringMatching(/no key for the event/)] });
    } finally {
      await google.close();
    }
  });
});
