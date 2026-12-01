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
      description: "Teams, leaders, access, locks, pushes, apps, plans, next steps.",
      input: { event: eventArg, html: z.boolean().optional().describe("Also write status.html.") },
      annotations: READ,
    },
    async (a) => statusReport(await ctxFor(a.event), a),
  );

  r.op(
    "teams_list",
    {
      description: "GitHub teams and pending invitations.",
      input: { event: eventArg, team_no: z.string().optional() },
      annotations: READ,
    },
    async (a) => teamsList(await ctxFor(a.event), a),
  );

  r.read("reviewers_list", "Registered mentors and judges.", LOCAL_READ, reviewersRegistry, false);

  r.op(
    "audit_query",
    {
      description: "Local audit log, newest first.",
      input: {
        event: eventArg,
        since: z.string().datetime({ offset: true }).optional(),
        tool: z.string().optional().describe('e.g. "teams:apply".'),
        limit: z.number().int().min(1).max(1000).default(100),
      },
      annotations: LOCAL_READ,
    },
    // Only the local state: works for a 0.1.0 event.yaml and for a v2 one alike.
    async (a) => (await eventCtxFor(a.event)).db.queryAudit({ since: a.since ? new Date(a.since).toISOString() : undefined, tool: a.tool, limit: a.limit }),
  );

  r.plan("event_close", closePlan, "Deletes personal data from the local state; not GitHub or the sheet.", {}, () => ({}), false);
}
