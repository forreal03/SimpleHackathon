import { readFileSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { CLIENT_CAPABILITIES_META_KEY, McpServer, inputRequired, inputResponse, type ClientCapabilities, type RegisteredTool, type ServerContext } from "@modelcontextprotocol/server";
import { addonEnabled } from "@simple-hackathon/core";
import { z } from "zod";
import { errorMessage } from "./github/api.js";
import { eventIds } from "./config/load.js";
import { loadV2Event } from "./event/source.js";
import { UserError } from "./lib/util.js";
import { ApprovalNeeded, type Approval, type Approver } from "./plans/engine.js";
import { registerResources } from "./event/resources.js";
import { OpenNeeded, Registry, type Opener } from "./tools/common.js";
import { INSTRUCTIONS } from "./text.js";
import { registerSetup } from "./tools/setup.js";
import { registerStatus } from "./tools/status.js";
import { registerEvent } from "./tools/event.js";
import { registerGithub } from "./tools/github.js";
import { registerApps } from "./tools/apps.js";
import { registerGoogle } from "./google/tools.js";

/**
 * The version the server reports, read from package.json so that it cannot drift from the published one.
 * The file sits one level up from both src/server.ts and the bundle dist/index.js.
 */
export const VERSION: string = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  } catch {
    return "0.0.0-unknown"; // no package.json next to the code; scripts/smoke.mjs fails on this
  }
})();

/**
 * The tool surface (SPEC 12.4): each tool groups 0.2.0 operations, picked by `action` (plans and setup) or
 * `section` (reads). The member without a key is what the tool does when the selector is omitted.
 */
const SURFACE: { name: string; title: string; summary: string; selector?: "action" | "section"; members: [old: string, key?: string][] }[] = [
  { name: "setup_status", title: "Setup status", summary: "", members: [["setup_status"]] },
  {
    name: "setup_wizard",
    title: "Set up",
    summary: "Event folder, GitHub App, Google connection, mode, roster place.",
    selector: "action",
    members: [["event_init", "init"], ["github_app", "github"], ["google_wizard", "google"], ["mode_set", "mode"], ["roster_source_set", "roster_source"]],
  },
  { name: "doctor", title: "Check the setup", summary: "Org and App, roster sheet, Google backend, or config drift.", selector: "section", members: [["org_check"], ["roster_sources", "roster"], ["backend_check", "backend"], ["drift_check", "drift"]] },
  { name: "status", title: "Event status", summary: "Where the event stands, or one section.", selector: "section", members: [["status_report"], ["teams_list", "teams"], ["reviewers_list", "github"], ["audit_query", "audit"]] },
  { name: "event_get", title: "Show the event config", summary: "The v2 config, or the GitHub schedule.", selector: "section", members: [["event_get"], ["schedule_get", "schedule"]] },
  { name: "google_preflight", title: "Check Google setup", summary: "", members: [["google_preflight"]] },
  { name: "event_init_plan", title: "Plan a new event", summary: "", members: [["event_init_plan"]] },
  { name: "event_plan", title: "Plan a config change", summary: "Plans a config revision, or sets the GitHub schedule.", selector: "action", members: [["event_plan"], ["schedule_set", "schedule"]] },
  { name: "decisions_plan", title: "Plan decisions from a document", summary: "", members: [["decisions_plan"]] },
  { name: "notice_plan", title: "Plan notices", summary: "", members: [["notice_plan"]] },
  { name: "participants_plan", title: "Participants", summary: "GitHub usernames, or selection status.", selector: "action", members: [["github_handles_check"], ["participants_status", "status"]] },
  { name: "teams_plan", title: "Plan teams", summary: "GitHub teams from the roster.", selector: "action", members: [["teams_plan"], ["roster_sync", "roster_sync"], ["team_move_member", "move_member"]] },
  {
    name: "repos_plan",
    title: "Plan repositories",
    summary: "Team repos, org settings, locks, visibility, mentor/judge access.",
    selector: "action",
    members: [["repos_plan"], ["org_settings_plan", "org_settings"], ["repos_freeze", "freeze"], ["repos_visibility_plan", "visibility"], ["reviewers_plan", "reviewers"], ["reviewer_set", "reviewer_set"], ["reviewer_remove", "reviewer_remove"]],
  },
  { name: "repo_activity", title: "Repository activity", summary: "Commit and push activity around the start and the deadline.", members: [["repos_activity"]] },
  { name: "apps_review_plan", title: "Review GitHub Apps", summary: "Third-party GitHub Apps.", selector: "action", members: [["apps_list", "list"], ["app_review", "review"], ["app_decide", "decide"], ["apps_drift", "drift"], ["app_requests_ingest", "ingest"]] },
  { name: "backend_plan", title: "Plan the Google backend", summary: "", members: [["backend_plan"]] },
  { name: "privacy_plan", title: "Delete personal data", summary: "Plans deleting personal data from the event's local state.", members: [["event_close"]] },
  { name: "plan_apply", title: "Apply a plan", summary: "", members: [["plan_apply"]] },
];

/** Add-on tools (ADD-6): registered only while some event of the work folder turns the add-on on. */
export const ADDON_TOOLS: Record<string, string> = { repo_activity: "integrity_check", apps_review_plan: "apps_review" };

/** Add-ons any event of the work folder turns on. An event that does not load turns nothing on. */
export function addonsInUse(): Set<string> {
  const on = new Set<string>();
  for (const id of eventIds()) {
    try {
      const config = loadV2Event(id).config;
      if (config) for (const addon of Object.values(ADDON_TOOLS)) if (addonEnabled(config, addon)) on.add(addon);
    } catch {
      // a broken event.yaml shows in setup_status and event_get, not here
    }
  }
  return on;
}

/** Operations new since 0.3.0: they had no 0.2.0 tool name. */
const NEW_OPS = new Set(["github_app", "mode_set", "google_wizard", "backend_check", "drift_check", "event_init_plan", "notice_plan", "participants_status"]);

/** 0.2.0 tool name → the tool and selector that replace it (SPEC 12.4). Apply tools all became plan_apply. */
export const OLD_TOOL_NAMES: Record<string, { tool: string; action?: string; section?: string }> = Object.fromEntries([
  ...SURFACE.flatMap((t) => t.members.filter(([old]) => old !== t.name && !NEW_OPS.has(old)).map(([old, key]) => [old, { tool: t.name, ...(key && t.selector ? { [t.selector]: key } : {}) }])),
  ...["org_settings_apply", "teams_apply", "repos_apply", "repos_visibility_apply", "reviewers_apply"].map((old) => [old, { tool: "plan_apply" }]),
]);

const text = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const failure = (err: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: err instanceof UserError ? err.message : `Unexpected error: ${errorMessage(err)}` }],
});

/** Asks clients that support it to prompt a person every time this tool runs (SPEC 12.2, MCP-3). */
const NEEDS_PERSON = { "anthropic/requiresUserInteraction": true } as const;
const APPROVAL_SCHEMA = {
  type: "object" as const,
  properties: { approve: { type: "boolean" as const, title: "적용 승인", description: "위 변경을 지금 적용하려면 켜세요." } },
  required: ["approve"],
};

/** requestState carries a MAC of the prompt the person saw, so an answer only counts for that exact prompt. */
const STATE_KEY = randomBytes(32);
const promptMac = (message: string) => createHmac("sha256", STATE_KEY).update(message).digest("base64url");

/**
 * The approval prompt as an input_required result (protocol 2026-07-28). The client shows the form and calls
 * the tool again with the answer; for 2025 clients the SDK sends a server-to-client elicitation and re-enters.
 */
function askPerson(message: string) {
  return inputRequired({ inputRequests: { approve: inputRequired.elicit({ mode: "form", message, requestedSchema: APPROVAL_SCHEMA }) }, requestState: promptMac(message) });
}

/** Whether the client can show a form: declared per request (2026) or at initialize (2025). A bare elicitation is form. */
function canElicit(server: McpServer, ctx: ServerContext): boolean {
  const declared = (ctx.mcpReq.envelope as Record<string, ClientCapabilities | undefined> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities();
  const e = declared?.elicitation as { form?: object; url?: object } | undefined;
  return !!e && (!!e.form || !e.url);
}

/**
 * The server's own approval prompt (form elicitation), or undefined when the client cannot show one. The first
 * call has no answer yet and throws ApprovalNeeded, which becomes input_required; the call that comes back
 * with the answer recomputes the plan and only accepts it when the prompt is the one the person answered.
 */
function approverFor(server: McpServer, ctx: ServerContext): Approver | undefined {
  if (!canElicit(server, ctx)) return undefined;
  return {
    async ask(message: string): Promise<Approval> {
      const answer = inputResponse(ctx.mcpReq.inputResponses, "approve");
      const state = (ctx.mcpReq as { requestState?: () => unknown }).requestState?.();
      if (answer.kind !== "elicit" || state !== promptMac(message)) throw new ApprovalNeeded(message);
      if (answer.action === "accept") return answer.content?.approve === true ? "approved" : "declined";
      return answer.action === "decline" ? "declined" : "cancelled";
    },
  };
}

/** Whether the client can open a URL for the person (URL-mode elicitation), declared like canElicit. */
function canOpenUrl(server: McpServer, ctx: ServerContext): boolean {
  const declared = (ctx.mcpReq.envelope as Record<string, ClientCapabilities | undefined> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities();
  return !!(declared?.elicitation as { url?: object } | undefined)?.url;
}

/**
 * Opens a wizard page through the client (SPEC 9.4). Like the approver, the first call throws OpenNeeded (it becomes
 * input_required with a URL-mode elicitation) and the call that comes back with the answer reads it, only for that URL.
 */
function openerFor(server: McpServer, ctx: ServerContext): Opener | undefined {
  if (!canOpenUrl(server, ctx)) return undefined;
  const answer = inputResponse(ctx.mcpReq.inputResponses, "open");
  return {
    answering: answer.kind === "elicit",
    async open(url: string, message: string) {
      const state = (ctx.mcpReq as { requestState?: () => unknown }).requestState?.();
      if (answer.kind !== "elicit" || state !== promptMac(url)) throw new OpenNeeded(url, message);
      return answer.action === "accept" ? "accepted" : answer.action === "decline" ? "declined" : "cancelled";
    },
  };
}

/**
 * An operation's argument as the tool's shared input takes it, without a default (SPEC 12.4): the SDK would fill the
 * default into every call and the jobs without that argument would refuse it. The chosen job's own input fills it.
 */
function sharedArg(schema: z.ZodType, everywhere: boolean): z.ZodType {
  if (!(schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault)) return everywhere ? schema : schema.optional();
  const bare = (schema.unwrap() as z.ZodType).optional();
  return schema.description ? bare.describe(schema.description) : bare;
}

/**
 * Registers the SPEC 12.4 tools. Each call is checked against the chosen operation's own input, which also fills its
 * defaults. After every call the add-on tools are shown or hidden to match the work folder; the SDK then sends
 * notifications/tools/list_changed.
 */
function registerSurface(server: McpServer, reg: Registry) {
  const tools = new Map<string, RegisteredTool>();
  const sync = () => {
    const on = addonsInUse();
    for (const [name, addon] of Object.entries(ADDON_TOOLS)) {
      const tool = tools.get(name)!;
      if (on.has(addon) !== tool.enabled) (on.has(addon) ? tool.enable() : tool.disable());
    }
  };
  for (const t of SURFACE) {
    const members = t.members.map(([old, key]) => ({ key, op: reg.ops.get(old)! }));
    const shape: Record<string, z.ZodType> = {};
    for (const { op } of members) {
      for (const [field, schema] of Object.entries(op.input)) {
        if (!Object.hasOwn(shape, field)) shape[field] = sharedArg(schema as z.ZodType, members.every((m) => Object.hasOwn(m.op.input, field)));
      }
    }
    const keys = members.flatMap((m) => (m.key ? [m.key] : []));
    if (t.selector) {
      const fallback = members.find((m) => !m.key);
      const selector = z.enum(keys as [string, ...string[]]).optional();
      shape[t.selector] = fallback ? selector : selector.describe(`Default ${keys[0]}.`);
    }
    const describeMember = (m: (typeof members)[number]) => `- ${m.key ? `${t.selector} ${m.key}` : "default"}: ${m.op.description}`;
    const description = members.length === 1 ? members[0]!.op.description : `${t.summary}\n${members.map(describeMember).join("\n")}`;
    const all = members.map((m) => m.op.annotations);
    const annotations = all.every((a) => a.readOnlyHint)
      ? { readOnlyHint: true, openWorldHint: all.some((a) => a.openWorldHint) }
      : { readOnlyHint: false, destructiveHint: all.some((a) => a.destructiveHint), idempotentHint: all.every((a) => a.readOnlyHint || a.idempotentHint), openWorldHint: all.some((a) => a.openWorldHint) };
    const needsPerson = members.some((m) => m.op.needsPerson);
    const tool = server.registerTool(t.name, { title: t.title, description, inputSchema: shape, annotations, ...(needsPerson ? { _meta: NEEDS_PERSON } : {}) }, async (raw: Record<string, unknown>, ctx: ServerContext) => {
      try {
        const { [t.selector ?? ""]: chosen, ...args } = raw ?? {};
        const member = chosen === undefined ? (members.find((m) => !m.key) ?? members[0]!) : members.find((m) => m.key === chosen);
        if (!member) throw new UserError(`Unknown ${t.selector} "${String(chosen)}". Use one of: ${keys.join(", ")}.`);
        const stray = Object.keys(args).filter((f) => !Object.hasOwn(member.op.input, f) && args[f] !== undefined);
        if (stray.length) throw new UserError(`${stray.join(", ")} ${stray.length > 1 ? "do" : "does"} not apply to ${member.key ? `${t.selector} ${member.key}` : `${t.name} without ${t.selector}`}.`);
        const approver = approverFor(server, ctx);
        const opener = openerFor(server, ctx);
        return text(await member.op.run(z.object(member.op.input).parse(args), { ...(approver ? { approver } : {}), ...(opener ? { opener } : {}) }));
      } catch (err) {
        if (err instanceof ApprovalNeeded) return askPerson(err.message);
        if (err instanceof OpenNeeded) return inputRequired({ inputRequests: { open: inputRequired.elicitUrl({ message: err.prompt, url: err.url }) }, requestState: promptMac(err.url) });
        if (!(err instanceof UserError)) console.error(`[simple-hackathon-ops] ${t.name} failed:`, err);
        return failure(err);
      } finally {
        sync();
      }
    });
    tools.set(t.name, tool);
  }
  sync();
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "simple-hackathon-ops", version: VERSION }, { instructions: INSTRUCTIONS });
  registerResources(server);
  const reg = new Registry();
  for (const register of [registerSetup, registerStatus, registerEvent, registerGithub, registerApps, registerGoogle]) register(reg);
  registerSurface(server, reg);
  return server;
}
