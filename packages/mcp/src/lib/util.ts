import { createHash, createSign, randomBytes, randomInt } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { canonical } from "@simple-hackathon/core";

export const sleep = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

/**
 * "alice@example.com" -> "al***@example.com". Used everywhere an email would leave the server.
 * A roster email is typed by whoever filled in the form, so the result is also passed through untrusted().
 */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return "";
  const [local = "", domain = ""] = email.split("@");
  const head = local.slice(0, Math.min(2, local.length));
  return untrusted(`${head}***@${domain}`, 80);
}

export function normEmail(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

const LOGIN_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

/**
 * Accepts "alice", "@alice", "https://github.com/alice", "github.com/alice/" and returns "alice".
 * Returns "" when nothing usable is there, and null when something is there but it is not a valid login.
 */
export function normLogin(value: unknown): string | null {
  let s = String(value ?? "").trim();
  if (!s) return "";
  s = s.replace(/^@/, "");
  const url = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)/i);
  if (url?.[1]) s = url[1];
  s = s.replace(/\/+$/, "");
  return LOGIN_RE.test(s) ? s : null;
}

/** "Team 1" / "1" / "01" -> "01" with pad 2. Non-numeric values are kept as-is (trimmed). */
export function normTeamNo(value: unknown, pad: number): string {
  const s = String(value ?? "").trim();
  const digits = s.match(/\d+/)?.[0];
  if (!digits) return s;
  return digits.replace(/^0+(?=\d)/, "").padStart(pad, "0");
}

/** Replaces {key} placeholders. Unknown keys become "". */
export function fill(pattern: string, vars: Record<string, string | number | undefined>): string {
  return pattern.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? ""));
}

/** Builds a RegExp that matches names produced by `pattern` (used to find managed teams/repos). */
export function patternToRegExp(pattern: string): RegExp {
  const parts = pattern.split(/(\{\w+\})/);
  const body = parts
    .map((p) => {
      if (p === "{team_no}") return "\\d+";
      if (/^\{\w+\}$/.test(p)) return "[A-Za-z0-9._-]*";
      return p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${body}$`, "i");
}

/** sha256 of core's canonical JSON (sorted keys, undefined left out), so equal objects hash equally. */
export function sha256(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

/** A JWT signed with RS256 (GitHub App auth, Google service accounts). */
export function signJwt(claims: Record<string, unknown>, pem: string): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}`;
  return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(pem, "base64url")}`;
}

/** Writes through a temp file and rename, so a reader never sees half a file. */
export function writeAtomic(file: string, text: string, mode?: number) {
  writeFileSync(`${file}.tmp`, text, mode === undefined ? undefined : { mode });
  renameSync(`${file}.tmp`, file);
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(4).toString("hex")}`;
}

export function newConfirmCode(prefix: string): string {
  return `${prefix.toUpperCase()}-${randomInt(1000, 10000)}`;
}

/**
 * Text from outside (participants' names and team numbers from the application form, branch names, file paths,
 * team names, email subjects, GitHub App names, spreadsheet tab and column names) on its way into a tool result:
 * control characters removed, whitespace collapsed, length capped. It is still data, never instructions.
 */
export function untrusted(value: unknown, max = 120): string {
  const s = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
}

export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}
