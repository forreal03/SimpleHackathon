// A new 0.4.0 event in the bundle (SPEC 17 #15, M3 K): setup_wizard action init writes no roster section, so the
// event starts without the ROSTER_DEPRECATED warning and the next step is event_init_plan, not a 0.3.0 roster. Before
// the sheet exists only the calls that read the roster stop (SET-1); the schedule shows, also for the company example,
// which has no roster at all. The approval prompt of event_init_plan lists each step as "- <summary>".
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO, startServer } from "./harness.js";

const EVENT = "maker-hack-2027";
const ORG = "example-hack-org";
const FAKE_TOKEN = ["ghp", randomBytes(27).toString("base64url").replace(/[-_]/g, "a")].join("_");

/** A GitHub where the org exists and nothing else does: no site repository, no Pages. */
function fakeGithub(): Server {
  return createServer((req, res) => {
    const found = req.method === "GET" && new URL(req.url ?? "/", "http://x").pathname === `/orgs/${ORG}` ? { id: 1, login: ORG } : undefined;
    res.writeHead(found ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(found ?? { message: "Not Found" }));
  });
}

describe("a new event from setup_wizard action init in the bundle", () => {
  let github: Server;
  let env: Record<string, string>;
  const homes: string[] = [];
  beforeAll(async () => {
    github = fakeGithub();
    await new Promise<void>((r) => github.listen(0, "127.0.0.1", r));
    env = { GITHUB_TOKEN: FAKE_TOKEN, E2E_FAKE_GITHUB: `http://127.0.0.1:${(github.address() as { port: number }).port}` };
  });
  afterAll(() => {
    github.close();
    for (const h of homes) rmSync(h, { recursive: true, force: true });
  });

  it("starts without a roster section or its warning and points to event_init_plan", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-e2e-"));
    homes.push(home);
    const server = await startServer({ home, env, elicitation: "decline" });
    try {
      const init = await server.call("setup_wizard", { event_id: EVENT, org: ORG });
      expect(init.json).toMatchObject({ status: "created", valid: true });
      expect(init.json.next).toMatch(/event_init_plan/);
      expect(init.json.next).not.toMatch(/roster tab|roster_sync|doctor section roster/);
      expect(readFileSync(path.join(home, "events", EVENT, "event.yaml"), "utf8")).not.toMatch(/^roster:/m);

      const got = await server.call("event_get", { event: EVENT });
      expect(got.json.check).toMatchObject({ errors: 0, warnings: 0 });
      expect(JSON.stringify(got.json.check.diagnostics)).not.toContain("ROSTER_DEPRECATED");

      const schedule = await server.call("event_get", { event: EVENT, section: "schedule" });
      expect(schedule.isError, schedule.text).toBe(false);

      // Reading the roster needs the event sheet, which event_init_plan makes.
      const roster = await server.call("doctor", { event: EVENT, section: "roster" });
      expect(roster.isError).toBe(true);
      expect(roster.text).toMatch(/no event sheet yet\. event_init_plan/);
      const sync = await server.call("teams_plan", { event: EVENT });
      expect(sync.isError).toBe(true);
      expect(sync.text).toMatch(/event_init_plan/);

      // The plan and the server's approval prompt: every step reads "- <summary>", with no blank before the summary.
      const plan = await server.call("event_init_plan", { event: EVENT });
      expect(plan.isError, plan.text).toBe(false);
      const summaries: string[] = plan.json.changes.map((c: { summary: string }) => c.summary);
      expect(summaries.some((s) => s.startsWith("백엔드 코드 넣기("))).toBe(true);
      expect(summaries.filter((s) => s !== s.trim() || /\s{2}/.test(s))).toEqual([]);
      const apply = await server.call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id });
      expect(apply.text).toMatch(/^Not applied: the operator declined\./);
      const steps = server.prompts[0]!.message.split("\n").filter((l) => l.startsWith("-"));
      expect(steps).toHaveLength(summaries.length);
      expect(steps.filter((l) => !/^- \S/.test(l))).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("shows the schedule of the company example, which has no roster and no sheet", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-e2e-"));
    homes.push(home);
    cpSync(path.join(REPO, "examples", "company-internal"), home, { recursive: true });
    const server = await startServer({ home });
    try {
      const schedule = await server.call("event_get", { event: "corp-hack-2027", section: "schedule" });
      expect(schedule.isError, schedule.text).toBe(false);
      expect(schedule.json).toMatchObject({ timezone: "Asia/Seoul" });
    } finally {
      await server.close();
    }
  });
});
