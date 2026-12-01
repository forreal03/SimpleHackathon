// The GitHub data the tools use, and the GitHub API type: the fetch client of client.ts (tests use a fake).
import type { FetchGh } from "./client.js";

export type RepoPermission = "pull" | "triage" | "push" | "maintain" | "admin";

export interface OrgInfo {
  id: number;
  login: string;
  default_repository_permission?: string | null;
  members_can_create_repositories?: boolean | null;
  members_can_create_public_repositories?: boolean | null;
  two_factor_requirement_enabled?: boolean | null;
  members_can_fork_private_repositories?: boolean | null;
  plan?: string | null;
}

/** Org settings this server can change through the API. 2FA enforcement is not one of them (UI only). */
export interface OrgSettingsPatch {
  members_can_create_repositories?: boolean;
  default_repository_permission?: "none" | "read" | "write" | "admin";
  members_can_fork_private_repositories?: boolean;
}

export interface TeamInfo {
  id: number;
  slug: string;
  name: string;
}

export interface Invitation {
  id: number;
  login: string | null;
  email: string | null;
  /** Repo invitations only: the permission offered, normalised to pull/push/... */
  permission?: string | null;
}

export interface Principal {
  /** Team slug or user login. */
  id: string;
  name: string;
  permission: string;
}

export interface ActivityEvent {
  type: string;
  timestamp: string;
  actor: string | null;
  ref: string;
}

export interface RepoInfo {
  name: string;
  full_name: string;
  html_url: string;
  private: boolean;
  visibility: string;
  archived: boolean;
  default_branch: string;
}

export interface CommitInfo {
  sha: string;
  date: string;
  author_login: string | null;
  author_key: string;
  parents: number;
}

export interface Installation {
  id: number;
  app_slug: string;
  app_id: number;
  repository_selection: "all" | "selected";
  permissions: Record<string, string>;
  events: string[];
  created_at: string;
  updated_at: string;
  suspended_at: string | null;
}

export interface AppInfo {
  slug: string;
  name: string;
  owner_login: string | null;
  owner_type: string | null;
  html_url: string;
  permissions: Record<string, string>;
  events: string[];
}

/** Everything the server does on GitHub: the public members of the fetch client (tests use an in-memory fake). */
export type GhApi = Pick<FetchGh, keyof FetchGh>;

export function isStatus(err: unknown, ...codes: number[]): boolean {
  const status = (err as { status?: number })?.status;
  return typeof status === "number" && codes.includes(status);
}

export function errorMessage(err: unknown): string {
  const e = err as { status?: number; message?: string; response?: { data?: { message?: string } } };
  const detail = e.response?.data?.message ?? e.message ?? String(err);
  return e.status ? `HTTP ${e.status}: ${detail}` : detail;
}
