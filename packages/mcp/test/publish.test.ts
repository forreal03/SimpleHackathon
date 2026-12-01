// plan_apply on an event bound to a backend and a site (SPEC 5.3, CFG-6, SITE-4, M3 J): the sheet's _config and the
// site's event.json at one revision, the step back when the site commit fails, the retry when the step back fails too,
// and changes made elsewhere refused. The backend is the built Core.gs behind the fake web app; GitHub is FakeGh.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { KIT_VERSION } from "@simple-hackathon/core";
import { driftCheck } from "../src/event/drift.js";
import { eventPlan } from "../src/event/plan.js";
import { exchangeCode, operatorRequest } from "../src/google/backend-client.js";
import { operatorKey, storeOperatorKey, writeBinding } from "../src/google/binding.js";
import { applyPlan, createPlan } from "../src/plans/engine.js";
import { eventCtxFor } from "../src/tools/common.js";
import { FakeGh } from "./fake-gh.js";
import { fakeWebApp, WEB_APP } from "./google-fakes.js";
import { exampleHome, withoutVotes } from "./v2-helpers.js";
// @ts-expect-error: plain .mjs build script without type declarations
import { writeKit } from "../../site/scripts/build.mjs";

const EVENT = "example-2027";
export const SITE = { repo: "test-org/example-2027", branch: "main", url: "https://test-org.github.io/example-2027/" };
let kitDir: string;
beforeAll(async () => {
  kitDir = mkdtempSync(path.join(tmpdir(), "site-kit-"));
  await writeKit(kitDir);
});
afterAll(() => rmSync(kitDir, { recursive: true, force: true }));

let home: string;
let gh: FakeGh;
let google: Awaited<ReturnType<typeof fakeWebApp>>;
beforeEach(async () => {
  home = withoutVotes(exampleHome());
  process.env.HACKATHON_OPS_HOME = home;
  process.env.HACKATHON_OPS_NO_KEYCHAIN = "1";
  process.env.HACKATHON_OPS_OPERATOR = "tester";
  google = await fakeWebApp();
  await bind();
  gh = new FakeGh();
  gh.addRepo("example-2027", { private: false, visibility: "public" });
});
afterEach(async () => {
  await google.close();
  for (const k of ["HACKATHON_OPS_HOME", "HACKATHON_OPS_NO_KEYCHAIN", "HACKATHON_OPS_OPERATOR"]) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

/** The event bound to the fake backend (the sheet menu's code exchanged) and to the site repository. */
export async function bind(site: typeof SITE | null = SITE) {
  const { operator, key } = await exchangeCode(WEB_APP, google.menuCode());
  writeBinding(EVENT, { provisioning_mode: "tier1", web_app_url: WEB_APP, ...(site ? { site } : {}) });
  storeOperatorKey(EVENT, "tester", operator, key);
}

const ctx = async () => ({ ...(await eventCtxFor(EVENT)), site: { gh, kitDir } });
type Applied = { status: string; applied: { op: string; note?: string }[]; failed?: { error: string } };
const plan = async () => createPlan(await ctx(), eventPlan, {}) as Promise<{ plan_id: string | null; confirm_code?: string; changes: { summary: string }[]; info?: { note?: string } }>;
const apply = async (p: { plan_id: string | null; confirm_code?: string }) => applyPlan(await ctx(), eventPlan, p.plan_id!, p.confirm_code) as Promise<Applied>;
const sheet = async () => operatorRequest(WEB_APP, operatorKey(EVENT, "tester")!, { type: "config_get" }) as Promise<{ revision: number; public_hash: string }>;
const siteJson = () => JSON.parse(gh.files.get("example-2027")!.get("event.json")!) as { revision: number; config_hash: string };
const rename = (name: string) => {
  const f = path.join(home, "events", EVENT, "event.yaml");
  writeFileSync(f, readFileSync(f, "utf8").replace(/^  name: .*$/m, `  name: ${name}`));
};

describe("plan_apply on a bound event (CFG-6)", () => {
  it("writes the sheet's _config and the site's event.json at the same revision, the kit once", async () => {
    const p = await plan();
    expect(p.changes[0]!.summary).toMatch(/대회 시트의 _config와 사이트의 event.json에 같은 revision/);
    expect((await apply(p)).failed).toBeUndefined();
    const s = await sheet();
    expect(s.revision).toBe(1);
    expect(siteJson()).toMatchObject({ revision: 1, config_hash: s.public_hash });
    const files = gh.files.get("example-2027")!;
    expect(files.get("index.html")).toContain(`data-endpoint="${WEB_APP}"`);
    expect(files.get("index.html")).toContain(`kit/${KIT_VERSION}/app.js`);
    expect(files.get("rules/index.html")).toContain(`<link rel="alternate" hreflang="en" href="${SITE.url}rules/?lang=en">`);
    expect(files.get("notices.json")).toBe("[]\n");
    expect(files.has(`kit/${KIT_VERSION}/rules.min.js`)).toBe(true);
    expect(files.has(`kit/${KIT_VERSION}/shell.mjs`)).toBe(false);
    expect([...files.keys()].join("\n")).not.toMatch(/roster|binding|secrets/);

    rename("예시 해커톤 2027 본선");
    const before = gh.calls.filter((c) => c.startsWith("commit:")).length;
    const kitFiles = [...files.keys()].filter((k) => k.startsWith("kit/")).length;
    expect((await apply(await plan())).status).toBe("done");
    expect((await sheet()).revision).toBe(2);
    expect(siteJson().revision).toBe(2);
    expect(gh.calls.filter((c) => c.startsWith("commit:"))).toHaveLength(before + 1);
    expect([...files.keys()].filter((k) => k.startsWith("kit/"))).toHaveLength(kitFiles);
    expect(await plan()).toMatchObject({ plan_id: null });
  });

  it("puts the sheet back when the site commit fails, then applies the same plan again", async () => {
    await apply(await plan());
    rename("예시 해커톤 2027 본선");
    const p = await plan();
    gh.failOn = "commitFiles";
    const first = await apply(p);
    expect(first.status).toBe("partial");
    expect(first.failed!.error).toMatch(/sheet was put back to revision 1/);
    expect((await sheet()).revision).toBe(1);
    expect(siteJson().revision).toBe(1);
    expect((await apply(p)).status).toBe("done");
    expect([(await sheet()).revision, siteJson().revision]).toEqual([2, 2]);
  });

  it("when the step back fails too, doctor shows the drift and a new plan writes the site at the sheet's revision", async () => {
    await apply(await plan());
    rename("예시 해커톤 2027 본선");
    const commit = gh.commitFiles.bind(gh);
    gh.commitFiles = async () => {
      google.web.setState("unauthorized"); // the backend stops answering before the step back
      throw new Error("boom");
    };
    const first = await apply(await plan());
    expect(first.failed!.error).toMatch(/putting the sheet back to revision 1 failed too[\s\S]*call event_plan again/);
    google.web.setState("ok");
    gh.commitFiles = commit;
    expect([(await sheet()).revision, siteJson().revision]).toEqual([2, 1]);
    const drift = await driftCheck(EVENT, "tester", { gh, kitDir });
    expect(drift).toMatchObject({ in_sync: false, sheet: { revision: 2 }, site: { revision: 1 } });
    expect(drift.problems.join()).toMatch(/site's event\.json is at revision 1, the sheet at 2/);
    const p = await plan();
    expect(p.changes[0]!.summary).toMatch(/revision 2[\s\S]*사이트가 시트의 revision과 다릅니다/);
    const again = await apply(p);
    expect(again.applied[0]!.note).toMatch(/sheet already at revision 2; site commit/);
    expect(siteJson().revision).toBe(2);
    expect(await driftCheck(EVENT, "tester", { gh, kitDir })).toMatchObject({ in_sync: true, problems: [] });
  });

  it("takes the sheet as the applied revision on another operator's PC, and writes over a site changed by hand", async () => {
    await apply(await plan());
    rmSync(path.join(home, "events", EVENT, "applied"), { recursive: true }); // a PC that never applied
    expect(await plan()).toMatchObject({ plan_id: null });
    gh.files.get("example-2027")!.set("event.json", JSON.stringify({ revision: 5, config_hash: "0123456789abcdef" }));
    const drift = await driftCheck(EVENT, "tester", { gh, kitDir });
    expect(drift.problems.join()).toMatch(/at revision 5, the sheet at 1/);
    const fix = await apply(await plan());
    expect(fix.applied[0]!.note).toMatch(/site had revision 5 from elsewhere, written over/);
    expect(siteJson()).toMatchObject({ revision: 1, config_hash: (await sheet()).public_hash });
  });

  it("refuses the D99 add-ons and asks to connect a PC without the key", async () => {
    process.env.HACKATHON_OPS_OPERATOR = "someone-else";
    await expect(plan()).rejects.toThrow(/not connected on this PC for operator "someone-else"[\s\S]*setup_wizard action google/);
    process.env.HACKATHON_OPS_OPERATOR = "tester";
    rmSync(home, { recursive: true, force: true });
    home = exampleHome(); // the reference example turns on popular_vote
    process.env.HACKATHON_OPS_HOME = home;
    await bind();
    await expect(plan()).rejects.toThrow(/popular_vote[\s\S]*D99/);
  });

  it("keeps unbound events in the folder, and a backend bound later starts from its own revision", async () => {
    rmSync(path.join(home, "events", EVENT, "binding.json"));
    const local = await plan();
    expect(local.info!.note).toMatch(/no backend yet/);
    await apply(local);
    rename("예시 해커톤 2027 본선");
    await apply(await plan());
    expect(await driftCheck(EVENT, "tester")).toMatchObject({ sheet: "not bound", folder_copy: { revision: 2 } });
    await bind();
    const p = await plan();
    expect(p.changes[0]!.summary).toMatch(/revision 1[\s\S]*처음 반영/);
    expect((await apply(p)).status).toBe("done");
    expect([(await sheet()).revision, siteJson().revision]).toEqual([1, 1]);
  });
});
