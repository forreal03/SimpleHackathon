// The grouped tools (SPEC 12.4) in the bundle: status without section, with html, and each section returns its result,
// and every action and section of every grouped tool takes a call that sends only the required arguments. The shared
// input schema fills no defaults: before 0.4.0 the SDK filled audit's limit into every status call, so every section but
// audit refused it, and decide's approvers into every apps_review_plan call, so every action but decide refused it.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exampleHome, startServer } from "./harness.js";

const EVENT = "grouped-e2e";
const ORG = "example-hackathon-org";
const FAKE_TOKEN = ["ghp", randomBytes(27).toString("base64url").replace(/[-_]/g, "a")].join("_");
const ADDONS_ON = "  github_ops: { enabled: true }\n  integrity_check: { enabled: true }\n  apps_review: { enabled: true }\n";

/** Each grouped tool's selector and its keys, written out here (not read from the source). */
const GROUPED: Record<string, { selector: "action" | "section"; keys: string[] }> = {
  setup_wizard: { selector: "action", keys: ["init", "github", "google", "mode", "roster_source"] },
  doctor: { selector: "section", keys: ["roster", "backend", "drift"] },
  status: { selector: "section", keys: ["teams", "github", "audit"] },
  event_get: { selector: "section", keys: ["schedule"] },
  event_plan: { selector: "action", keys: ["schedule"] },
  participants_plan: { selector: "action", keys: ["status"] },
  teams_plan: { selector: "action", keys: ["roster_sync", "move_member"] },
  repos_plan: { selector: "action", keys: ["org_settings", "freeze", "visibility", "reviewers", "reviewer_set", "reviewer_remove"] },
  apps_review_plan: { selector: "action", keys: ["list", "review", "decide", "drift", "ingest"] },
};

/** The fake GitHub API: an org with one team (one member, its maintainer), no repos, apps or invitations. 404 otherwise. */
function fakeGithub(): Server {
  const org = `/orgs/${ORG}`;
  const routes: Record<string, unknown> = {
    [`${org}/members`]: [],
    [`${org}/teams`]: [{ id: 7, slug: "team01", name: "Team01" }],
    [`${org}/teams/team01/members`]: [{ login: "leader-gh" }],
    [`${org}/invitations`]: [],
    [`${org}/repos`]: [],
    [`${org}/installations`]: { total_count: 0, installations: [] },
    [org]: { id: 4242, login: ORG, default_repository_permission: "none", members_can_create_repositories: false, two_factor_requirement_enabled: true, plan: { name: "free" } },
  };
  return createServer((req, res) => {
    const found = req.method === "GET" ? routes[new URL(req.url ?? "/", "http://x").pathname] : undefined;
    res.writeHead(found ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(found ?? { message: "Not Found" }));
  });
}

describe("grouped tools in the bundle", () => {
  let github: Server;
  let env: Record<string, string>;
  let home: string;
  beforeAll(async () => {
    github = fakeGithub();
    await new Promise<void>((r) => github.listen(0, "127.0.0.1", r));
    env = { GITHUB_TOKEN: FAKE_TOKEN, E2E_FAKE_GITHUB: `http://127.0.0.1:${(github.address() as { port: number }).port}` };
    // The reference example turns the add-on tools on; the calls go to a new event the wizard makes, as in smoke.mjs.
    home = exampleHome();
    const file = path.join(home, "events", "example-2027", "event.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("  github_ops: { enabled: true }\n", ADDONS_ON));
    const server = await startServer({ home });
    try {
      expect((await server.call("setup_wizard", { event_id: EVENT, org: ORG })).json).toMatchObject({ status: "created", valid: true });
    } finally {
      await server.close();
    }
  });
  afterAll(() => {
    github.close();
    rmSync(home, { recursive: true, force: true });
  });

  it("answers status without section, with html, and in each section", async () => {
    const server = await startServer({ home, env });
    try {
      const report = await server.call("status", { event: EVENT });
      expect(report.isError, report.text).toBe(false);
      expect(report.json).toMatchObject({ event: EVENT, org: ORG, summary: { teams: 1, repos: 0 } });
      expect(report.json.teams[0]).toMatchObject({ team_no: "01", members: ["leader-gh"], maintainers: ["leader-gh"] });

      const html = await server.call("status", { event: EVENT, html: true });
      expect(html.isError, html.text).toBe(false);
      expect(html.json.html_file).toBe(path.join(home, "events", EVENT, "status.html"));
      expect(existsSync(html.json.html_file)).toBe(true);

      const teams = await server.call("status", { event: EVENT, section: "teams" });
      expect(teams.isError, teams.text).toBe(false);
      expect(teams.json.teams).toEqual([{ team: "Team01", slug: "team01", members: ["leader-gh"] }]);

      const github = await server.call("status", { event: EVENT, section: "github" });
      expect(github.isError, github.text).toBe(false);
      expect(github.json).toEqual([]);

      // The audit job still fills its own default limit (an unbound LIMIT would fail) and takes one that is given.
      const audit = await server.call("status", { event: EVENT, section: "audit" });
      expect(audit.isError, audit.text).toBe(false);
      expect(Array.isArray(audit.json)).toBe(true);
      const one = await server.call("status", { event: EVENT, section: "audit", limit: 1 });
      expect(one.isError, one.text).toBe(false);
      expect(one.json.length).toBeLessThanOrEqual(1);

      // An argument the chosen job does not take is still refused.
      const stray = await server.call("status", { event: EVENT, section: "teams", limit: 5 });
      expect(stray.isError).toBe(true);
      expect(stray.text).toBe("limit does not apply to section teams.");
    } finally {
      await server.close();
    }
  });

  it("lists apps with apps_review_plan's default action", async () => {
    const server = await startServer({ home, env });
    try {
      const apps = await server.call("apps_review_plan", { event: EVENT });
      expect(apps.isError, apps.text).toBe(false);
      expect(apps.json).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("takes every action and section of every grouped tool with only the required arguments", async () => {
    const server = await startServer({ home, env });
    try {
      const { tools } = await server.client.listTools();
      // The keys each description lists are the keys written out above, so a new action or section lands here too.
      const listed = Object.fromEntries(
        tools.flatMap((t) => {
          const keys = [...(t.description ?? "").matchAll(/^- (action|section) (\w+):/gm)].map((m) => m[2]);
          return keys.length ? [[t.name, keys]] : [];
        }),
      );
      expect(listed).toEqual(Object.fromEntries(Object.entries(GROUPED).map(([name, g]) => [name, g.keys])));

      const problems: string[] = [];
      for (const [name, { selector, keys }] of Object.entries(GROUPED)) {
        const schema = tools.find((t) => t.name === name)!.inputSchema as { properties: Record<string, { default?: unknown }>; required?: string[] };
        // The shared input fills nothing: a default there would reach every job of the tool.
        for (const [field, prop] of Object.entries(schema.properties)) if (prop.default !== undefined) problems.push(`${name}.${field} defaults to ${JSON.stringify(prop.default)}`);
        const required = schema.required ?? [];
        expect(required.filter((field) => field !== "event"), `${name} requires more than event`).toEqual([]);
        const base = required.includes("event") ? { event: EVENT } : {};
        for (const key of ["", ...keys]) { // "": without the selector, the default job
          const res = await server.call(name, { ...base, ...(key ? { [selector]: key } : {}) });
          if (/does not apply to/.test(res.text)) problems.push(`${name} ${key || "(default)"}: ${res.text}`);
        }
      }
      expect(problems).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
