// The GitHub operations (add-on github_ops, SPEC 12.4): participants_plan, teams_plan, repos_plan, repo_activity.
import { z } from "zod";
import { githubHandlesCheck, reposActivity, rosterSync } from "../ops/read.js";
import { teamsPlan, moveMemberPlan } from "../plans/teams.js";
import { reposPlan } from "../plans/repos.js";
import { freezePlan } from "../plans/freeze.js";
import { visibilityPlan } from "../plans/visibility.js";
import { orgSettingsPlan } from "../plans/orgsettings.js";
import { reviewerRemove, reviewersPlan, reviewerSet } from "../plans/reviewers.js";
import { ctxFor, eventArg, LOCAL_WRITE, READ, teamNosArg, type Registry } from "./common.js";

export function registerGithub(r: Registry) {
  r.read("roster_sync", "Reads the roster and reports problems.", READ, rosterSync, false);
  r.read("github_handles_check", "Checks that every roster GitHub username exists.", READ, githubHandlesCheck);

  r.plan("teams_plan", teamsPlan, "Creates secret teams; adds, invites, moves members.", {}, () => ({}));
  r.plan(
    "team_move_member",
    moveMemberPlan,
    "Moves one member (fix the roster too).",
    { login: z.string(), to_team: z.string().describe("Team number or name.") },
    (a) => a,
  );

  r.plan(
    "repos_plan",
    reposPlan,
    "One repo per team from the track template, with access, ruleset, topics.",
    { team_nos: teamNosArg },
    (a) => ({ team_nos: a.team_nos }),
  );
  r.plan(
    "org_settings_plan",
    orgSettingsPlan,
    "Org settings; 2FA impact report.",
    {
      members_can_create_repositories: z.boolean().optional(),
      default_repository_permission: z.enum(["none", "read", "write", "admin"]).optional(),
      members_can_fork_private_repositories: z.boolean().optional(),
      require_two_factor: z.boolean().optional(),
    },
    (a) => a,
  );
  r.plan(
    "repos_freeze",
    freezePlan,
    "Deadline lock to read-only with a submission tag, or unfreeze.",
    {
      track: z.string().optional().describe("Only this track."),
      team_nos: teamNosArg,
      tag: z.boolean().optional().describe("Default true."),
      archive: z.boolean().optional().describe("After any visibility change."),
      unfreeze: z.boolean().optional(),
    },
    (a) => ({ track: a.track, team_nos: a.team_nos, tag: a.tag, archive: !!a.archive, unfreeze: !!a.unfreeze }),
  );
  r.plan(
    "repos_visibility_plan",
    visibilityPlan,
    "Public or private; going public scans for secrets first.",
    {
      track: z.string().optional(),
      team_nos: teamNosArg,
      visibility: z.enum(["public", "private"]),
      force_repos: z.array(z.string()).optional().describe("Checked by a person despite secret-looking files."),
      allow_while_running: z.boolean().optional(),
    },
    (a) => a,
  );
  r.plan(
    "reviewers_plan",
    reviewersPlan,
    "Mentor/judge read access: sync or revoke_all.",
    { mode: z.enum(["sync", "revoke_all"]) },
    (a) => ({ action: a.mode }),
  );
  r.op(
    "reviewer_set",
    {
      description: "Registers a mentor/judge.",
      input: {
        event: eventArg,
        github_login: z.string(),
        name: z.string().optional(),
        role: z.enum(["mentor", "judge"]),
        scope: z.enum(["team", "all"]).optional().describe("Default team for mentors, all for judges."),
        teams: z.array(z.string()).optional().describe('For scope "team".'),
      },
      annotations: { ...LOCAL_WRITE, openWorldHint: true },
    },
    async (a) => reviewerSet(await ctxFor(a.event), a),
  );
  r.op(
    "reviewer_remove",
    { description: "Unregisters a mentor/judge.", input: { event: eventArg, github_login: z.string() }, annotations: LOCAL_WRITE },
    async (a) => reviewerRemove(await ctxFor(a.event, false), a),
  );

  r.op(
    "repos_activity",
    {
      description: "Per repo against its deadline: commit dates, late and force pushes, commits per person. Pointers, not verdicts.",
      input: { event: eventArg, track: z.string().optional(), team_nos: teamNosArg },
      annotations: READ,
    },
    async (a) => reposActivity(await ctxFor(a.event), a),
  );
}
