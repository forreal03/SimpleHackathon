// backend_plan, doctor section backend (SPEC 12.1, M3 step I) and participants_plan action status (APP-5, M3 K).
// plan_apply applies their plans (tools/event.ts).
import { z } from "zod";
import { VERSION } from "../server.js";
import { createPlan } from "../plans/engine.js";
import { UserError } from "../lib/util.js";
import { backendPlan, tier0Guide } from "../plans/backend.js";
import { eventArg, eventCtxFor, operator, READ, PLAN, type Registry } from "../tools/common.js";
import { kitCode } from "./deploy.js";
import { backendCheck } from "./doctor.js";
import { hide, statusPlan } from "./roster.js";

export function registerGoogle(r: Registry) {
  r.op(
    "participants_status",
    {
      description: "Selection status of applicants on the event sheet; they see it on the site.",
      input: { event: eventArg, status: z.enum(["accepted", "waitlisted", "rejected", "applied"]), emails: z.array(z.string().email().max(254)).min(1).max(1000) },
      annotations: PLAN,
    },
    async (a, call) => createPlan(await eventCtxFor(a.event, call.approver), statusPlan, { status: a.status, emails: a.emails.map(hide) }),
  );
  r.op(
    "backend_plan",
    {
      description: "Apps Script backend: create (tier 1 clasp, tier 0 steps), upgrade, addons, rollback.",
      input: {
        event: eventArg,
        action: z.enum(["create", "upgrade", "addons", "rollback"]).optional().describe("Default create."),
        tier: z.union([z.literal(0), z.literal(1)]).optional().describe("create only."),
        version: z.number().int().min(1).optional().describe("rollback only."),
      },
      annotations: PLAN,
    },
    async (a, call) => {
      const action = a.action ?? "create";
      if (a.tier !== undefined && action !== "create") throw new UserError("tier only goes with action create.");
      if (a.version !== undefined && action !== "rollback") throw new UserError("version only goes with action rollback.");
      if (action === "create" && a.tier === 0) return tier0Guide(a.event);
      return createPlan(await eventCtxFor(a.event, call.approver), backendPlan, { action, ...(a.version ? { version: a.version } : {}) });
    },
  );
  r.op(
    "backend_check",
    {
      description: "Backend health, code sha256 vs this kit, scopes, approvals, operator key.",
      input: { event: eventArg },
      annotations: READ,
    },
    async (a) => backendCheck(a.event, operator(), () => kitCode(VERSION, [])),
  );
}
