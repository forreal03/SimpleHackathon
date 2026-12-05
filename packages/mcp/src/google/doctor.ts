// doctor section backend (SPEC 8.5, 12.1, BE-7, BE-8, U7): the event's backend as it answers now. Anonymous health
// (kit, revision, missing scopes, setup, self test), the deployed code's sha256 against this kit's release values,
// whether this operator's key still signs requests, and approvals that are missing or were withdrawn.
import { UserError } from "../lib/util.js";
import { healthAfter, operatorRequest } from "./backend-client.js";
import { operatorKey, readBinding } from "./binding.js";
import type { KitCode } from "./deploy.js";

/** Each file's sha256 in the health reply against `code` (BE-8). */
const shaOf = (h: Record<string, unknown>, code: KitCode) =>
  Object.fromEntries(Object.entries((h.sha256 ?? {}) as Record<string, string | null>).map(([f, v]) => [f, v === code.files_sha256[f] ? "match" : v ? "differs" : "missing"]));
/** Whether the backend answering runs exactly `code`: its kit and every file the health reply lists. */
export const runsCode = (h: Record<string, unknown>, code: KitCode) => {
  const sha = Object.values(shaOf(h, code));
  return h.kit === code.kit && sha.length > 0 && sha.every((v) => v === "match");
};
const SWITCHING = "The deployment moved to a new version less than 2 minutes ago and the old one still answers some requests (SPEC 8.5); run doctor section backend again in a minute.";

export async function backendCheck(event: string, op: string, kit: KitCode | (() => KitCode), wait?: (ms: number) => Promise<void>) {
  const b = readBinding(event);
  if (!b) return { bound: false, next: ["The event has no backend yet: google_preflight, then backend_plan action create (or the Tier 0 steps)."] };
  const problems: string[] = [];
  const next: string[] = [];
  const key = operatorKey(event, op);
  if (!b.web_app_url) {
    return { bound: true, provisioning_mode: b.provisioning_mode ?? null, web_app_url: false, next: ["No web app address yet: finish backend_plan with plan_apply, or give the address in setup_wizard action google."] };
  }
  let code: KitCode | null = null;
  try {
    code = typeof kit === "function" ? kit() : kit;
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    problems.push(e.message);
  }
  // Right after this kit's code was deployed, the old version may still answer for a while: ask again (SPEC 8.5).
  const ours = !!code && b.versions?.find((v) => v.number === b.deployed_version)?.code_sha256 === code.sha256;
  const { reply, switching } = await healthAfter(b.web_app_url, (h) => !ours || runsCode(h, code!), ours ? b.deployed_at : undefined, { wait }).catch((e: Error) => ({
    reply: { kind: "other" as const, status: 0, excerpt: e.message },
    switching: false,
  }));
  const out: Record<string, unknown> = { bound: true, provisioning_mode: b.provisioning_mode ?? null, web_app_url: true, versions: b.versions?.length ?? 0, deployed_version: b.deployed_version ?? null };
  if (reply.kind === "unauthorized") {
    out.health = "approval_needed";
    // U7: a backend that was connected before and asks again was asked to re-approve (about every 7 days, or more scopes).
    problems.push(b.operators && Object.keys(b.operators).length ? "The backend asks for approval again (re-approval reported about every 7 days, U7, or its scopes grew)." : "The backend is not approved yet.");
    next.push("In the sheet run SimpleHackathon › 연결 and allow access.");
  } else if (reply.kind === "login") {
    out.health = "sign_in_required";
    problems.push('The web app asks for a Google sign-in: its access is not "Anyone" (U3).');
    next.push("In the Apps Script editor set Deploy › Manage deployments › Who has access to Anyone.");
  } else if (reply.kind === "other") {
    out.health = "unreachable";
    problems.push(`The web app did not answer with health JSON (${reply.excerpt}).`);
  } else {
    const h = reply.data as Record<string, unknown> & { missing_scopes?: string[] };
    const sha = code ? shaOf(h, code) : {};
    out.health = {
      ok: h.ok === true,
      kit: h.kit,
      script_id_matches: h.script_id === b.script_id,
      config_revision: h.config_revision ?? null,
      missing_scopes: h.missing_scopes ?? [],
      setup: h.setup === true,
      operator_keys: (h.secrets as { operator_keys?: boolean } | undefined)?.operator_keys === true,
      self_test: (h.self_test as { ok?: boolean } | undefined)?.ok === true,
      config_error: h.config_error ?? null,
    };
    out.sha256 = { kit: code?.kit ?? null, files: sha, match: Object.keys(sha).length > 0 && Object.values(sha).every((v) => v === "match") };
    if (h.script_id !== b.script_id) problems.push("The web app's script id is not the one in binding.json: the address points at another backend.");
    if (switching) {
      out.switching = true;
      next.push(SWITCHING);
    } else if (code && h.kit !== code.kit) problems.push(`The backend runs kit ${String(h.kit)}, this server is ${code.kit}: backend_plan action upgrade.`);
    else if (code && !(out.sha256 as { match: boolean }).match) problems.push("The deployed code's sha256 differs from this kit's release values (BE-8): backend_plan action upgrade puts the released code back.");
    if (h.missing_scopes?.length) problems.push(`Scopes not granted: ${h.missing_scopes.join(", ")}. In the sheet run SimpleHackathon › 연결 and allow all of them.`);
    if (h.setup !== true) next.push("The sheet's tabs are not set up: run SimpleHackathon › 연결 in the sheet.");
    if (h.ok !== true && h.config_error && h.config_error !== "not_set_up") problems.push(`The backend cannot read its _config tab (${String(h.config_error)}).`);
  }
  if (!key) next.push(`This operator has no key for the event: run SimpleHackathon › 연결 (or 운영자 추가), then setup_wizard action google.`);
  else if (reply.kind === "json") {
    out.operator_request = await operatorRequest(b.web_app_url, key, { type: "config_get" }).then(
      () => "ok",
      (e: Error) => `refused: ${e.message}`,
    );
    if (out.operator_request !== "ok") problems.push("This operator's key no longer signs requests (revoked in the sheet menu?): connect again with a new code.");
  }
  return { ...out, operator_key: key?.from ?? null, problems, next: next.length || problems.length ? next : ["The backend is healthy."] };
}
