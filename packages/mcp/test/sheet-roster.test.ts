// The roster in the event sheet (BE-3, APP-5, M3 K): an event bound to a backend reads participants and teams through
// roster_get and ignores its roster section, participants_plan action status sets selection status, decisions_plan
// writes teams and staff (staff first, as high impact) and teams_plan then plans the GitHub teams. No result and no
// stored plan holds an email. The backend is the built Core.gs behind the fake web app; GitHub is FakeGh.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import path from "node:path";
import { DecisionPatchSchema } from "@simple-hackathon/core";
import { loadEvent } from "../src/config/load.js";
import { decisionsInput, decisionsPlan } from "../src/event/decisions.js";
import { loadV2Event } from "../src/event/source.js";
import { exchangeCode, operatorRequest } from "../src/google/backend-client.js";
import { operatorKey, storeOperatorKey, writeBinding } from "../src/google/binding.js";
import { hide, statusPlan } from "../src/google/roster.js";
import { applyPlan, createPlan, type PlanKind } from "../src/plans/engine.js";
import { teamsPlan } from "../src/plans/teams.js";
import { loadRoster } from "../src/roster/roster.js";
import { openState } from "../src/state/db.js";
import { ctxFor, eventCtxFor } from "../src/tools/common.js";
import { FakeGh } from "./fake-gh.js";
import { fakeWebApp, WEB_APP } from "./google-fakes.js";
import { exampleHome } from "./v2-helpers.js";

const EVENT = "example-2027";
let home: string;
let google: Awaited<ReturnType<typeof fakeWebApp>>;

type Row = [email: string, status: string, name: string, login: string];
const PEOPLE: Row[] = [
  ["kim@example.com", "applied", "김예시", "kim-example"],
  ["lee@example.com", "applied", "이예시", "lee-example"],
  ["park@example.com", "cancelled", "박예시", "park-example"],
];

beforeEach(async () => {
  home = exampleHome();
  process.env.HACKATHON_OPS_HOME = home;
  process.env.HACKATHON_OPS_NO_KEYCHAIN = "1";
  process.env.HACKATHON_OPS_OPERATOR = "tester";
  google = await fakeWebApp();
  const { operator, key } = await exchangeCode(WEB_APP, google.menuCode());
  writeBinding(EVENT, { provisioning_mode: "tier1", web_app_url: WEB_APP });
  storeOperatorKey(EVENT, "tester", operator, key);
  // Applications as the backend writes them (the participant requests themselves are tested in packages/backend).
  const tab = (google.gas as unknown as { sheets: Map<string, { appendRow(v: string[]): void }> }).sheets.get("participants")!;
  for (const [email, status, name, login] of PEOPLE) tab.appendRow([email, status, "hackathon", JSON.stringify({ 성함: name, "GitHub 아이디": login }), "{}", "t", "t", "n", `sub-${name}`]);
});
afterEach(async () => {
  await google.close();
  for (const k of ["HACKATHON_OPS_HOME", "HACKATHON_OPS_NO_KEYCHAIN", "HACKATHON_OPS_OPERATOR"]) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

const sheet = () => operatorRequest(WEB_APP, operatorKey(EVENT, "tester")!, { type: "roster_get" }) as Promise<{ participants: { email: string; status: string }[]; teams: { team: string; members: { email: string }[] }[]; staff: { email: string; role: string }[] }>;
type Planned = { plan_id: string | null; confirm_code?: string; changes: { op: string; summary: string }[]; warnings: string[]; info: Record<string, unknown> };
async function plan<I>(kind: PlanKind<I, string, never>, input: I) {
  const k = kind as unknown as PlanKind<I, string, Awaited<ReturnType<typeof eventCtxFor>>>;
  const p = (await createPlan(await eventCtxFor(EVENT), k, input)) as Planned;
  return { p, apply: async () => (await applyPlan(await eventCtxFor(EVENT), k, p.plan_id!, p.confirm_code)) as { status: string } };
}
const stored = async (id: string) => JSON.stringify((await openState(path.join(home, "events", EVENT))).getPlan(id));

describe("the event sheet's roster", () => {
  it("is what the GitHub tools read for a bound event, without the cancelled, and the roster section is ignored", async () => {
    expect(loadEvent(EVENT).cfg.roster.source).toBe("backend");
    expect(loadV2Event(EVENT).diagnostics.map((d) => d.id)).toContain("ROSTER_DEPRECATED");
    const roster = await loadRoster((await ctxFor(EVENT, false)).ev);
    expect([roster.registered, roster.registered_with_github_login, roster.teams.length]).toEqual([2, 2, 0]);
  });

  it("takes selection status from participants_plan action status, skipping who did not apply or cancelled", async () => {
    const { p, apply } = await plan(statusPlan, { status: "accepted", emails: ["kim@example.com", "nobody@example.com", "park@example.com"].map(hide) });
    expect(p.changes).toEqual([expect.objectContaining({ op: "status", summary: expect.stringMatching(/1명의 선발 상태를 합격\(으\)로 바꿉니다: ki\*\*\*@example\.com/) })]);
    expect(p.warnings.join("\n")).toMatch(/신청하지 않은 이메일 1개[\s\S]*취소한 1명/);
    expect(JSON.stringify(p) + (await stored(p.plan_id!))).not.toMatch(/(kim|nobody|park)@/);
    expect((await apply()).status).toBe("done");
    expect((await sheet()).participants.map((x) => x.status)).toEqual(["accepted", "applied", "cancelled"]);
  });

  it("gets teams and staff from decisions_plan, then teams_plan plans the GitHub teams from it", async () => {
    const ev = (n: string) => ({ locator: n, quote: n });
    const patch = DecisionPatchSchema.parse({
      source: { file: "notes.md", kind: "meeting_notes" },
      decisions: {
        teams: [{ team: { no: "01" }, track: "hackathon", members: [{ email: "kim@example.com", role: "leader" }, { email: "lee@example.com" }], evidence: ev("1") }],
        staff: [{ email: "judge-one@example.com", role: "judge", evidence: ev("2") }],
      },
    });
    const { p, apply } = await plan(decisionsPlan, decisionsInput(path.join(home, "events", EVENT), patch, loadV2Event(EVENT).config));
    expect(p.changes.map((c) => c.op)).toEqual(["write_staff", "write_teams"]);
    expect(p.changes[0]!.summary).toMatch(/^\[높은 영향: 운영진 역할\].*judge ju\*\*\*@example\.com/);
    expect(JSON.stringify(p) + (await stored(p.plan_id!))).not.toMatch(/(kim|lee|judge-one)@/);
    expect((await apply()).status).toBe("done");
    const after = await sheet();
    expect(after.teams.map((t) => [t.team, t.members.map((m) => m.email)])).toEqual([["01", ["kim@example.com", "lee@example.com"]]]);
    expect(after.staff).toEqual([expect.objectContaining({ email: "judge-one@example.com", role: "judge" })]);

    const gh = new FakeGh();
    for (const login of ["kim-example", "lee-example"]) gh.addUser(login);
    const teams = (await createPlan({ ...(await ctxFor(EVENT, false)), gh }, teamsPlan, {})) as unknown as Planned;
    expect(teams.changes.map((c) => c.summary).join("\n")).toMatch(/team01/);
    expect(JSON.stringify(teams)).not.toMatch(/@example\.com/);
  });

  it("points an event without a sheet to event_init_plan when a call reads the roster, with or without a roster section (SET-1)", async () => {
    rmSync(path.join(home, "events", EVENT, "binding.json"));
    await expect(plan(statusPlan, { status: "accepted", emails: [hide("kim@example.com")] })).rejects.toThrow(/no event sheet yet[\s\S]*event_init_plan/);
    const file = path.join(home, "events", EVENT, "event.yaml");
    const { readFileSync, writeFileSync } = await import("node:fs");
    writeFileSync(file, readFileSync(file, "utf8").replace(/^roster:.*\n(?: .*\n)*/m, ""));
    // Without the section the event still loads (schedule, org checks); only reading the roster needs the sheet.
    expect(loadEvent(EVENT).cfg.roster.source).toBe("backend");
    await expect(loadRoster(loadEvent(EVENT))).rejects.toThrow(/no event sheet yet[\s\S]*event_init_plan/);
  });
});
