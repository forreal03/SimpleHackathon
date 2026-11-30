// status (SPEC 12.4): one page of the event, or a section of it; and privacy_plan.
import { z } from "zod";
import { teamsList } from "../ops/read.js";
import { statusReport } from "../ops/status.js";
import { reviewersRegistry } from "../plans/reviewers.js";
import { closePlan } from "../plans/close.js";
import { ctxFor, eventArg, eventCtxFor, LOCAL_READ, READ, type Registry } from "./common.js";

export function registerStatus(r: Registry) {
  r.op(
    "status_report",
    {
      description: "Teams, leaders, repo access, locks, pushes, phases, apps, plans, to-dos.",
      input: { event: eventArg, html: z.boolean().optional().describe("Also write <event folder>/status.html (static, no scripts).") },
      annotations: READ,
    },
    async (a) => statusReport(await ctxFor(a.event), a),
  );

  r.op(
    "teams_list",
    {
      description: "GitHub teams and pending invitations.",
      input: { event: eventArg, team_no: z.string().optional().describe("Only teams whose name contains this.") },
      annotations: READ,
    },
    async (a) => teamsList(await ctxFor(a.event), a),
  );

  r.op(
    "reviewers_list",
    { description: "Registered mentors and judges.", input: { event: eventArg }, annotations: LOCAL_READ },
    async (a) => reviewersRegistry(await ctxFor(a.event, false)),
  );

  r.op(
    "audit_query",
    {
      description: "Local audit log, newest first.",
      input: {
        event: eventArg,
        since: z.string().datetime({ offset: true }).optional(),
        tool: z.string().optional().describe('e.g. "teams:apply", "app_decide" (records keep the 0.2.0 operation names).'),
        limit: z.number().int().min(1).max(1000).default(100),
      },
      annotations: LOCAL_READ,
    },
    // Only the local state: works for a 0.1.0 event.yaml and for a v2 one alike.
    async (a) => (await eventCtxFor(a.event)).db.queryAudit({ since: a.since ? new Date(a.since).toISOString() : undefined, tool: a.tool, limit: a.limit }),
  );

  r.plan("event_close", closePlan, "Deletes personal data from the local state (plans, audit details, requester names). Not GitHub or the sheet.", {}, () => ({}), false);
}
