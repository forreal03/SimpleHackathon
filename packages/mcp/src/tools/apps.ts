// apps_review_plan (add-on apps_review, SPEC 12.4): installed GitHub Apps and install requests.
import { z } from "zod";
import { appsDrift, decideApp, ingestRequests, listApps, reviewApp } from "../ops/apps.js";
import { ctxFor, eventArg, READ, type Registry } from "./common.js";

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };

export function registerApps(r: Registry) {
  r.read("apps_list", "Installed apps, tiers, decisions.", READ, listApps);
  r.op(
    "app_review",
    {
      description: "Rates an app's risk tier.",
      input: { event: eventArg, app_slug: z.string().optional(), installation_id: z.number().int().optional() },
      annotations: READ,
    },
    async (a) => reviewApp(await ctxFor(a.event), a),
  );
  r.op(
    "app_decide",
    {
      description: "Records a decision; a person approves on github.com.",
      input: {
        event: eventArg,
        app_slug: z.string(),
        verdict: z.enum(["approve", "reject"]),
        reason: z.string().min(1),
        approvers: z.array(z.string()).default([]).describe("Operators who reviewed it."),
      },
      annotations: WRITE,
    },
    async (a) => decideApp(await ctxFor(a.event), a),
  );
  r.read("apps_drift", "Installed apps against decisions.", READ, appsDrift);
  r.op(
    "app_requests_ingest",
    {
      description: 'Reads GitHub "Request to install" emails.',
      input: {
        event: eventArg,
        emails: z.array(z.object({ sender: z.string(), subject: z.string(), body: z.string().max(50_000), date: z.string().optional() })).min(1).max(200),
      },
      annotations: WRITE,
    },
    async (a) => ingestRequests(await ctxFor(a.event), a.emails),
  );
}
