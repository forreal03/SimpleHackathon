// GhApi contract (SPEC 13.3 D2): what each method asks GitHub's REST API and how it reads the answer. The GitHub
// client must pass this suite whatever library it is built on; the plan tests run on the in-memory FakeGh instead.
import { describe, expect, it } from "vitest";
import { errorMessage, isStatus, type GhApi } from "../src/github/api.js";
import { Octokit } from "@octokit/rest";
import { OctokitGh } from "../src/github/octokit.js";

interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  headers: Record<string, string>;
}
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Route = (req: Seen) => Reply | undefined;

/** A fetch that answers from `routes` (first match wins) and records each request. */
function fakeFetch(routes: Record<string, Reply | Reply[] | Route>) {
  const seen: Seen[] = [];
  const used = new Map<string, number>();
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const raw = init?.body ? String(init.body) : "";
    const req: Seen = { method: (init?.method ?? "GET").toUpperCase(), path: decodeURIComponent(url.pathname), query: Object.fromEntries(url.searchParams), body: raw ? JSON.parse(raw) : undefined, headers };
    seen.push(req);
    const route = routes[`${req.method} ${req.path}`];
    let reply: Reply | undefined;
    if (typeof route === "function") reply = route(req);
    else if (Array.isArray(route)) {
      const n = used.get(`${req.method} ${req.path}`) ?? 0;
      used.set(`${req.method} ${req.path}`, n + 1);
      reply = route[Math.min(n, route.length - 1)];
    } else reply = route;
    if (!reply) reply = { status: 404, body: { message: "Not Found" } };
    const status = reply.status ?? 200;
    const res = new Response(status === 204 ? null : JSON.stringify(reply.body ?? {}), { status, headers: { "content-type": "application/json", ...reply.headers } });
    return Object.defineProperty(res, "url", { value: url.href });
  };
  return { fetch: fetch as typeof globalThis.fetch, seen };
}

/** The client under test, in token mode on org "acme". */
function client(fetch: typeof globalThis.fetch): GhApi {
  const kit = new Octokit({ auth: "test-token", request: { fetch } });
  return new OctokitGh(kit as never, "acme", "token", null);
}

const API = "https://api.github.com";
const page = (next: string | null) => (next ? { link: `<${API}${next}>; rel="next"` } : {});

describe("GhApi contract", () => {
  it("reads the org and maps its settings", async () => {
    const { fetch, seen } = fakeFetch({
      "GET /orgs/acme": { body: { id: 7, login: "acme", default_repository_permission: "read", members_can_create_repositories: false, two_factor_requirement_enabled: true, plan: { name: "free" } } },
    });
    expect(await client(fetch).getOrg()).toEqual({
      id: 7,
      login: "acme",
      default_repository_permission: "read",
      members_can_create_repositories: false,
      members_can_create_public_repositories: null,
      two_factor_requirement_enabled: true,
      members_can_fork_private_repositories: null,
      plan: "free",
    });
    expect(seen[0]!.headers.authorization).toMatch(/^(token|bearer) test-token$/i);
  });

  it("patches org settings with the given fields only", async () => {
    const { fetch, seen } = fakeFetch({ "PATCH /orgs/acme": { body: {} } });
    await client(fetch).updateOrg({ members_can_create_repositories: false });
    expect(seen[0]).toMatchObject({ method: "PATCH", path: "/orgs/acme", body: { members_can_create_repositories: false } });
  });

  it("follows Link pages", async () => {
    const { fetch, seen } = fakeFetch({
      "GET /orgs/acme/teams": (req) =>
        req.query.page === "2"
          ? { body: [{ id: 2, slug: "team-02", name: "Team 02" }] }
          : { body: [{ id: 1, slug: "team-01", name: "Team 01" }], headers: page("/orgs/acme/teams?per_page=100&page=2") },
    });
    expect(await client(fetch).listTeams()).toEqual([
      { id: 1, slug: "team-01", name: "Team 01" },
      { id: 2, slug: "team-02", name: "Team 02" },
    ]);
    expect(seen.map((s) => s.query.per_page)).toEqual(["100", "100"]);
  });

  it("passes list filters as query parameters", async () => {
    const { fetch, seen } = fakeFetch({
      "GET /orgs/acme/members": [{ body: [{ login: "a" }] }],
      "GET /orgs/acme/teams/t1/members": { body: [{ login: "m" }] },
      "GET /orgs/acme/outside_collaborators": { body: [{ login: "o" }] },
    });
    const gh = client(fetch);
    expect(await gh.listMembersWithout2fa()).toEqual(["a"]);
    expect(await gh.listOrgOwners()).toEqual(["a"]);
    expect(await gh.listTeamMembers("t1", "maintainer")).toEqual(["m"]);
    expect(await gh.listOutsideCollaboratorsWithout2fa()).toEqual(["o"]);
    expect(seen.map((s) => [s.path, s.query.filter ?? s.query.role ?? null])).toEqual([
      ["/orgs/acme/members", "2fa_disabled"],
      ["/orgs/acme/members", "admin"],
      ["/orgs/acme/teams/t1/members", "maintainer"],
      ["/orgs/acme/outside_collaborators", "2fa_disabled"],
    ]);
  });

  it("returns null for a missing user, repo, template, readme, ref or app", async () => {
    const { fetch } = fakeFetch({});
    const gh = client(fetch);
    expect(await gh.getUser("ghost")).toBeNull();
    expect(await gh.getRepo("nope")).toBeNull();
    expect(await gh.getTemplate("acme/tpl")).toBeNull();
    expect(await gh.getReadme("nope")).toBeNull();
    expect(await gh.getRefSha("nope", "heads/main")).toBeNull();
    expect(await gh.getApp("nope")).toBeNull();
    expect(await gh.getTeamRepoPermission("t", "nope")).toBeNull();
    expect(await gh.getUserRepoPermission("nope", "u")).toBeNull();
  });

  it("raises other HTTP errors with their status and GitHub's message", async () => {
    const { fetch } = fakeFetch({ "GET /orgs/acme": { status: 403, body: { message: "Resource not accessible by integration" } } });
    const err = await client(fetch).getOrg().catch((e: unknown) => e);
    expect(isStatus(err, 403)).toBe(true);
    expect(errorMessage(err)).toContain("HTTP 403");
    expect(errorMessage(err)).toContain("Resource not accessible by integration");
  });

  it("creates a secret team, or returns the existing one on 422", async () => {
    const created = fakeFetch({ "POST /orgs/acme/teams": { status: 201, body: { id: 9, slug: "team-09", name: "Team 09" } } });
    expect(await client(created.fetch).createTeam("Team 09", "d")).toEqual({ id: 9, slug: "team-09", name: "Team 09" });
    expect(created.seen[0]!.body).toEqual({ name: "Team 09", description: "d", privacy: "secret" });

    const exists = fakeFetch({
      "POST /orgs/acme/teams": { status: 422, body: { message: "Name must be unique for this org" } },
      "GET /orgs/acme/teams": { body: [{ id: 3, slug: "team-09", name: "team 09" }] },
    });
    expect(await client(exists.fetch).createTeam("Team 09", "d")).toEqual({ id: 3, slug: "team-09", name: "team 09" });
  });

  it("writes memberships, invitations and permissions with the documented bodies", async () => {
    const { fetch, seen } = fakeFetch({
      "PUT /orgs/acme/teams/t1/memberships/kim": { body: {} },
      "DELETE /orgs/acme/teams/t1/memberships/lee": { status: 204 },
      "POST /orgs/acme/invitations": { status: 201, body: {} },
      "PUT /orgs/acme/teams/t1/repos/acme/r1": { status: 204 },
      "PUT /repos/acme/r1/collaborators/kim": { status: 204 },
      "DELETE /repos/acme/r1/collaborators/kim": { status: 204 },
      "PATCH /repos/acme/r1/invitations/5": { body: {} },
      "DELETE /repos/acme/r1/invitations/6": { status: 204 },
    });
    const gh = client(fetch);
    await gh.addTeamMember("t1", "kim", "maintainer");
    await gh.removeTeamMember("t1", "lee");
    await gh.inviteToOrg({ invitee_id: 42 }, [1, 2]);
    await gh.setTeamRepoPermission("t1", "r1", "push");
    await gh.setCollaborator("r1", "kim", "pull");
    await gh.removeCollaborator("r1", "kim");
    await gh.updateRepoInvitation("r1", 5, "read");
    await gh.deleteRepoInvitation("r1", 6);
    expect(seen.map((s) => [s.method, s.path, s.body ?? null])).toEqual([
      ["PUT", "/orgs/acme/teams/t1/memberships/kim", { role: "maintainer" }],
      ["DELETE", "/orgs/acme/teams/t1/memberships/lee", null],
      ["POST", "/orgs/acme/invitations", { invitee_id: 42, role: "direct_member", team_ids: [1, 2] }],
      ["PUT", "/orgs/acme/teams/t1/repos/acme/r1", { permission: "push" }],
      ["PUT", "/repos/acme/r1/collaborators/kim", { permission: "pull" }],
      ["DELETE", "/repos/acme/r1/collaborators/kim", null],
      ["PATCH", "/repos/acme/r1/invitations/5", { permissions: "read" }],
      ["DELETE", "/repos/acme/r1/invitations/6", null],
    ]);
  });

  it("creates repos from a template or empty, and changes them", async () => {
    const { fetch, seen } = fakeFetch({
      "POST /repos/tpl-owner/tpl/generate": { status: 201, body: {} },
      "POST /orgs/acme/repos": { status: 201, body: {} },
      "PATCH /repos/acme/r1": { body: {} },
      "POST /repos/acme/r1/rulesets": { status: 201, body: {} },
      "PUT /repos/acme/r1/topics": { body: { names: [] } },
      "POST /repos/acme/r1/git/refs": { status: 201, body: {} },
    });
    const gh = client(fetch);
    await gh.createRepoFromTemplate("tpl-owner/tpl", "r1", true, "desc");
    await gh.createRepo("r2", true, "desc");
    await gh.updateRepo("r1", { visibility: "public" });
    await gh.createRuleset("r1", { name: "lock", enforcement: "active" });
    await gh.setTopics("r1", ["hackathon"]);
    await gh.createRef("r1", "tags/submission-x", "abc");
    expect(seen.map((s) => [s.method, s.path, s.body])).toEqual([
      ["POST", "/repos/tpl-owner/tpl/generate", { owner: "acme", name: "r1", private: true, description: "desc", include_all_branches: false }],
      ["POST", "/orgs/acme/repos", { name: "r2", private: true, description: "desc", auto_init: true }],
      ["PATCH", "/repos/acme/r1", { visibility: "public" }],
      ["POST", "/repos/acme/r1/rulesets", { name: "lock", enforcement: "active" }],
      ["PUT", "/repos/acme/r1/topics", { names: ["hackathon"] }],
      ["POST", "/repos/acme/r1/git/refs", { ref: "refs/tags/submission-x", sha: "abc" }],
    ]);
  });

  it("maps repos, with defaults for missing visibility and branch", async () => {
    const { fetch, seen } = fakeFetch({
      "GET /orgs/acme/repos": { body: [{ name: "r1", full_name: "acme/r1", html_url: "u", private: true, archived: null }] },
      "GET /repos/acme/r2": { body: { name: "r2", full_name: "acme/r2", html_url: "u2", private: false, visibility: "public", archived: true, default_branch: "dev" } },
      "GET /repos/o/tpl": { body: { is_template: true } },
    });
    const gh = client(fetch);
    expect(await gh.listOrgRepos()).toEqual([{ name: "r1", full_name: "acme/r1", html_url: "u", private: true, visibility: "private", archived: false, default_branch: "main" }]);
    expect(seen[0]!.query.type).toBe("all");
    expect(await gh.getRepo("r2")).toEqual({ name: "r2", full_name: "acme/r2", html_url: "u2", private: false, visibility: "public", archived: true, default_branch: "dev" });
    expect(await gh.getTemplate("o/tpl")).toEqual({ is_template: true });
  });

  it("normalizes legacy role names", async () => {
    const { fetch, seen } = fakeFetch({
      "GET /repos/acme/r1/teams": { body: [{ slug: "t1", name: "T1", permission: "push" }, { slug: "t2", name: "T2", permission: "pull", role_name: "maintain" }] },
      "GET /repos/acme/r1/collaborators": { body: [{ login: "kim", role_name: "write" }] },
      "GET /repos/acme/r1/collaborators/kim/permission": { body: { permission: "write", role_name: "read" } },
      "GET /repos/acme/r1/invitations": { body: [{ id: 1, invitee: { login: "lee" }, permissions: "write" }] },
      "GET /orgs/acme/teams/t1/repos/acme/r1": { body: { permissions: { pull: true, push: true, admin: false } } },
      "GET /orgs/acme/teams/t2/repos/acme/r1": { body: { role_name: "triage" } },
    });
    const gh = client(fetch);
    expect(await gh.listRepoTeams("r1")).toEqual([
      { id: "t1", name: "T1", permission: "push" },
      { id: "t2", name: "T2", permission: "maintain" },
    ]);
    expect(await gh.listDirectCollaborators("r1")).toEqual([{ id: "kim", name: "kim", permission: "push" }]);
    expect(seen.at(-1)!.query.affiliation).toBe("direct");
    expect(await gh.getUserRepoPermission("r1", "kim")).toBe("pull");
    expect(await gh.listRepoInvitations("r1")).toEqual([{ id: 1, login: "lee", email: null, permission: "push" }]);
    expect(await gh.getTeamRepoPermission("t1", "r1")).toBe("push");
    expect(seen.at(-1)!.headers.accept).toBe("application/vnd.github.v3.repository+json");
    expect(await gh.getTeamRepoPermission("t2", "r1")).toBe("triage");
  });

  it("reads org invitations, users, rulesets, topics and refs", async () => {
    const { fetch } = fakeFetch({
      "GET /orgs/acme/invitations": { body: [{ id: 1, login: null, email: "x@example.com" }] },
      "GET /users/kim": { body: { id: 12, login: "kim", type: "User" } },
      "GET /repos/acme/r1/rulesets": { body: [{ id: 3, name: "lock", extra: 1 }] },
      "GET /repos/acme/r1/topics": { body: { names: ["a", "b"] } },
      "GET /repos/acme/r1/git/ref/heads/main": { body: { object: { sha: "deadbeef" } } },
      "GET /repos/acme/r1/collaborators": { body: [{ login: "out" }] },
    });
    const gh = client(fetch);
    expect(await gh.listOrgInvitations()).toEqual([{ id: 1, login: null, email: "x@example.com" }]);
    expect(await gh.getUser("kim")).toEqual({ id: 12, login: "kim", type: "User" });
    expect(await gh.listRulesets("r1")).toEqual([{ id: 3, name: "lock" }]);
    expect(await gh.getTopics("r1")).toEqual(["a", "b"]);
    expect(await gh.getRefSha("r1", "heads/main")).toBe("deadbeef");
    expect(await gh.listOutsideCollaborators("r1")).toEqual(["out"]);
  });

  it("stops branch and commit listings at max and reads empty repos as empty", async () => {
    const { fetch } = fakeFetch({
      "GET /repos/acme/r1/branches": (req) =>
        req.query.page === "2" ? { body: [{ name: "c" }] } : { body: [{ name: "a" }, { name: "b" }], headers: page("/repos/acme/r1/branches?per_page=100&page=2") },
      "GET /repos/acme/r1/commits": {
        body: [
          { sha: "s1", commit: { author: { date: "2026-01-01T00:00:00Z", email: "a@example.com" } }, author: { login: "kim" }, parents: [{}] },
          { sha: "s2", commit: { author: { date: "2026-01-02T00:00:00Z", email: "B@example.com" } }, author: null, parents: [{}, {}] },
        ],
      },
      "GET /repos/acme/empty/commits": { status: 409, body: { message: "Git Repository is empty." } },
      "GET /repos/acme/empty/git/trees/main": { status: 409, body: { message: "Git Repository is empty." } },
      "GET /repos/acme/empty/branches": { status: 404, body: {} },
    });
    const gh = client(fetch);
    expect(await gh.listBranches("r1", 2)).toEqual({ names: ["a", "b"], truncated: true });
    expect(await gh.listBranches("r1", 10)).toEqual({ names: ["a", "b", "c"], truncated: false });
    const commits = await gh.listCommits("r1", "main", 5);
    expect(commits[0]).toEqual({ sha: "s1", date: "2026-01-01T00:00:00Z", author_login: "kim", author_key: "kim", parents: 1 });
    expect(commits[1]).toMatchObject({ sha: "s2", author_login: null, parents: 2 });
    expect(commits[1]!.author_key).toMatch(/^email:[0-9a-f]{10}$/);
    expect(commits[1]!.author_key).not.toContain("example.com");
    expect(await gh.listCommits("r1", "main", 1)).toHaveLength(1);
    expect(await gh.listCommits("empty", "main", 5)).toEqual([]);
    expect(await gh.getTree("empty", "main")).toEqual({ paths: [], truncated: false });
    expect(await gh.listBranches("empty", 5)).toEqual({ names: [], truncated: false });
  });

  it("reads trees, the README and the activity log", async () => {
    const { fetch, seen } = fakeFetch({
      "GET /repos/acme/r1/git/trees/main": { body: { tree: [{ type: "blob", path: "a.txt" }, { type: "tree", path: "dir" }, { type: "blob", path: "dir/.env" }], truncated: false } },
      "GET /repos/acme/r1/readme": { body: { content: Buffer.from("# 안녕").toString("base64"), encoding: "base64" } },
      "GET /repos/acme/r1/activity": {
        body: [
          { activity_type: "push", timestamp: "2026-01-01T00:00:00Z", actor: { login: "kim" }, ref: "refs/heads/main" },
          { activity_type: "force_push", timestamp: "2026-01-02T00:00:00Z", actor: null, ref: "refs/heads/main" },
        ],
      },
      "GET /repos/acme/gone/activity": { status: 404, body: {} },
    });
    const gh = client(fetch);
    expect(await gh.getTree("r1", "main")).toEqual({ paths: ["a.txt", "dir/.env"], truncated: false });
    expect(seen[0]!.query.recursive).toBe("1");
    expect(await gh.getReadme("r1")).toBe("# 안녕");
    expect(await gh.listRepoActivity("r1", 1)).toEqual([{ type: "push", timestamp: "2026-01-01T00:00:00Z", actor: "kim", ref: "refs/heads/main" }]);
    expect(await gh.listRepoActivity("r1", 10)).toHaveLength(2);
    expect(await gh.listRepoActivity("gone", 10)).toEqual([]);
  });

  it("reads installations and apps", async () => {
    const inst = { id: 1, app_slug: "ci", app_id: 2, repository_selection: "all", permissions: { contents: "read" }, events: ["push"], created_at: "c", updated_at: "u", suspended_at: null, extra: true };
    const { fetch } = fakeFetch({
      "GET /orgs/acme/installations": { body: { total_count: 1, installations: [inst] } },
      "GET /apps/ci": { body: { slug: "ci", name: "CI", owner: { login: "o", type: "Organization" }, html_url: "h", permissions: { contents: "read" }, events: [] } },
    });
    const gh = client(fetch);
    expect(await gh.listInstallations()).toEqual([{ id: 1, app_slug: "ci", app_id: 2, repository_selection: "all", permissions: { contents: "read" }, events: ["push"], created_at: "c", updated_at: "u", suspended_at: null }]);
    expect(await gh.getApp("ci")).toEqual({ slug: "ci", name: "CI", owner_login: "o", owner_type: "Organization", html_url: "h", permissions: { contents: "read" }, events: [] });
  });
});
