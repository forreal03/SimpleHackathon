// event_get, event_plan and plan_apply (SPEC 12.1, 12.2): the v2 config, its scoring trial, and the one apply tool.
import { z } from "zod";
import { applyPlan, createPlan } from "../plans/engine.js";
import { schedulePlan } from "../plans/schedule.js";
import { describeSchedule, editSchedule, liftedDeadlines, setSchedule } from "../ops/schedule.js";
import { eventGet } from "../event/get.js";
import { eventPlan } from "../event/plan.js";
import { decisionsInput, decisionsPlan } from "../event/decisions.js";
import { loadV2Event } from "../event/source.js";
import { DecisionPatchSchema } from "@simple-hackathon/core";
import { UserError } from "../lib/util.js";
import { modeOf } from "../setup/settings.js";
import { ctxFor, eventArg, eventCtxFor, idArg, LOCAL_READ, LOCAL_WRITE, type Registry } from "./common.js";

const reason = z.string().min(1).max(200);
const sampleArg = z
  .object({
    teams: z
      .array(
        z.object({
          id: idArg,
          track: z.string().min(1).max(32),
          division: z.string().min(1).max(32).nullable().optional().describe("Division id; omit for a track without divisions."),
          submitted: z.boolean().optional().describe("false = no final submission (left out as NOT_SUBMITTED when submit is on)."),
          opt_ins: z.array(z.string().max(64)).max(50).optional().describe("Opt-in prizes the team applied for."),
        }),
      )
      .min(1)
      .max(500),
    scores: z
      .array(
        z.object({
          judge: idArg.describe("Judge id (no emails)."),
          team: idArg,
          stage: z.string().regex(/^[a-z_][a-z0-9_]{0,31}$/).optional().describe("Stage id; omit for the last (or only) stage."),
          scores: z.record(z.string().max(64), z.number().finite().nullable()).describe("Leaf criterion -> score (gates: 1 pass, 0 fail); null = not entered."),
        }),
      )
      .max(5000)
      .default([]),
    votes: z.record(idArg, z.number().int().min(0)).optional().describe("Valid votes per team id (popular_vote)."),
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
      .optional()
      .describe('Staff decisions to try: exclude a team, order a tie in a pool ("*", "<track>", "<track>/<division>"), name a manual prize\'s teams, leave a prize empty.'),
  })
  .describe("Sample raw scores: teams, one sheet per judge x team (per stage), votes, decisions. Ids only.");

/**
 * MODE-3 (SPEC 17 item 13): guided mode keeps the plain summary and counts of the JSON Patch and edits; developer
 * mode adds them in full with the file. Check diagnostics stay in both, since the model fixes the config from them.
 */
function forMode<T extends { info?: Record<string, unknown> }>(eventId: string, plan: T) {
  const { mode } = modeOf();
  const info = { ...plan.info, layer: "event" } as Record<string, unknown>;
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
      description: "The checked v2 config with views: effective weights, full marks, formulas, divisions, timeline, add-ons.",
      input: { event: eventArg },
      annotations: LOCAL_READ,
    },
    async (a) => eventGet(a.event),
  );

  r.op(
    "event_plan",
    {
      description: "event.yaml as a new revision: check, diff against the applied one, and a scoring trial with sample.",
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
        "Plans decisions from a meeting note, plan or budget (patch: resource hackathon://schema/decision-patch, prompt import_decisions). Rules, schedule, prizes and site text go into event.yaml; teams and staff are only checked until M3.",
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
    "schedule_get",
    { description: "The GitHub schedule (start, preparation, deadlines).", input: { event: eventArg }, annotations: LOCAL_READ },
    async (a) => describeSchedule((await ctxFor(a.event, false)).ev.cfg),
  );

  r.op(
    "schedule_set",
    {
      description: "Sets the GitHub schedule; a deadline off, removed or earlier is planned.",
      input: {
        event: eventArg,
        track: z.string().optional().describe("Apply freeze_enabled/freeze_at to this track only."),
        start_at: z.string().nullable().optional().describe('"2026-11-14 10:00" in the event time zone, or ISO with offset; null removes.'),
        prep_enabled: z.boolean().optional().describe("On: commits from prep_from to start_at are allowed; off: all before the start are flagged."),
        prep_from: z.string().nullable().optional(),
        freeze_enabled: z.boolean().optional().describe("Off: no late-push checks, and going public is refused while a track has no deadline."),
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
        "Applies a plan after the operator confirmed it; the server may ask them directly. Refused if it expired or anything changed. After a partial failure call again.",
      input: {
        event: eventArg,
        plan_id: z.string().describe("plan_id from the plan."),
        confirm_code: z.string().optional().describe("confirm_code from the plan, only when the client has no elicitation and the operator approved."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      needsPerson: true,
    },
    async (a, call) => {
      const ctx = await eventCtxFor(a.event, call.approver);
      const plan = ctx.db.getPlan(a.plan_id);
      if (!plan) throw new UserError(`Unknown plan "${a.plan_id}".`);
      if (plan.kind === "event") return applyPlan(ctx, eventPlan, a.plan_id, a.confirm_code);
      if (plan.kind === "decisions") return applyPlan(ctx, decisionsPlan, a.plan_id, a.confirm_code);
      const known = r.kinds.get(plan.kind);
      if (!known) throw new UserError(`Plan ${a.plan_id} has an unknown kind "${plan.kind}".`);
      return applyPlan(await ctxFor(a.event, known.online, call.approver), known.kind, a.plan_id, a.confirm_code);
    },
  );
}
