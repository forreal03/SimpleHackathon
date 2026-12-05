import { describe, expect, it } from "vitest";
import { statusReport } from "../src/ops/status.js";
import { renderStatusHtml, type HtmlReport } from "../src/ops/status-html.js";
import { FakeGh } from "./fake-gh.js";
import { makeCtx } from "./helpers.js";

function team(gh: FakeGh, no: string, members: string[], maintainers: string[] = []) {
  const slug = `team${no}`;
  gh.teams.push({ id: Number(no), slug, name: `Team${no}` });
  gh.teamMembers.set(slug, new Set(members));
  gh.teamMaintainers.set(slug, new Set(maintainers));
  return slug;
}

/** Team01 is fine, Team02 has no leader on GitHub, Team03 has two maintainers and a leader without leader access. */
async function event(now = "2026-11-13T21:00:00+09:00") {
  const gh = new FakeGh();
  const { ctx } = await makeCtx({ gh, now: () => new Date(now) });
  for (const l of ["alice-gh", "bob-gh", "carol-gh", "dave-gh", "erin-gh", "mentor-gh"]) gh.orgMembers.add(l);
  gh.owners.add("owner-gh");

  team(gh, "01", ["alice-gh", "bob-gh"], ["alice-gh"]);
  const r1 = gh.addRepo("Team01");
  r1.teamPerms.set("team01", "push");
  r1.collaborators.set("alice-gh", "maintain");
  r1.collaborators.set("owner-gh", "admin");
  gh.activity.set("Team01", [{ type: "push", timestamp: "2026-11-13T12:30:00Z", actor: "bob-gh", ref: "refs/heads/main" }]);

  team(gh, "02", ["carol-gh", "dave-gh"]);
  gh.addRepo("Team02").teamPerms.set("team02", "push");

  team(gh, "03", ["erin-gh", "mentor-gh", "dave-gh"], ["erin-gh", "mentor-gh"]);
  const r3 = gh.addRepo("Team03");
  r3.teamPerms.set("team03", "push");
  r3.collaborators.set("erin-gh", "push");
  r3.collaborators.set("mentor-gh", "maintain");

  gh.addRepo("Team04");
  gh.invitations.push({ id: 1, login: null, email: "leader04@example.com" }, { id: 2, login: "late-gh", email: null });
  return { ctx, gh };
}

describe("status_report", () => {
  it("lists every team with its leaders, their repo access and the repo state", async () => {
    const { ctx } = await event();
    const r = await statusReport(ctx);
    expect(r.teams.map((t) => t.team_no)).toEqual(["01", "02", "03", "04"]);
    const t1 = r.teams[0]!;
    expect(t1).toMatchObject({ team: "Team01", repo: "Team01", track: "hackathon", maintainers: ["alice-gh"], team_permission: "push", locked: false, last_push_at: "2026-11-13T12:30:00Z" });
    expect(t1.leader_access).toEqual([{ login: "alice-gh", permission: "maintain" }]);
    expect(r.tracks.find((t) => t.track === "hackathon")).toMatchObject({ phase: "running", repos: 1, locked: 0 });
  });

  it("flags teams whose leader is missing or set up differently, and people on two teams", async () => {
    const { ctx } = await event();
    const kinds = (await statusReport(ctx)).issues.map((i) => `${i.kind}:${i.team_no ?? "-"}`).sort();
    expect(kinds).toEqual(
      ["in_several_teams:-", "leader_without_repo_access:03", "no_maintainer:02", "repo_without_team:04", "several_maintainers:03"].sort(),
    );
  });

  it("explains each issue: who, why it matters and how to fix it", async () => {
    const { ctx } = await event();
    const r = await statusReport(ctx);
    const leader = r.issues.find((i) => i.kind === "leader_without_repo_access")!;
    expect(leader).toMatchObject({ team_no: "03", repo: "Team03", logins: ["erin-gh"], permission: "push" });
    expect(leader.why).toMatch(/cannot change repo settings/);
    expect(leader.fix).toMatch(/Give @erin-gh maintain on Team03/);
    expect(r.issues.find((i) => i.kind === "no_maintainer")!.why).toMatch(/email invitation/);
    expect(r.teams.find((t) => t.team_no === "03")!.issues.sort()).toEqual(["in_several_teams", "leader_without_repo_access", "several_maintainers"]);
    expect(r.teams.find((t) => t.team_no === "01")!.issues).toEqual([]);
    expect(r.summary).toMatchObject({ teams: 4, teams_ok: 1, leaders_ok: 1, repos: 4, repos_locked: 0, issues: 5, pending_invitations: 2 });
  });

  it("writes a Korean dashboard that says what to do for each issue", async () => {
    const { ctx } = await event("2026-11-14T08:30:00+09:00");
    const html = renderStatusHtml(await statusReport(ctx));
    expect(html).toContain("02팀: 조장이 GitHub에 지정돼 있지 않습니다");
    expect(html).toContain("03팀: 조장 @erin-gh의 repo 권한이 부족합니다");
    expect(html).toContain("고치는 법");
    expect(html).toContain("<b>hackathon</b> 마감(11. 14. 01:00)까지 <b>1시간 30분</b> 남았습니다"); // test config has no timezone, so UTC
  });

  it("never returns participants' emails", async () => {
    const { ctx } = await event();
    const r = await statusReport(ctx);
    expect(r.pending_invitations).toEqual(["le***@example.com", "@late-gh"]);
    expect(JSON.stringify(r)).not.toContain("leader04@example.com");
  });

  it("sees a frozen repo as locked and stops asking for leader access there", async () => {
    const { ctx, gh } = await event("2026-11-14T10:30:00+09:00");
    const r3 = gh.repos.get("Team03")!;
    r3.teamPerms.set("team03", "pull");
    r3.collaborators.set("erin-gh", "pull");
    r3.collaborators.set("mentor-gh", "pull");
    const r = await statusReport(ctx);
    expect(r.teams.find((t) => t.team_no === "03")!.locked).toBe(true);
    expect(r.issues.some((i) => i.kind === "leader_without_repo_access")).toBe(false);
    expect(r.next.find((n) => n.kind === "deadline_passed_unlocked")).toMatchObject({ track: "hackathon", count: 1, tool: "repos_plan", action: "freeze" });
  });

  it("marks plans that ran out of time as expired", async () => {
    const { ctx } = await event();
    ctx.db.insertPlan({ id: "pln_old", kind: "freeze", input: {}, changes: [], changes_hash: "x", confirm_code: "FREEZE-1", created_at: "2026-11-08T13:46:49.366Z", expires_at: "2026-11-08T14:01:49.366Z", status: "pending", done: [] });
    expect((await statusReport(ctx)).recent_plans[0]).toMatchObject({ id: "pln_old", status: "expired" });
  });
});

describe("status.html", () => {
  const base: HtmlReport = {
    event: "e",
    org: "o",
    generated_at: "2026-11-13T12:00:00Z",
    schedule: { timezone: "Asia/Seoul", start_at: null },
    tracks: [],
    teams: [],
    issues: [],
    pending_invitations: [],
    apps: [],
    app_requests: { total: 0, without_decision: [] },
    reviewers: { active: 0, mentors: 0, judges: 0 },
    recent_plans: [],
    next: [],
  };

  it("escapes participant-controlled text and only links to github.com", () => {
    const html = renderStatusHtml({
      ...base,
      teams: [
        {
          team_no: "01", track: null, deadline: null, team: "Team01", members: ['<img src=x onerror="alert(1)">'], maintainers: [],
          repo: "<b>x</b>", repo_url: "javascript:alert(1)", visibility: "private", archived: false, team_permission: "push",
          leader_access: [], locked: false, last_push_at: null, submission_tag: false, issues: ["no_maintainer"],
        },
      ],
      issues: [
        { kind: "no_maintainer", team_no: "01", logins: [], repo: "<b>x</b>", message: "<script>alert(1)</script>" },
        { kind: "in_several_teams", team_no: null, logins: ["<script>alert(2)</script>"], repo: null, teams: ["01"], message: "" },
        { kind: "unknown_kind", team_no: null, logins: [], repo: null, message: "<script>alert(3)</script>" },
      ],
    });
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toMatch(/<script\b/);
  });
});
