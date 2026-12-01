// The GitHub REST client on Node's fetch (SPEC 13.3 D2): GitHub App auth (RS256 JWT, installation token cache) or a
// token, one request at a time, at least a second between writes, rate-limit headers, Link pagination.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appCredentials } from "../setup/settings.js";
import { UserError, signJwt, sleep } from "../lib/util.js";
import { isStatus, type AppInfo, type CommitInfo, type Installation, type Invitation, type OrgInfo, type OrgSettingsPatch, type Principal, type ActivityEvent, type RepoInfo, type RepoPermission, type TeamInfo } from "./api.js";

const API = "https://api.github.com";
const WRITE_GAP_MS = 1000;
/** Longest wait for a rate limit before giving up (a tool call has 240 s, SPEC 12.2). */
const MAX_WAIT_MS = 60_000;
const log = (m: string) => console.error(`[simple-hackathon-ops] ${m}`);

/** An HTTP error with GitHub's message; isStatus() and errorMessage() read `status` and `response.data.message`. */
class GhHttpError extends Error {
  constructor(readonly status: number, message: string, readonly response: { data: { message: string } } = { data: { message } }) {
    super(message);
    this.name = "GhHttpError";
  }
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- GitHub's JSON, read field by field below
type Query = Record<string, string | number | undefined>;
interface Req {
  query?: Query;
  body?: unknown;
  accept?: string;
}

export interface HttpOptions {
  fetch?: typeof globalThis.fetch;
  /** Test hooks: the clock and the pause (rate limits, write gap). */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Bearer credentials: a fixed token, or a GitHub App installation token renewed before it expires. */
type Auth = () => Promise<string>;

export class GhHttp {
  private queue: Promise<unknown> = Promise.resolve();
  private lastWrite = -Infinity;
  private readonly fetch: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly pause: (ms: number) => Promise<void>;

  constructor(private readonly auth: Auth, opts: HttpOptions = {}) {
    this.fetch = opts.fetch ?? globalThis.fetch;
    this.now = opts.now ?? Date.now;
    this.pause = opts.sleep ?? sleep;
  }

  /** One request at a time: GitHub asks integrations not to send concurrent requests. */
  request(method: string, path: string, req: Req = {}): Promise<{ data: Json; link: string | null }> {
    const run = this.queue.then(() => this.send(method, path.startsWith("http") ? path : API + path, req));
    this.queue = run.catch(() => {});
    return run;
  }

  private async send(method: string, url: string, req: Req, attempt = 0): Promise<{ data: Json; link: string | null }> {
    const write = method !== "GET";
    if (write) await this.pause(Math.max(0, this.lastWrite + WRITE_GAP_MS - this.now()));
    const u = new URL(url);
    for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    const res = await this.fetch(u, {
      method,
      headers: {
        accept: req.accept ?? "application/vnd.github+json",
        authorization: `Bearer ${await this.auth()}`,
        "user-agent": "simple-hackathon-ops-mcp",
        "x-github-api-version": "2022-11-28",
        ...(req.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal: AbortSignal.timeout(30_000),
    });
    if (write) this.lastWrite = this.now();
    const text = await res.text();
    let data: Json = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: text.slice(0, 200) };
    }
    if (res.ok) return { data, link: res.headers.get("link") };

    const wait = this.retryAfter(res, attempt, method);
    if (wait !== null) {
      log(`GitHub answered ${res.status}; retrying in ${Math.ceil(wait / 1000)}s`);
      await this.pause(wait);
      return this.send(method, url, req, attempt + 1);
    }
    throw new GhHttpError(res.status, String(data?.message ?? res.statusText));
  }

  /** How long to wait before retrying, or null to fail: rate limits (twice) and server errors on idempotent calls. */
  private retryAfter(res: Response, attempt: number, method: string): number | null {
    if (attempt >= 2) return null;
    const after = Number(res.headers.get("retry-after"));
    if ((res.status === 403 || res.status === 429) && after > 0) return after * 1000 <= MAX_WAIT_MS ? after * 1000 : null;
    if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
      const ms = Number(res.headers.get("x-ratelimit-reset")) * 1000 - this.now() + 1000;
      return ms > 0 && ms <= MAX_WAIT_MS ? ms : null;
    }
    if (res.status >= 500 && method !== "POST") return 1000 * 2 ** attempt;
    return null;
  }

  /** Every item of a list, following Link rel="next" until `max` items. Some lists come wrapped (`key`). */
  async *pages(path: string, query: Query = {}, key?: string): AsyncGenerator<Json> {
    let url: string | null = path;
    let q: Query | undefined = { per_page: 100, ...query };
    while (url) {
      const { data, link }: { data: Json; link: string | null } = await this.request("GET", url, { query: q });
      for (const item of (key ? data?.[key] : data) ?? []) yield item;
      url = link?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
      q = undefined; // the next link carries the query
    }
  }

  async list(path: string, query: Query = {}, key?: string, max = Infinity): Promise<Json[]> {
    const out: Json[] = [];
    for await (const item of this.pages(path, query, key)) {
      if (out.length >= max) break;
      out.push(item);
    }
    return out;
  }
}

/** The JWT a GitHub App signs to ask for installation tokens (RS256, valid 9 minutes, issued a minute early). */
export function appJwt(appId: string, pem: string, nowMs = Date.now()): string {
  const iat = Math.floor(nowMs / 1000) - 60;
  return signJwt({ iat, exp: iat + 540, iss: appId }, pem);
}

/** App credentials for one org: finds the installation and keeps its token until five minutes before it expires. */
export async function appAuth(org: string, appId: string, pem: string, opts: HttpOptions = {}) {
  const now = opts.now ?? Date.now;
  const asApp = new GhHttp(async () => appJwt(appId, pem, now()), opts);
  let installation: { id: number; permissions: Record<string, string> };
  try {
    ({ data: installation } = await asApp.request("GET", `/orgs/${encodeURIComponent(org)}/installation`));
  } catch (err) {
    if (isStatus(err, 404)) throw new UserError(`The GitHub App is not installed on "${org}". Install it on the org first.`);
    throw err;
  }
  let token: { value: string; until: number } | null = null;
  const auth: Auth = async () => {
    if (!token || now() >= token.until) {
      const { data } = await asApp.request("POST", `/app/installations/${installation.id}/access_tokens`);
      token = { value: String(data.token), until: Date.parse(data.expires_at) - 5 * 60_000 };
    }
    return token.value;
  };
  return { auth, permissions: installation.permissions };
}

const cache = new Map<string, Promise<FetchGh>>();

/** One client per org. GitHub App auth is preferred; GITHUB_TOKEN is a fallback for trying things out. */
export function githubFor(org: string): Promise<FetchGh> {
  let hit = cache.get(org.toLowerCase());
  if (!hit) {
    hit = connect(org);
    hit.catch(() => cache.delete(org.toLowerCase()));
    cache.set(org.toLowerCase(), hit);
  }
  return hit;
}

async function connect(org: string): Promise<FetchGh> {
  const { appId, key } = appCredentials();
  if (appId && key) {
    const { auth, permissions } = await appAuth(org, appId, key);
    return new FetchGh(new GhHttp(auth), org, "app", permissions);
  }
  let token = process.env.GITHUB_TOKEN;
  // For trying things out: borrow the GitHub CLI's login instead of writing a token into a config file.
  if (!token && process.env.HACKATHON_OPS_GITHUB_FROM_GH === "1") {
    try {
      token = execFileSync("gh", ["auth", "token"], { encoding: "utf8", timeout: 15_000 }).trim();
    } catch {
      throw new UserError("HACKATHON_OPS_GITHUB_FROM_GH=1 but `gh auth token` failed. Run `gh auth login` first.");
    }
  }
  if (token) {
    const t = token;
    return new FetchGh(new GhHttp(async () => t), org, "token", null);
  }
  throw new UserError(
    "No GitHub credentials. Run setup_wizard action github to create or connect the GitHub App (setup_status shows what is missing), " +
      "or set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_PATH (GITHUB_TOKEN / HACKATHON_OPS_GITHUB_FROM_GH=1 for testing).",
  );
}

const emailKey = (email: string) => "email:" + createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 10);
const enc = encodeURIComponent;

/** GitHub reports legacy names ("read", "write") in some places. */
function normalizeRole(role: string | null | undefined): string | null {
  if (!role) return null;
  const r = role.toLowerCase();
  return r === "read" ? "pull" : r === "write" ? "push" : r;
}

/** The named fields of GitHub's JSON, nothing else (a missing one is `missing`). */
const pick = (d: Json, keys: readonly string[], missing?: null): Json => Object.fromEntries(keys.map((k) => [k, d[k] ?? missing]));
const ORG_SETTINGS = ["default_repository_permission", "members_can_create_repositories", "members_can_create_public_repositories", "two_factor_requirement_enabled", "members_can_fork_private_repositories"];

const repoInfo = (d: Json): RepoInfo => ({
  name: d.name,
  full_name: d.full_name,
  html_url: d.html_url,
  private: d.private,
  visibility: d.visibility ?? (d.private ? "private" : "public"),
  archived: !!d.archived,
  default_branch: d.default_branch ?? "main",
});

export class FetchGh {
  constructor(
    private readonly http: GhHttp,
    readonly org: string,
    readonly authMode: "app" | "token",
    private readonly installPerms: Record<string, string> | null,
  ) {}

  private get o() {
    return `/orgs/${enc(this.org)}`;
  }
  private r(repo: string) {
    return `/repos/${enc(this.org)}/${enc(repo)}`;
  }
  private get(path: string, req?: Req) {
    return this.http.request("GET", path, req).then((r) => r.data);
  }
  private send(method: string, path: string, body?: unknown) {
    return this.http.request(method, path, body === undefined ? {} : { body }).then((r) => r.data);
  }
  private async nullOn404<T>(fn: () => Promise<T>, also: number[] = []): Promise<T | null> {
    try {
      return await fn();
    } catch (err) {
      if (isStatus(err, 404, ...also)) return null;
      throw err;
    }
  }
  /** The first `max` items of a repo list; an empty or missing repo (404, 409) has none. */
  private async upTo(path: string, query: Query, max: number): Promise<Json[]> {
    try {
      return await this.http.list(path, query, undefined, max);
    } catch (err) {
      if (!isStatus(err, 404, 409)) throw err;
      return [];
    }
  }
  private logins(path: string, query: Query = {}) {
    return this.http.list(path, query).then((users) => users.map((u) => String(u.login)));
  }

  async getOrg(): Promise<OrgInfo> {
    const d = await this.get(this.o);
    return { id: d.id, login: d.login, ...pick(d, ORG_SETTINGS, null), plan: d.plan?.name ?? null };
  }
  async updateOrg(patch: OrgSettingsPatch) {
    await this.send("PATCH", this.o, patch);
  }
  /** Logins without 2FA (owner-only filter on GitHub). */
  listMembersWithout2fa() {
    return this.logins(`${this.o}/members`, { filter: "2fa_disabled" });
  }
  listOutsideCollaboratorsWithout2fa() {
    return this.logins(`${this.o}/outside_collaborators`, { filter: "2fa_disabled" });
  }
  /** Permissions granted to this server's own GitHub App installation (null in token mode). */
  async ownInstallationPermissions() {
    return this.installPerms;
  }

  async listTeams(): Promise<TeamInfo[]> {
    return (await this.http.list(`${this.o}/teams`)).map((t) => ({ id: t.id, slug: t.slug, name: t.name }));
  }
  listTeamMembers(slug: string, role: "all" | "member" | "maintainer" = "all") {
    return this.logins(`${this.o}/teams/${enc(slug)}/members`, { role });
  }
  listOrgMembers() {
    return this.logins(`${this.o}/members`);
  }
  async listOrgInvitations(): Promise<Invitation[]> {
    return (await this.http.list(`${this.o}/invitations`)).map((i) => ({ id: i.id, login: i.login ?? null, email: i.email ?? null }));
  }
  getUser(login: string) {
    return this.nullOn404(async () => {
      const d = await this.get(`/users/${enc(login)}`);
      return { id: Number(d.id), login: String(d.login), type: String(d.type) };
    });
  }
  async createTeam(name: string, description: string): Promise<TeamInfo> {
    try {
      const d = await this.send("POST", `${this.o}/teams`, { name, description, privacy: "secret" });
      return { id: d.id, slug: d.slug, name: d.name };
    } catch (err) {
      if (!isStatus(err, 422)) throw err;
      const existing = (await this.listTeams()).find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (!existing) throw err;
      return existing;
    }
  }
  /** Adds, or changes the role of an existing member (PUT is idempotent). */
  async addTeamMember(slug: string, login: string, role: "member" | "maintainer" = "member") {
    await this.send("PUT", `${this.o}/teams/${enc(slug)}/memberships/${enc(login)}`, { role });
  }
  async removeTeamMember(slug: string, login: string) {
    await this.send("DELETE", `${this.o}/teams/${enc(slug)}/memberships/${enc(login)}`);
  }
  async inviteToOrg(target: { invitee_id: number } | { email: string }, teamIds: number[]) {
    await this.send("POST", `${this.o}/invitations`, { ...target, role: "direct_member", team_ids: teamIds });
  }

  async listOrgRepos(): Promise<RepoInfo[]> {
    return (await this.http.list(`${this.o}/repos`, { type: "all" })).map(repoInfo);
  }
  listOrgOwners() {
    return this.logins(`${this.o}/members`, { role: "admin" });
  }
  async listRepoTeams(repo: string): Promise<Principal[]> {
    return (await this.http.list(`${this.r(repo)}/teams`)).map((t) => ({ id: t.slug, name: t.name, permission: normalizeRole(t.role_name ?? t.permission) ?? "pull" }));
  }
  async listDirectCollaborators(repo: string): Promise<Principal[]> {
    return (await this.http.list(`${this.r(repo)}/collaborators`, { affiliation: "direct" })).map((u) => ({ id: u.login, name: u.login, permission: normalizeRole(u.role_name) ?? "pull" }));
  }
  async updateRepoInvitation(repo: string, id: number, permission: "read" | "triage" | "write" | "maintain" | "admin") {
    await this.send("PATCH", `${this.r(repo)}/invitations/${id}`, { permissions: permission });
  }
  /** Server-side push/merge/force-push log (cannot be faked like commit dates). */
  async listRepoActivity(repo: string, max: number): Promise<ActivityEvent[]> {
    const items = await this.upTo(`${this.r(repo)}/activity`, {}, max);
    return items.map((a) => ({ type: a.activity_type, timestamp: a.timestamp, actor: a.actor?.login ?? null, ref: a.ref }));
  }
  getRepo(name: string) {
    return this.nullOn404(async () => repoInfo(await this.get(this.r(name))));
  }
  getTemplate(fullName: string) {
    const [owner = "", repo = ""] = fullName.split("/");
    return this.nullOn404(async () => ({ is_template: !!(await this.get(`/repos/${enc(owner)}/${enc(repo)}`)).is_template }));
  }
  async createRepoFromTemplate(template: string, name: string, isPrivate: boolean, description: string) {
    const [owner = "", repo = ""] = template.split("/");
    await this.send("POST", `/repos/${enc(owner)}/${enc(repo)}/generate`, { owner: this.org, name, private: isPrivate, description, include_all_branches: false });
  }
  async createRepo(name: string, isPrivate: boolean, description: string) {
    await this.send("POST", `${this.o}/repos`, { name, private: isPrivate, description, auto_init: true });
  }
  async updateRepo(name: string, patch: { archived?: boolean; visibility?: "public" | "private" }) {
    await this.send("PATCH", this.r(name), patch);
  }
  /** Team's role on the repo, or null when the team has no access. */
  getTeamRepoPermission(slug: string, repo: string) {
    return this.nullOn404(async () => {
      const d = await this.get(`${this.o}/teams/${enc(slug)}/repos/${enc(this.org)}/${enc(repo)}`, { accept: "application/vnd.github.v3.repository+json" });
      if (d.role_name) return normalizeRole(d.role_name);
      const p = d.permissions ?? {};
      return p.admin ? "admin" : p.maintain ? "maintain" : p.push ? "push" : p.triage ? "triage" : p.pull ? "pull" : null;
    });
  }
  async setTeamRepoPermission(slug: string, repo: string, permission: RepoPermission) {
    await this.send("PUT", `${this.o}/teams/${enc(slug)}/repos/${enc(this.org)}/${enc(repo)}`, { permission });
  }
  /** User's role on the repo ("none" when no access), or null when the user does not exist. */
  async getUserRepoPermission(repo: string, login: string): Promise<string | null> {
    const d = await this.nullOn404(() => this.get(`${this.r(repo)}/collaborators/${enc(login)}/permission`));
    return d && normalizeRole(d.role_name ?? d.permission);
  }
  async setCollaborator(repo: string, login: string, permission: RepoPermission) {
    await this.send("PUT", `${this.r(repo)}/collaborators/${enc(login)}`, { permission });
  }
  async removeCollaborator(repo: string, login: string) {
    await this.send("DELETE", `${this.r(repo)}/collaborators/${enc(login)}`);
  }
  listOutsideCollaborators(repo: string) {
    return this.logins(`${this.r(repo)}/collaborators`, { affiliation: "outside" });
  }
  async listRepoInvitations(repo: string): Promise<Invitation[]> {
    return (await this.http.list(`${this.r(repo)}/invitations`)).map((i) => ({ id: i.id, login: i.invitee?.login ?? null, email: null, permission: normalizeRole(i.permissions) }));
  }
  async deleteRepoInvitation(repo: string, id: number) {
    await this.send("DELETE", `${this.r(repo)}/invitations/${id}`);
  }
  async listRulesets(repo: string): Promise<{ id: number; name: string }[]> {
    return ((await this.get(`${this.r(repo)}/rulesets`, { query: { per_page: 100 } })) as Json[]).map((r) => ({ id: r.id, name: r.name }));
  }
  async createRuleset(repo: string, body: Record<string, unknown>) {
    await this.send("POST", `${this.r(repo)}/rulesets`, body);
  }
  async getTopics(repo: string): Promise<string[]> {
    return (await this.get(`${this.r(repo)}/topics`)).names;
  }
  async setTopics(repo: string, names: string[]) {
    await this.send("PUT", `${this.r(repo)}/topics`, { names });
  }
  async getRefSha(repo: string, ref: string) {
    // A ref keeps its slashes in the path (git/ref/heads/main).
    return this.nullOn404(async () => String((await this.get(`${this.r(repo)}/git/ref/${ref.split("/").map(enc).join("/")}`)).object.sha));
  }
  async createRef(repo: string, ref: string, sha: string) {
    await this.send("POST", `${this.r(repo)}/git/refs`, { ref: `refs/${ref}`, sha });
  }
  /** Branch names, up to max; truncated when the repo has more. */
  async listBranches(repo: string, max: number) {
    const names = (await this.upTo(`${this.r(repo)}/branches`, {}, max + 1)).map((b) => String(b.name));
    return { names: names.slice(0, max), truncated: names.length > max };
  }
  async getTree(repo: string, ref: string) {
    const d = await this.nullOn404(() => this.get(`${this.r(repo)}/git/trees/${enc(ref)}`, { query: { recursive: "1" } }), [409]);
    if (!d) return { paths: [], truncated: false };
    return { paths: (d.tree as Json[]).filter((e) => e.type === "blob" && e.path).map((e) => String(e.path)), truncated: !!d.truncated };
  }
  getReadme(repo: string) {
    return this.nullOn404(async () => {
      const d = await this.get(`${this.r(repo)}/readme`);
      return Buffer.from(d.content, d.encoding || "base64").toString("utf8");
    });
  }
  /** A text file on the default branch, or null when the file or the repo is missing (the participant site, J). */
  getText(repo: string, file: string) {
    return this.nullOn404(async () => {
      const d = await this.get(`${this.r(repo)}/contents/${file.split("/").map(enc).join("/")}`);
      return Buffer.from(d.content, d.encoding || "base64").toString("utf8");
    });
  }
  /** One commit on `branch` writing these text files over its tree (git data API); returns the commit sha. */
  async commitFiles(repo: string, branch: string, files: { path: string; content: string }[], message: string): Promise<string> {
    const head = await this.getRefSha(repo, `heads/${branch}`);
    const base = head ? String((await this.get(`${this.r(repo)}/git/commits/${head}`)).tree.sha) : undefined;
    const tree = await this.send("POST", `${this.r(repo)}/git/trees`, { ...(base ? { base_tree: base } : {}), tree: files.map((f) => ({ path: f.path, mode: "100644", type: "blob", content: f.content })) });
    const commit = await this.send("POST", `${this.r(repo)}/git/commits`, { message, tree: tree.sha, parents: head ? [head] : [] });
    if (head) await this.send("PATCH", `${this.r(repo)}/git/refs/heads/${enc(branch)}`, { sha: commit.sha });
    else await this.createRef(repo, `heads/${branch}`, String(commit.sha));
    return String(commit.sha);
  }
  /** The Pages site of the repo: its address, or null when Pages is off. */
  getPages(repo: string) {
    return this.nullOn404(async () => ({ url: String((await this.get(`${this.r(repo)}/pages`)).html_url) }));
  }
  async enablePages(repo: string, branch: string) {
    return { url: String((await this.send("POST", `${this.r(repo)}/pages`, { source: { branch, path: "/" } })).html_url) };
  }
  async listCommits(repo: string, ref: string, max: number): Promise<CommitInfo[]> {
    return (await this.upTo(`${this.r(repo)}/commits`, { sha: ref }, max)).map((c) => ({
      sha: c.sha,
      date: c.commit.author?.date ?? c.commit.committer?.date ?? "",
      author_login: c.author?.login ?? null,
      author_key: c.author?.login ?? emailKey(c.commit.author?.email ?? c.sha),
      parents: c.parents.length,
    }));
  }

  async listInstallations(): Promise<Installation[]> {
    const keys = ["id", "app_slug", "app_id", "repository_selection", "permissions", "events", "created_at", "updated_at"];
    return (await this.http.list(`${this.o}/installations`, {}, "installations")).map((i) => ({ ...pick(i, keys), suspended_at: i.suspended_at ?? null }));
  }
  getApp(slug: string): Promise<AppInfo | null> {
    return this.nullOn404(async () => {
      const d = await this.get(`/apps/${enc(slug)}`);
      return {
        slug: d.slug ?? slug,
        name: d.name,
        owner_login: d.owner?.login ?? null,
        owner_type: d.owner?.type ?? null,
        html_url: d.html_url,
        permissions: d.permissions,
        events: d.events,
      };
    });
  }
}
