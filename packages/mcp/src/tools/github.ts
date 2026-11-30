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
  r.op(
    "roster_sync",
    {
      description: "Reads the roster (read-only) and reports problems: sizes, tracks, leaders, usernames.",
      input: { event: eventArg },
      annotations: READ,
    },
    async (a) => rosterSync(await ctxFor(a.event, false)),
  );

  r.op("github_handles_check", { description: "Checks that every roster GitHub username is a real user.", input: { event: eventArg }, annotations: READ }, async (a) =>
    githubHandlesCheck(await ctxFor(a.event)),
  );

  r.plan("teams_plan", teamsPlan, "Secret teams from the roster: create, add, invite, move.", {}, () => ({}));
  r.plan(
    "team_move_member",
    moveMemberPlan,
    "Moves one member (update the roster too).",
    { login: z.string().describe("GitHub username."), to_team: z.string().describe('Team number ("03") or name.') },
    (a) => a,
  );

  r.plan(
    "repos_plan",
    reposPlan,
    "One repo per team from the track template, with permissions, ruleset, topics.",
    { team_nos: teamNosArg },
    (a) => ({ team_nos: a.team_nos }),
  );
  r.plan(
    "org_settings_plan",
    orgSettingsPlan,
    "Org settings the API allows; require_two_factor reports who 2FA would remove.",
    {
      members_can_create_repositories: z.boolean().optional(),
      default_repository_permission: z.enum(["none", "read", "write", "admin"]).optional(),
      members_can_fork_private_repositories: z.boolean().optional(),
      require_two_factor: z.boolean().optional().describe("Report what turning 2FA enforcement on/off would do (GitHub has no API for it)."),
    },
    (a) => a,
  );
  r.plan(
    "repos_freeze",
    freezePlan,
    "Deadline lock to read-only (saved for unfreeze), submission tag.",
    {
      track: z.string().optional().describe("One track only. Omit (with team_nos) for the whole event."),
      team_nos: teamNosArg,
      tag: z.boolean().optional().describe("Tag the default branch submission-<event_id> (default true)."),
      archive: z.boolean().optional().describe("Also archive (stops apps pushing). Do this after the visibility change."),
      unfreeze: z.boolean().optional().describe("Restore the saved permissions and unarchive."),
    },
    (a) => ({ track: a.track, team_nos: a.team_nos, tag: a.tag, archive: !!a.archive, unfreeze: !!a.unfreeze }),
  );
  r.plan(
    "repos_visibility_plan",
    visibilityPlan,
    "Public or private; going public scans every branch for secrets first.",
    {
      track: z.string().optional().describe("Only this track's repos."),
      team_nos: teamNosArg,
      visibility: z.enum(["public", "private"]),
      force_repos: z.array(z.string()).optional().describe("Repos to switch despite secret-looking files, after a person checked them."),
      allow_while_running: z.boolean().optional().describe("Go public before a deadline passed or while a track has no deadline. Off by default."),
    },
    (a) => a,
  );
  r.plan(
    "reviewers_plan",
    reviewersPlan,
    "Mentor/judge read access: mode sync or revoke_all.",
    { mode: z.enum(["sync", "revoke_all"]) },
    (a) => ({ action: a.mode }),
  );
  r.op(
    "reviewer_set",
    {
      description: "Registers a mentor/judge locally.",
      input: {
        event: eventArg,
        github_login: z.string(),
        name: z.string().optional(),
        role: z.enum(["mentor", "judge"]),
        scope: z.enum(["team", "all"]).optional().describe('"team": the listed teams\' repos; "all": every repo. Default team for mentors, all for judges.'),
        teams: z.array(z.string()).optional().describe('Team numbers for scope "team", e.g. ["03"].'),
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
      description: "Per repo against its deadline: commits before, during and after, late and force pushes from GitHub's log, commits per person. Pointers, not verdicts.",
      input: { event: eventArg, track: z.string().optional().describe("Only this track's repos."), team_nos: teamNosArg },
      annotations: READ,
    },
    async (a) => reposActivity(await ctxFor(a.event), a),
  );
}
