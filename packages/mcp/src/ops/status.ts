import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Ctx } from "../plans/engine.js";
import { mapLimit, rank } from "../plans/common.js";
import { deadlineOf, discoverRepos, teamNameRegex, trackOfTeam } from "../repos/discover.js";
import { submissionTag } from "../plans/freeze.js";
import { listApps } from "./apps.js";
import { errorMessage } from "../github/api.js";
import { maskEmail, normTeamNo, untrusted } from "../lib/util.js";
import { renderStatusHtml } from "./status-html.js";

export type IssueKind =
  | "no_maintainer"
  | "several_maintainers"
  | "leader_without_repo_access"
  | "team_without_repo"
  | "repo_without_team"
  | "team_lacks_repo_access"
  | "empty_team"
  | "in_several_teams";

/** Something an operator should look at, with why it matters and how to fix it. Never a verdict on a participant. */
export interface StatusIssue {
  kind: IssueKind;
  team_no: string | null;
  /** Logins the issue is about. */
  logins: string[];
  repo: string | null;
  /** Current permission, for leader_without_repo_access. */
  permission?: string;
  /** Team numbers, for in_several_teams. */
  teams?: string[];
  message: string;
  why: string;
  fix: string;
}

export type NextKind =
  | "issues"
  | "deadline_passed_unlocked"
  | "deadline_soon"
  | "members_create_repos"
  | "undecided_apps"
  | "writing_apps"
  | "no_reviewers";

export interface NextStep {
  kind: NextKind;
  message: string;
  /** Tool to run, when there is one. */
  tool: string | null;
  /** The tool's action, when it has several. */
  action?: string;
  track?: string;
  deadline?: string | null;
  count?: number;
  minutes_left?: number;
  apps?: string[];
}

export interface TeamStatus {
  team_no: string;
  track: string | null;
  deadline: string | null;
  team: string | null;
  members: string[];
  maintainers: string[];
  repo: string | null;
  repo_url: string | null;
  visibility: string | null;
  archived: boolean;
  /** The team's permission on its repo (pull once frozen). */
  team_permission: string | null;
  /** Direct repo permission of each maintainer (the leader's own access). */
  leader_access: { login: string; permission: string }[];
  /** True when every team and direct collaborator (org owners aside) is down to read, or the repo is archived. */
  locked: boolean;
  last_push_at: string | null;
  submission_tag: boolean;
  /** Issue kinds on this team; empty means nothing to look at. */
  issues: IssueKind[];
}

const WRITE_KEYS = ["contents", "administration", "workflows"];
const SOON_MS = 3 * 3600_000;

/**
 * One read-only snapshot of the event: teams, leaders, repo access, lock state, apps, reviewers and recent plans.
 * Works from GitHub alone (no roster), like freeze and activity. Changes nothing on GitHub.
 */
export async function statusReport(ctx: Ctx, input: { html?: boolean } = {}) {
  const { gh, ev, db } = ctx;
  const cfg = ev.cfg;
  const now = ctx.now?.() ?? new Date();
  const pad = cfg.github.team_no_pad;
  const notes: string[] = [];

  const [org, owners, teams, repos, invitations] = await Promise.all([
    gh.getOrg(),
    gh.listOrgOwners(),
    gh.listTeams(),
    discoverRepos(ctx),
    gh.listOrgInvitations(),
  ]);
  const ownerSet = new Set(owners.map((o) => o.toLowerCase()));

  // GitHub Teams that follow github.team_name, by team number.
  const teamRe = teamNameRegex(cfg);
  const teamByNo = new Map<string, (typeof teams)[number]>();
  for (const t of teams) {
    const no = t.name.match(teamRe)?.groups?.team_no;
    if (no) teamByNo.set(normTeamNo(no, pad), t);
  }
  const repoByNo = new Map(repos.map((r) => [r.team_no, r]));
  const teamNos = [...new Set([...teamByNo.keys(), ...repoByNo.keys()])].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

  const issues: StatusIssue[] = [];
  const add = (i: Omit<StatusIssue, "logins" | "repo"> & Partial<Pick<StatusIssue, "logins" | "repo">>) => issues.push({ logins: [], repo: null, ...i });
  const tag = submissionTag(ctx);
  const leaderPerm = cfg.repo.leader_permission;
  const wantMaintainer = cfg.github.leader_team_role === "maintainer";

  const rows: TeamStatus[] = await mapLimit(teamNos, 4, async (teamNo) => {
    const team = teamByNo.get(teamNo) ?? null;
    const found = repoByNo.get(teamNo) ?? null;
    const track = found?.track ?? trackOfTeam(cfg, teamNo);

    const [members, maintainers] = team ? await Promise.all([gh.listTeamMembers(team.slug), gh.listTeamMembers(team.slug, "maintainer")]) : [[], []];

    let teamPermission: string | null = null;
    let leaderAccess: { login: string; permission: string }[] = [];
    let locked = false;
    let lastPush: string | null = null;
    let tagged = false;

    if (found) {
      const name = found.name;
      const [repoTeams, direct, activity, tagSha] = await Promise.all([
        gh.listRepoTeams(name),
        gh.listDirectCollaborators(name),
        gh.listRepoActivity(name, 1).catch(() => null),
        gh.getRefSha(name, `tags/${tag}`),
      ]);
      teamPermission = team ? (repoTeams.find((t) => t.id === team.slug)?.permission ?? null) : null;
      const directBy = new Map(direct.map((d) => [d.id.toLowerCase(), d.permission]));
      leaderAccess = maintainers.map((login) => ({ login, permission: ownerSet.has(login.toLowerCase()) ? "admin" : (directBy.get(login.toLowerCase()) ?? "none") }));
      const writers = [...repoTeams.map((t) => t.permission), ...direct.filter((d) => !ownerSet.has(d.id.toLowerCase())).map((d) => d.permission)];
      locked = found.repo.archived || (writers.length > 0 && writers.every((p) => rank(p) <= rank("pull")));
      lastPush = activity?.[0]?.timestamp ?? null;
      tagged = !!tagSha;
    }

    const label = team ? untrusted(team.name, 60) : `team ${teamNo}`;
    const repoName = found?.name ?? null;
    const before = issues.length;
    if (!team) {
      add({
        kind: "repo_without_team",
        team_no: teamNo,
        repo: repoName,
        message: `${repoName} has no GitHub Team named like "${cfg.github.team_name}".`,
        why: "Nobody gets team access to this repo, so its members cannot push.",
        fix: "Check the team name on GitHub, or run teams_plan to create it, then repos_plan.",
      });
    }
    if (!found) {
      add({
        kind: "team_without_repo",
        team_no: teamNo,
        message: `${label} has no repo named like "${cfg.repo.name_pattern}".`,
        why: "The team has nowhere to push, and freeze/visibility cannot find its work.",
        fix: "Run repos_plan to create it, or rename the repo to match repo.name_pattern.",
      });
    }
    if (team && members.length === 0) {
      add({
        kind: "empty_team",
        team_no: teamNo,
        repo: repoName,
        message: `${label} has no members.`,
        why: "Nobody can work on the repo yet.",
        fix: "Check pending invitations (people join the team once they accept), or run teams_plan.",
      });
    }
    if (team && members.length > 0 && wantMaintainer && maintainers.length === 0) {
      add({
        kind: "no_maintainer",
        team_no: teamNo,
        repo: repoName,
        message: `${label} has no maintainer: no leader is set on GitHub.`,
        why: "The leader cannot manage the team or the repo settings. Common when the leader joined through an email invitation: GitHub does not say which account accepted it.",
        fix: `Find the leader's username, add it to the sheet and run teams_plan and repos_plan; or make them team maintainer and give them ${leaderPerm} on ${repoName ?? "the repo"}.`,
      });
    }
    if (maintainers.length > 1) {
      add({
        kind: "several_maintainers",
        team_no: teamNo,
        repo: repoName,
        logins: maintainers,
        message: `${label} has ${maintainers.length} maintainers: ${maintainers.map((m) => "@" + m).join(", ")}.`,
        why: "Everyone who is maintainer can add or remove team members, not only the leader.",
        fix: "Keep the leader as maintainer and make the others regular members (teams_plan follows the sheet).",
      });
    }
    if (found && team && !teamPermission) {
      add({
        kind: "team_lacks_repo_access",
        team_no: teamNo,
        repo: repoName,
        message: `${label} has no access to ${found.name}.`,
        why: "Team members cannot push to their own repo.",
        fix: "Run repos_plan to give the team its permission.",
      });
    }
    if (found && !locked) {
      for (const l of leaderAccess) {
        if (rank(l.permission) < rank(leaderPerm)) {
          add({
            kind: "leader_without_repo_access",
            team_no: teamNo,
            repo: repoName,
            logins: [l.login],
            permission: l.permission,
            message: `Maintainer @${l.login} of ${label} has ${l.permission} on ${found.name} directly, not ${leaderPerm} like other leaders.`,
            why: `Without ${leaderPerm} the leader only has the team's ${teamPermission ?? "access"} and cannot change repo settings like other leaders.`,
            fix: `Give @${l.login} ${leaderPerm} on ${found.name} (repos_plan does it when they are the leader in the sheet), or make them a regular member if they are not the leader.`,
          });
        }
      }
    }

    return {
      team_no: teamNo,
      track,
      deadline: deadlineOf(cfg, track),
      team: team ? untrusted(team.name, 60) : null,
      members,
      maintainers,
      repo: repoName,
      repo_url: found?.repo.html_url ?? null,
      visibility: found?.repo.visibility ?? null,
      archived: found?.repo.archived ?? false,
      team_permission: teamPermission,
      leader_access: leaderAccess,
      locked,
      last_push_at: lastPush,
      submission_tag: tagged,
      issues: [...new Set(issues.slice(before).map((i) => i.kind))],
    };
  });

  // Someone on two event teams could read both repos.
  const teamsOf = new Map<string, string[]>();
  for (const r of rows) for (const m of r.members) teamsOf.set(m.toLowerCase(), [...(teamsOf.get(m.toLowerCase()) ?? []), r.team_no]);
  for (const [login, nos] of teamsOf) {
    if (nos.length < 2) continue;
    add({
      kind: "in_several_teams",
      team_no: null,
      logins: [login],
      teams: nos,
      message: `@${login} is on teams ${nos.join(", ")}.`,
      why: "They can read and push to every one of those repos.",
      fix: "Move them to one team with teams_plan action move_member and fix the sheet.",
    });
    for (const r of rows) if (nos.includes(r.team_no) && !r.issues.includes("in_several_teams")) r.issues.push("in_several_teams");
  }

  let apps: Awaited<ReturnType<typeof listApps>> | null = null;
  try {
    apps = await listApps(ctx);
  } catch (err) {
    notes.push(`Installed apps could not be listed: ${errorMessage(err)}`);
  }
  const requests = db.requests();
  const undecided = [...new Set(requests.map((r) => r.app_slug))].filter((slug) => !db.decision(slug));
  const writingApps = (apps ?? [])
    .filter((a): a is Extract<typeof a, { permissions: Record<string, string> }> => "permissions" in a && !a.suspended)
    .filter((a) => WRITE_KEYS.some((k) => a.permissions[k] === "write" || a.permissions[k] === "admin"))
    .map((a) => a.app_slug);

  const reviewers = db.reviewers().filter((r) => r.active);
  const plans = db.recentPlans(10).map((p) => ({ ...p, status: p.status === "pending" && now.toISOString() > p.expires_at ? ("expired" as const) : p.status }));

  // Per track: before the start, running, or past the deadline; and how many repos are locked.
  const start = cfg.schedule.start_at ? new Date(cfg.schedule.start_at) : null;
  const trackKeys = [...new Set(rows.map((r) => r.track ?? "(no track)"))];
  const tracks = trackKeys.map((k) => {
    const inTrack = rows.filter((r) => (r.track ?? "(no track)") === k && r.repo);
    const deadline = deadlineOf(cfg, k === "(no track)" ? null : k);
    const phase = start && now < start ? "before_start" : deadline && now >= new Date(deadline) ? "after_deadline" : "running";
    return {
      track: k,
      deadline,
      minutes_to_deadline: deadline ? Math.round((new Date(deadline).getTime() - now.getTime()) / 60_000) : null,
      phase,
      repos: inTrack.length,
      locked: inTrack.filter((r) => r.locked).length,
      tagged: inTrack.filter((r) => r.submission_tag).length,
    };
  });

  const next: NextStep[] = [];
  if (issues.length) next.push({ kind: "issues", count: issues.length, tool: null, message: `${issues.length} team issue(s) to look at (see issues: each has why and fix).` });
  for (const t of tracks) {
    if (t.phase === "after_deadline" && t.locked < t.repos) {
      next.push({
        kind: "deadline_passed_unlocked",
        track: t.track,
        deadline: t.deadline,
        count: t.repos - t.locked,
        tool: "repos_plan",
        action: "freeze",
        message: `${t.track}: deadline ${t.deadline} has passed but ${t.repos - t.locked} repo(s) are still writable. Run repos_plan action freeze.`,
      });
    } else if (t.phase !== "after_deadline" && t.deadline && t.minutes_to_deadline !== null && t.minutes_to_deadline * 60_000 < SOON_MS) {
      next.push({
        kind: "deadline_soon",
        track: t.track,
        deadline: t.deadline,
        minutes_left: t.minutes_to_deadline,
        tool: "repos_plan",
        action: "freeze",
        message: `${t.track}: deadline ${t.deadline} is ${t.minutes_to_deadline} minutes away. Prepare repos_plan action freeze (it only plans).`,
      });
    }
  }
  if (org.members_can_create_repositories) {
    next.push({ kind: "members_create_repos", tool: "repos_plan", action: "org_settings", message: "Members can create repos in the org (public ones too). Turn it off with repos_plan action org_settings." });
  }
  if (undecided.length) {
    next.push({ kind: "undecided_apps", apps: undecided, tool: "apps_review_plan", action: "decide", message: `App requests without a recorded decision: ${undecided.join(", ")} (apps_review_plan action review, then action decide).` });
  }
  if (writingApps.length) {
    next.push({
      kind: "writing_apps",
      apps: writingApps,
      tool: null,
      message: `Apps that can still write after a lock: ${writingApps.join(", ")}. At the deadline, suspend them or remove the team repos from them on GitHub.`,
    });
  }
  if (!reviewers.length) {
    next.push({ kind: "no_reviewers", tool: "repos_plan", action: "reviewer_set", deadline: cfg.reviewers.expires_at ?? null, message: "No mentors or judges registered. Add them with repos_plan action reviewer_set, then action reviewers." });
  }

  const leadersOk = rows.filter((r) => r.team && r.maintainers.length === 1 && !r.issues.includes("leader_without_repo_access")).length;
  const report = {
    event: ev.id,
    org: cfg.github.org,
    generated_at: now.toISOString(),
    schedule: { timezone: cfg.timezone, start_at: cfg.schedule.start_at ?? null, prep_enabled: cfg.schedule.prep_enabled, reviewers_expire_at: cfg.reviewers.expires_at ?? null },
    summary: {
      teams: rows.length,
      teams_ok: rows.filter((r) => r.issues.length === 0).length,
      leaders_ok: leadersOk,
      repos: rows.filter((r) => r.repo).length,
      repos_locked: rows.filter((r) => r.repo && r.locked).length,
      issues: issues.length,
      apps: (apps ?? []).length,
      reviewers: reviewers.length,
      pending_invitations: invitations.length,
    },
    tracks,
    org_settings: {
      default_repository_permission: org.default_repository_permission ?? null,
      members_can_create_repositories: org.members_can_create_repositories ?? null,
      members_can_fork_private_repositories: org.members_can_fork_private_repositories ?? null,
      two_factor_requirement_enabled: org.two_factor_requirement_enabled ?? null,
      owners: owners.length,
    },
    teams: rows,
    issues,
    pending_invitations: invitations.map((i) => (i.login ? `@${i.login}` : maskEmail(i.email))),
    apps: apps ?? [],
    app_requests: { total: requests.length, without_decision: undecided },
    reviewers: { active: reviewers.length, mentors: reviewers.filter((r) => r.role === "mentor").length, judges: reviewers.filter((r) => r.role === "judge").length },
    recent_plans: plans,
    next,
    notes,
  };

  if (input.html) {
    const file = path.join(ev.dir, "status.html");
    writeFileSync(file, renderStatusHtml(report));
    return { ...report, html_file: file };
  }
  return report;
}
