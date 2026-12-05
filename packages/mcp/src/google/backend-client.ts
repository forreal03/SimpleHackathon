// The MCP side of the generic backend's requests (packages/backend/CLAUDE.md "요청 형식"): the anonymous health check
// (PROV-4, BE-7), the connection code exchange (SET-6) and signed operator requests (BE-5). A web app answers at
// /exec with a 302 to script.googleusercontent.com; redirects are followed by hand so that a redirect to the Google
// sign-in page is seen as "access is not Anyone" instead of being fetched.
import { createHmac, randomBytes } from "node:crypto";
import { sleep, UserError } from "../lib/util.js";

/** A deployed web app address: script.google.com, optionally under a Workspace domain (U5), ending in /exec. */
export const WEB_APP_URL = /^https:\/\/script\.google\.com\/(?:a\/macros\/[A-Za-z0-9.-]+|macros)\/s\/([A-Za-z0-9_-]{20,})\/exec$/;
const ECHO_HOSTS = new Set(["script.googleusercontent.com", "script.google.com"]);
const TIMEOUT_MS = 30_000;

export interface Health {
  ok: boolean;
  kit: string;
  backend: number;
  schema: number;
  modules: string[];
  script_id: string;
  config_revision: number | string | null;
  missing_scopes: string[];
  secrets: { operator_keys: boolean };
  setup: boolean;
  sha256: Record<string, string | null>;
  config_error: string | null;
}

/** What the address answered: the backend's JSON, the "Authorization needed" page, a sign-in redirect, or other. */
export type Reply = { kind: "json"; data: Record<string, unknown> } | { kind: "unauthorized" } | { kind: "login" } | { kind: "other"; status: number; excerpt: string };

/**
 * Before the deployer approves the scopes, the web app address itself answers HTTP 403 with an HTML page whose words
 * follow where the request comes from (2026-12-06, SPEC 8.4 step 5), so the status decides. The words are kept for
 * the "Authorization needed" page older reports describe.
 */
const UNAUTHORIZED = /Authorization needed|Authorisation needed|권한 필요|requires authorization/i;
const isLogin = (u: URL) => u.hostname === "accounts.google.com" || /\/ServiceLogin|\/signin\//.test(u.pathname);

async function request(url: string, init: { method: "GET" | "POST"; body?: string }): Promise<Reply> {
  let target = new URL(url);
  let method = init.method;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(target, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(method === "POST" ? { body: init.body, headers: { "content-type": "text/plain;charset=utf-8" } } : {}),
    });
    if (res.status >= 300 && res.status < 400) {
      const next = new URL(res.headers.get("location") ?? "", target);
      if (isLogin(next)) return { kind: "login" };
      // Only the web app's own result page: never follow a redirect anywhere else.
      if (!ECHO_HOSTS.has(next.hostname) && next.origin !== target.origin) return { kind: "other", status: res.status, excerpt: `redirect to ${next.hostname}` };
      target = next;
      method = "GET";
      continue;
    }
    const text = await res.text();
    try {
      const data = JSON.parse(text) as unknown;
      if (data && typeof data === "object" && !Array.isArray(data)) return { kind: "json", data: data as Record<string, unknown> };
    } catch {
      // not JSON: one of the pages below
    }
    if ((res.status === 403 && target.hostname === "script.google.com") || UNAUTHORIZED.test(text)) return { kind: "unauthorized" };
    return { kind: "other", status: res.status, excerpt: text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) };
  }
  return { kind: "other", status: 0, excerpt: "too many redirects" };
}

export async function health(url: string): Promise<Reply> {
  return request(url, { method: "GET" });
}

/** After a deployment moves to a new version, old and new answer in turn for about two minutes (SPEC 8.5). */
export const SWITCH_MS = 150_000;
const RETRY_MS = 10_000;

/**
 * Health, asked again every 10 seconds while the JSON is not `fresh` and the deployment changed less than SWITCH_MS
 * ago (and before `until`). `switching`: the old version still answered at the end, inside that time.
 */
export async function healthAfter(url: string, fresh: (h: Record<string, unknown>) => boolean, changedAt?: string, opts: { until?: number; wait?: (ms: number) => Promise<void> } = {}) {
  const end = Date.parse(changedAt ?? "") + SWITCH_MS || 0;
  for (let tries = 1; ; tries++) {
    const reply = await health(url);
    const stale = reply.kind === "json" && !fresh(reply.data);
    const now = Date.now();
    if (!stale || tries > SWITCH_MS / RETRY_MS || now + RETRY_MS > Math.min(end, opts.until ?? Infinity)) return { reply, stale, switching: stale && now < end };
    await (opts.wait ?? sleep)(RETRY_MS);
  }
}

/** The reply's JSON when the backend answered { ok: true }, else a UserError with its code and message. */
function okJson(reply: Reply, what: string): Record<string, unknown> {
  if (reply.kind === "unauthorized") throw new UserError(`${what}: the backend is not approved yet. Run the sheet menu SimpleHackathon › 연결 and allow access.`);
  if (reply.kind === "login") throw new UserError(`${what}: the web app asks for a Google sign-in, so its access is not "Anyone". Redeploy it with access Anyone.`);
  if (reply.kind === "other") throw new UserError(`${what}: the backend did not answer with JSON (HTTP ${reply.status}: ${reply.excerpt}).`);
  if (reply.data.ok !== true) throw new UserError(`${what}: ${String(reply.data.error ?? "error")} — ${String(reply.data.message ?? "")}`);
  return reply.data;
}

/** Exchanges a connection code for an operator key. The key is in the result once and must go to the keychain. */
export async function exchangeCode(url: string, code: string) {
  const data = okJson(await request(url, { method: "POST", body: JSON.stringify({ action: "connect", code }) }), "Connection code");
  const { operator, key, script_id, sheet_id, kit } = data as Record<string, string>;
  if (!/^op-[a-f0-9]{8}$/.test(operator ?? "") || typeof key !== "string" || key.length < 20) throw new UserError("Connection code: the backend's answer has no operator key.");
  return { operator: operator!, key, script_id: String(script_id), sheet_id: String(sheet_id), kit: String(kit) };
}

/** A signed operator request (BE-5): HMAC-SHA256 over operator, ms timestamp, nonce and body, base64url. */
export async function operatorRequest(url: string, op: { operator: string; key: string }, body: { type: string } & Record<string, unknown>) {
  const r = { action: "op", operator: op.operator, ts: Date.now(), nonce: randomBytes(18).toString("base64url"), body: JSON.stringify(body) };
  const sig = createHmac("sha256", op.key).update([r.operator, r.ts, r.nonce, r.body].join("\n")).digest("base64url");
  return okJson(await request(url, { method: "POST", body: JSON.stringify({ ...r, sig }) }), `Backend request ${body.type}`);
}
