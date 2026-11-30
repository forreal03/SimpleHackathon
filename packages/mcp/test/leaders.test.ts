import { describe, expect, it } from "vitest";
import { applyPlan, createPlan } from "../src/plans/engine.js";
import { teamsPlan } from "../src/plans/teams.js";
import { reposPlan } from "../src/plans/repos.js";
import { makeCtx } from "./helpers.js";

type Planned = { plan_id: string; confirm_code: string; changes: { op: string; target: string; summary: string }[]; warnings: string[] };
const plan = async (...args: Parameters<typeof createPlan>) => (await createPlan(...args)) as unknown as Planned;

describe("team leaders", () => {
  it("adds the leader as team maintainer and everyone else as member", async () => {
    const { ctx, gh } = await makeCtx();
    for (const l of ["alice-gh", "bob-gh", "carol-gh", "dave-gh", "erin-gh"]) gh.orgMembers.add(l);
    const p = await plan(ctx, teamsPlan, {});
    expect(p.changes.find((c) => c.target === "team:Team01/user:alice-gh")?.summary).toMatch(/as maintainer \(leader\)/);
    await applyPlan(ctx, teamsPlan, p.plan_id, p.confirm_code);
    expect([...gh.teamMaintainers.get("team01")!]).toEqual(["alice-gh"]);
    expect([...gh.teamMaintainers.get("team02")!]).toEqual(["carol-gh"]);
    expect((await createPlan(ctx, teamsPlan, {})).plan_id).toBeNull();
  });

  it("invites a leader as member, then promotes them once they accepted", async () => {
    const { ctx, gh } = await makeCtx();
    const p = await plan(ctx, teamsPlan, {});
    expect(p.warnings.join(" ")).toMatch(/Leader Alice \(@alice-gh\) is invited as a member; run teams_plan again/);
    await applyPlan(ctx, teamsPlan, p.plan_id, p.confirm_code);

    // Alice accepts: she is now an org member and a plain member of Team01.
    gh.invitations = gh.invitations.filter((i) => i.login !== "alice-gh");
    gh.orgMembers.add("alice-gh");
    gh.teamMembers.get("team01")!.add("alice-gh");
    const again = await plan(ctx, teamsPlan, {});
    expect(again.changes.map((c) => `${c.op} ${c.target}`)).toEqual(["set_team_role team:Team01/user:alice-gh"]);
    await applyPlan(ctx, teamsPlan, again.plan_id, again.confirm_code);
    expect(gh.teamMaintainers.get("team01")!.has("alice-gh")).toBe(true);
  });

  it("moves the maintainer role when the sheet names another leader", async () => {
    const { ctx, gh, tables } = await makeCtx();
    for (const l of ["alice-gh", "bob-gh", "carol-gh", "dave-gh", "erin-gh"]) gh.orgMembers.add(l);
    const p = await plan(ctx, teamsPlan, {});
    await applyPlan(ctx, teamsPlan, p.plan_id, p.confirm_code);

    for (const row of tables.assignment!.rows) if (row["팀 번호"] === "1") row["역할"] = row["이메일"] === "bob@x.example" ? "조장" : "";
    const swap = await plan(ctx, teamsPlan, {});
    expect(swap.changes.map((c) => c.summary)).toEqual([
      "Make Alice (@alice-gh) a regular member of Team01 (not the leader)",
      "Make leader Bob (@bob-gh) a maintainer of Team01",
    ]);
  });

  it("keeps leaders as members when leader_team_role is member", async () => {
    const { ctx, gh } = await makeCtx();
    ctx.ev.cfg.github.leader_team_role = "member";
    for (const l of ["alice-gh", "bob-gh", "carol-gh", "dave-gh", "erin-gh"]) gh.orgMembers.add(l);
    const p = await plan(ctx, teamsPlan, {});
    await applyPlan(ctx, teamsPlan, p.plan_id, p.confirm_code);
    expect(gh.teamMaintainers.get("team01")?.size ?? 0).toBe(0);
  });

  it("says so when a leader gave only an email, and points at the username they joined with", async () => {
    const { ctx, gh, tables } = await makeCtx();
    // Carol (leader of Team02) sent an email instead of a GitHub username.
    tables.github_ids!.rows = tables.github_ids!.rows.filter((r) => r["이메일 주소"] !== "carol@x.example");
    for (const l of ["alice-gh", "bob-gh", "dave-gh", "erin-gh"]) gh.orgMembers.add(l);
    const p = await plan(ctx, teamsPlan, {});
    expect(p.warnings.join("\n")).toMatch(/Leader Carol of Team02 has no GitHub username in the sheet, so Team02 gets no maintainer/);
    await applyPlan(ctx, teamsPlan, p.plan_id, p.confirm_code);

    // She accepted the email invitation as @carol-new: on the team, not in the sheet, not maintainer.
    gh.addUser("carol-new", true);
    gh.teamMembers.get("team02")!.add("carol-new");
    const again = await plan(ctx, teamsPlan, {});
    const w = again.warnings.join("\n");
    expect(w).toMatch(/Team02: if one of @carol-new is the leader Carol, put that username in the sheet/);
    expect(w).toMatch(/Team02 has no maintainer on GitHub and this plan does not add one/);

    const repos = await plan(ctx, reposPlan, {});
    expect(repos.warnings.join("\n")).toMatch(/Leader Carol of Team02 has no GitHub username in the sheet, so maintain on Team02 is not planned/);
  });
});
