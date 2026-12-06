// event_get, event_plan and plan_apply (SPEC 12.1, 12.2): the v2 config, its scoring trial, and the one apply tool.
import { existsSync } from "node:fs";
import { z } from "zod";
import { applyPlan, createPlan } from "../plans/engine.js";
import { schedulePlan } from "../plans/schedule.js";
import { describeSchedule, editSchedule, liftedDeadlines, setSchedule } from "../ops/schedule.js";
import { eventGet } from "../event/get.js";
import { eventPlan } from "../event/plan.js";
import { decisionsInput, decisionsPlan } from "../event/decisions.js";
import { backendPlan } from "../plans/backend.js";
import { loadV2Event } from "../event/source.js";
import { addonEnabled, DecisionPatchSchema, describeEvent } from "@simple-hackathon/core";
import { UserError } from "../lib/util.js";
import { modeOf } from "../setup/settings.js";
import { eventDir } from "../config/load.js";
import { driftCheck } from "../event/drift.js";
import { initPlan } from "../plans/init.js";
import { noticeDrafts, noticePlan } from "../plans/notice.js";
import { statusPlan } from "../google/roster.js";
import { ctxFor, eventArg, eventCtxFor, idArg, LOCAL_READ, LOCAL_WRITE, operator, PLAN, READ, type Registry } from "./common.js";

const reason = z.string().min(1).max(200);
const sampleArg = z
  .object({
    teams: z
      .array(
        z.object({
          id: idArg,
          track: z.string().min(1).max(32),
          division: z.string().min(1).max(32).nullable().optional(),
          submitted: z.boolean().optional(),
          opt_ins: z.array(z.string().max(64)).max(50).optional(),
        }),
      )
      .min(1)
      .max(500),
    scores: z
      .array(
        z.object({
          judge: idArg,
          team: idArg,
          stage: z.string().regex(/^[a-z_][a-z0-9_]{0,31}$/).optional(),
          scores: z.record(z.string().max(64), z.number().finite().nullable()),
        }),
      )
      .max(5000)
      .default([]),
    votes: z.record(idArg, z.number().int().min(0)).optional(),
    decisions: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("exclude"), team: idArg, scope: z.enum(["all", "prizes"]), reason }),
          z.object({ kind: z.literal("tie_order"), pool: z.string().min(1).max(80), teams: z.array(idArg).min(2).max(50), reason }),
          z.object({ kind: z.literal("manual_award"), prize: z.string().min(1).max(64), teams: z.array(idArg).min(1).max(50), reason }),
          z.object({ kind: z.literal("vacate"), prize: z.string().min(1).max(64), reason }),
        ]),
      )
      .max(100)
      .optional(),
  })
  .describe("Scoring trial input, ids only (hackathon://guide/tools).");

/**
 * MODE-3 (SPEC 17 item 13): guided mode keeps the plain summary and counts of the JSON Patch and edits; developer
 * mode adds them in full with the file. Check diagnostics stay in both, since the model fixes the config from them.
 */
function forMode<T extends { info?: Record<string, unknown> }>(eventId: string, plan: T) {
  const { mode } = modeOf();
  // CFG-3: decisions_plan says which layer it writes (event, profile or both); a plain event_plan reads event.yaml.
  const info = { layer: "event", ...plan.info } as Record<string, unknown>;
  if (mode === "developer") return { ...plan, display: mode, info: { ...info, file: `events/${eventId}/event.yaml` } };
  const patch = info.patch as { ops: unknown[]; omitted?: number } | undefined;
  if (patch) info.patch = { count: patch.ops.length + (patch.omitted ?? 0), note: "developer mode shows the JSON Patch" };
  if (Array.isArray(info.edits)) info.edits = info.edits.map(({ value: _v, ...e }: Record<string, unknown>) => e);
  return { ...plan, display: mode, info };
}

export function registerEvent(r: Registry) {
  r.op(
    "event_get",
    {
      description: "Checked v2 config: weights, formulas, divisions, timeline, add-ons.",
      input: { event: eventArg },
      annotations: LOCAL_READ,
    },
    async (a) => eventGet(a.event),
  );

  r.op(
    "event_plan",
    {
      description: "Check and diff event.yaml against the applied revision; sample tries scoring.",
      input: { event: eventArg, sample: sampleArg.optional() },
      annotations: LOCAL_READ,
    },
    async (a, call) => {
      const ctx = await eventCtxFor(a.event, call.approver);
      const sample = a.sample && {
        teams: a.sample.teams.map((t) => ({ id: t.id, track: t.track, division: t.division ?? null, ...(t.submitted !== undefined ? { submitted: t.submitted } : {}), ...(t.opt_ins ? { opt_ins: t.opt_ins } : {}) })),
        sheets: a.sample.scores,
        ...(a.sample.votes ? { votes: a.sample.votes } : {}),
        ...(a.sample.decisions ? { decisions: a.sample.decisions } : {}),
      };
      return forMode(a.event, await createPlan(ctx, eventPlan, sample ? { sample } : {}));
    },
  );

  r.op(
    "decisions_plan",
    {
      description:
        "Plans decisions from a meeting note, plan or budget (prompt import_decisions): event.yaml, teams, staff.",
      input: { event: eventArg, patch: DecisionPatchSchema },
      annotations: LOCAL_READ,
    },
    async (a, call) => {
      const ctx = await eventCtxFor(a.event, call.approver);
      const ev = loadV2Event(a.event);
      const input = decisionsInput(ctx.dir, a.patch, ev.config);
      ctx.db.audit({ actor: ctx.actor, tool: "decisions_plan", plan_id: null, target: "source", result: "read", detail: { source: input.source, quotes: input.quotes } });
      return forMode(a.event, await createPlan(ctx, decisionsPlan, input));
    },
  );
  r.kinds.set("decisions", { kind: decisionsPlan as never, online: false });

  r.op(
    "event_init_plan",
    {
      description: "Opens an event: site repo, Pages, backend, first revision; from_event copies a past event.",
      input: {
        event: eventArg,
        from_event: eventArg.optional().describe("Past event to copy."),
        org: z.string().regex(/^[A-Za-z0-9-]{1,39}$/).optional().describe("Default github.org."),
        repo: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/).optional().describe("Default the event id."),
      },
      annotations: PLAN,
    },
    async (a, call) => {
      const { event, ...input } = a;
      return createPlan(await eventCtxFor(event, call.approver, !!input.from_event), initPlan, input);
    },
  );
  r.op(
    "notice_plan",
    {
      description: "Posts, edits or takes down a site notice.",
      input: {
        event: eventArg,
        action: z.enum(["post", "edit", "remove", "draft"]).optional().describe("Default post."),
        id: z.string().max(40).optional().describe("edit, remove."),
        title: z.string().max(120).optional(),
        body: z.string().max(4000).optional(),
      },
      annotations: PLAN,
    },
    async (a, call) => {
      const { event, action, ...rest } = a;
      if (action === "draft") return noticeDrafts(event);
      return createPlan(await eventCtxFor(event, call.approver), noticePlan, { action: action ?? "post", ...rest });
    },
  );
  r.op(
    "drift_check",
    { description: "Config revision in folder, sheet and site.", input: { event: eventArg }, annotations: READ },
    async (a) => driftCheck(a.event, operator()),
  );

  // An event without addons.github_ops has no repository deadlines; it still has its v2 schedule (SPEC 12.4).
  r.op("schedule_get", { description: "Start, preparation, deadlines.", input: { event: eventArg }, annotations: LOCAL_READ }, async (a) => {
    const v2 = loadV2Event(a.event).config;
    if (v2 && !addonEnabled(v2, "github_ops")) return { timezone: v2.event.timezone, timeline: describeEvent(v2).timeline, github: "addons.github_ops is off: no repository deadlines or preparation checks." };
    return describeSchedule((await ctxFor(a.event, false)).ev.cfg);
  });

  r.op(
    "schedule_set",
    {
      description: "Sets start, preparation, deadlines.",
      input: {
        event: eventArg,
        track: z.string().optional().describe("Only this track."),
        start_at: z.string().nullable().optional().describe('"2026-11-14 10:00" (event time zone) or ISO; null removes.'),
        prep_enabled: z.boolean().optional(),
        prep_from: z.string().nullable().optional(),
        freeze_enabled: z.boolean().optional(),
        freeze_at: z.string().nullable().optional(),
      },
      annotations: LOCAL_WRITE,
    },
    async (a, call) => {
      const ctx = await ctxFor(a.event, false, call.approver);
      const { event: _e, ...change } = a;
      if (liftedDeadlines(ctx.ev.cfg, editSchedule(ctx.ev, change).cfg).length) return createPlan(ctx, schedulePlan, change);
      const out = setSchedule(ctx.ev, change);
      if (out.changed.length) ctx.db.audit({ actor: ctx.actor, tool: "schedule_set", plan_id: null, target: a.track ? `track:${a.track}` : "schedule", result: "ok", detail: out.changed });
      return out;
    },
  );
  r.kinds.set("schedule", { kind: schedulePlan as never, online: false });

  r.op(
    "plan_apply",
    {
      description:
        "Applies a plan the operator confirmed (the server may ask them). Refused if expired or changed; after a partial failure call again.",
      input: {
        event: eventArg,
        plan_id: z.string(),
        confirm_code: z.string().optional().describe("Only without elicitation, after the operator said yes."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      needsPerson: true,
    },
    async (a, call) => {
      // An event_init_plan that copies a past event is applied before the new folder has an event.yaml.
      const ctx = await eventCtxFor(a.event, call.approver, existsSync(eventDir(a.event)));
      const plan = ctx.db.getPlan(a.plan_id);
      if (!plan) throw new UserError(`Unknown plan "${a.plan_id}".`);
      if (plan.kind === "event") return applyPlan(ctx, eventPlan, a.plan_id, a.confirm_code);
      if (plan.kind === "decisions") return applyPlan(ctx, decisionsPlan, a.plan_id, a.confirm_code);
      if (plan.kind === "backend") return applyPlan(ctx, backendPlan, a.plan_id, a.confirm_code);
      if (plan.kind === "event_init") return applyPlan(ctx, initPlan, a.plan_id, a.confirm_code);
      if (plan.kind === "notice") return applyPlan(ctx, noticePlan, a.plan_id, a.confirm_code);
      if (plan.kind === "participants_status") return applyPlan(ctx, statusPlan, a.plan_id, a.confirm_code);
      const known = r.kinds.get(plan.kind);
      if (!known) throw new UserError(`Plan ${a.plan_id} has an unknown kind "${plan.kind}".`);
      return applyPlan(await ctxFor(a.event, known.online, call.approver), known.kind, a.plan_id, a.confirm_code);
    },
  );
}
