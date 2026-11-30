// apps_review_plan (add-on apps_review, SPEC 12.4): installed GitHub Apps and install requests.
import { z } from "zod";
import { appsDrift, decideApp, ingestRequests, listApps, reviewApp } from "../ops/apps.js";
import { ctxFor, eventArg, READ, type Registry } from "./common.js";

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };

export function registerApps(r: Registry) {
  r.op("apps_list", { description: "Installed apps, tiers and decisions.", input: { event: eventArg }, annotations: READ }, async (a) =>
    listApps(await ctxFor(a.event)),
  );
  r.op(
    "app_review",
    {
      description: "Rates an app: reject, review2, review1 or allow.",
      input: { event: eventArg, app_slug: z.string().optional().describe("As in github.com/apps/<slug>."), installation_id: z.number().int().optional() },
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
        approvers: z.array(z.string()).default([]).describe("Names of the operators who reviewed it."),
      },
      annotations: WRITE,
    },
    async (a) => decideApp(await ctxFor(a.event), a),
  );
  r.op("apps_drift", { description: "Installed apps against decisions.", input: { event: eventArg }, annotations: READ }, async (a) =>
    appsDrift(await ctxFor(a.event)),
  );
  r.op(
    "app_requests_ingest",
    {
      description: 'Reads raw GitHub "Request to install" emails.',
      input: {
        event: eventArg,
        emails: z.array(z.object({ sender: z.string(), subject: z.string(), body: z.string().max(50_000), date: z.string().optional() })).min(1).max(200),
      },
      annotations: WRITE,
    },
    async (a) => ingestRequests(await ctxFor(a.event), a.emails),
  );
}
