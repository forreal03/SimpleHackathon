import type { LoadedEvent } from "../config/load.js";
import type { GhApi } from "../github/api.js";
import { errorMessage } from "../github/api.js";
import type { Change, StateDb } from "../state/db.js";
import type { TableReader } from "../roster/sources.js";
import { countBy, newConfirmCode, newId, sha256, sleep, UserError } from "../lib/util.js";

export type { Change } from "../state/db.js";

/** Answer from the person at the client: approved, said no, or closed the prompt (or it was never shown). */
export type Approval = "approved" | "declined" | "cancelled";

/**
 * Asks the person directly through the client (MCP form elicitation). The model cannot answer it, so an
 * "approved" here is a person's approval. Present only when the client supports elicitation.
 */
/** Thrown by an Approver that has no answer yet: the tool returns the prompt (input_required) and is called again. */
export class ApprovalNeeded extends Error {
  constructor(readonly prompt: string) {
    super(prompt);
    this.name = "ApprovalNeeded";
  }
}

export interface Approver {
  ask(message: string): Promise<Approval>;
}

/**
 * What the plan engine itself needs: the event's id and write pause, its local state and the person asking. The
 * 0.2.0 GitHub plans run with the fuller Ctx; plans on the v2 config (event_plan) need no 0.1.0 event.yaml.
 */
export interface PlanCtx {
  ev: { id: string; cfg: { write_delay_ms: number } };
  db: StateDb;
  actor: string;
  /** Set when the client can show the server's own approval prompt; otherwise plans fall back to a confirm code. */
  approver?: Approver;
  now?: () => Date;
}

export interface Ctx extends PlanCtx {
  ev: LoadedEvent;
  gh: GhApi;
  /** Override for tests; defaults to the configured sheet/CSV reader. */
  read?: TableReader;
}

export interface PlanResult<Op extends string = string> {
  changes: Change<Op>[];
  warnings: string[];
  /** Extra read-only output (blocked repos, links, ...). Not part of the plan hash. */
  info?: Record<string, unknown>;
}

/**
 * A kind of plan. `Op` is the union of the ops its compute makes; execute switches over it and ends with
 * `unknownOp(change.op)`, so an op without a case fails the type check instead of at apply time.
 */
export interface PlanKind<I, Op extends string = string, C extends PlanCtx = Ctx> {
  kind: string;
  codePrefix: string;
  compute(ctx: C, input: I): Promise<PlanResult<Op>>;
  /** Pause between writes for this kind, capped by write_delay_ms (freeze goes faster so all teams lock together). */
  writeDelayMs?: number;
  /** Scratch is shared across one apply run (e.g. team ids created earlier in the run). */
  execute(ctx: C, change: Change<Op>, scratch: Map<string, unknown>): Promise<string | void>;
}

/** The default of an execute switch: a compile error when a case is missing, a runtime error for a stored op it does not know. */
export function unknownOp(op: never): never {
  throw new Error(`unknown op ${String(op)}`);
}

export const PLAN_TTL_MS = 15 * 60 * 1000;
/** Wrong confirm codes a plan takes before it is invalidated (SPEC 12.2). */
export const MAX_WRONG_CODES = 5;
const key = (c: Change) => `${c.op}|${c.target}`;
const publicChange = (c: Change) => ({ op: c.op, target: c.target, summary: c.summary });

/** Said in every result made without elicitation, so the operator and the audit log know what was (not) checked. */
export const UNVERIFIED_APPROVAL =
  "This client cannot show the server's own approval prompt (MCP elicitation), so the server cannot check that a person approved. " +
  "The confirm code is visible to the model; pass it only after the operator said yes in this conversation.";
const MAX_PROMPT_CHANGES = 40;

/** The text a person reads in the approval prompt. */
function approvalPrompt(ctx: PlanCtx, kind: string, planId: string, changes: Change[], warnings: string[]): string {
  const shown = changes.slice(0, MAX_PROMPT_CHANGES).map((c) => `- ${c.summary}`);
  if (changes.length > shown.length) shown.push(`- ... ${changes.length - shown.length}건 더`);
  const warn = warnings.length ? ["", "경고:", ...warnings.map((w) => `- ${w}`)] : [];
  return [
    `[simple-hackathon-ops] ${ctx.ev.id} 대회의 ${kind} 계획(${planId})을 적용할까요?`,
    `바뀌는 것 ${changes.length}건:`,
    ...shown,
    ...warn,
    "",
    "승인하면 바로 반영됩니다. 이 창은 서버가 직접 띄운 것이라 AI 모델은 대신 답할 수 없습니다.",
  ].join("\n");
}

export async function createPlan<I, C extends PlanCtx>(ctx: C, kind: PlanKind<I, string, C>, input: I) {
  const result = await kind.compute(ctx, input);
  const now = ctx.now?.() ?? new Date();
  const base = { kind: kind.kind, warnings: result.warnings, ...(result.info ? { info: result.info } : {}) };

  if (result.changes.length === 0) {
    return { ...base, plan_id: null, message: "Nothing to change through the API.", changes: [] };
  }

  const plan = {
    id: newId("pln"),
    kind: kind.kind,
    input,
    changes: result.changes,
    changes_hash: sha256(result.changes),
    confirm_code: newConfirmCode(kind.codePrefix),
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + PLAN_TTL_MS).toISOString(),
    status: "pending" as const,
    done: [],
  };
  ctx.db.insertPlan(plan);
  ctx.db.audit({ actor: ctx.actor, tool: `${kind.kind}:plan`, plan_id: plan.id, target: null, result: "planned", detail: countBy(plan.changes, (c) => c.op) });

  const common = { ...base, plan_id: plan.id, expires_at: plan.expires_at, summary: countBy(plan.changes, (c) => c.op), changes: plan.changes.map(publicChange) };
  if (ctx.approver) {
    // No confirm code for the model: the apply step asks the person directly.
    return {
      ...common,
      approval: "operator_prompt",
      next: `Show these changes to the operator. If they want them, call the apply tool with plan_id "${plan.id}"; the server then asks the operator directly to approve (no confirm code needed).`,
    };
  }
  return {
    ...common,
    confirm_code: plan.confirm_code,
    approval: "confirm_code_unverified",
    approval_note: UNVERIFIED_APPROVAL,
    next: `Show these changes to the operator and wait for a yes. Only then call the apply tool with plan_id "${plan.id}" and confirm_code "${plan.confirm_code}".`,
  };
}

/**
 * Applies a plan. With an approver the person approves in a prompt the model cannot answer (confirmCode is ignored);
 * without one the confirm code is checked and the result and audit log say that no person's approval was verified.
 */
export async function applyPlan<I, C extends PlanCtx>(ctx: C, kind: PlanKind<I, string, C>, planId: string, confirmCode?: string) {
  const plan = ctx.db.getPlan(planId);
  if (!plan) throw new UserError(`Unknown plan "${planId}".`);
  if (plan.kind !== kind.kind) throw new UserError(`Plan ${planId} is a ${plan.kind} plan, not ${kind.kind}.`);
  if (plan.status === "done") throw new UserError(`Plan ${planId} was already applied. Make a new plan.`);
  const now = ctx.now?.() ?? new Date();
  if (now.toISOString() > plan.expires_at) throw new UserError(`Plan ${planId} expired at ${plan.expires_at}. Make a new plan.`);
  if (!ctx.approver) {
    const approve = `${kind.kind}:approve`;
    const invalidated = () => new UserError(`Plan ${planId} was invalidated after ${MAX_WRONG_CODES} wrong confirm codes. Make a new plan and ask the operator again.`);
    if (ctx.db.countAudit(plan.id, approve, "invalidated") > 0) throw invalidated();
    if (!confirmCode) throw new UserError("confirm_code is required: this client cannot show the server's approval prompt. Ask the operator first.");
    if (confirmCode.trim().toUpperCase() !== plan.confirm_code) {
      ctx.db.audit({ actor: ctx.actor, tool: approve, plan_id: plan.id, target: null, result: "wrong_code", detail: { via: "confirm_code" } });
      const wrong = ctx.db.countAudit(plan.id, approve, "wrong_code");
      if (wrong >= MAX_WRONG_CODES) {
        ctx.db.audit({ actor: ctx.actor, tool: approve, plan_id: plan.id, target: null, result: "invalidated", detail: { via: "confirm_code", wrong_codes: wrong } });
        throw invalidated();
      }
      throw new UserError(`confirm_code does not match this plan (${MAX_WRONG_CODES - wrong} attempt(s) left before the plan is invalidated).`);
    }
  }

  // Re-plan and require the remaining work to be exactly what was approved.
  const done = new Set(plan.done);
  const remaining = plan.changes.filter((c) => !done.has(key(c)));
  const fresh = await kind.compute(ctx, plan.input as I);
  if (sha256(fresh.changes) !== sha256(remaining)) {
    const want = new Set(remaining.map(key));
    const got = new Set(fresh.changes.map(key));
    throw new UserError(
      "GitHub, the sheet or the config changed since this plan was made, so it was not applied. Make a new plan.\n" +
        JSON.stringify({ no_longer_needed: [...want].filter((k) => !got.has(k)), newly_needed: [...got].filter((k) => !want.has(k)) }, null, 2),
    );
  }

  let approval: "operator_prompt" | "confirm_code_unverified";
  if (ctx.approver) {
    let answer: Approval;
    try {
      answer = await ctx.approver.ask(approvalPrompt(ctx, kind.kind, plan.id, remaining, fresh.warnings));
    } catch (err) {
      if (err instanceof ApprovalNeeded) throw err;
      ctx.db.audit({ actor: ctx.actor, tool: `${kind.kind}:approve`, plan_id: plan.id, target: null, result: "error", detail: { via: "elicitation", error: errorMessage(err) } });
      throw new UserError(`Not applied: the approval prompt could not be shown (${errorMessage(err)}). Nothing changed.`);
    }
    ctx.db.audit({ actor: ctx.actor, tool: `${kind.kind}:approve`, plan_id: plan.id, target: null, result: answer, detail: { via: "elicitation" } });
    if (answer !== "approved") {
      throw new UserError(
        `Not applied: the operator ${answer === "declined" ? "declined" : "closed the approval prompt, or it was not shown"}. Nothing changed. ` +
          "Do not retry on your own; ask the operator what they want.",
      );
    }
    approval = "operator_prompt";
  } else {
    ctx.db.audit({ actor: ctx.actor, tool: `${kind.kind}:approve`, plan_id: plan.id, target: null, result: "unverified", detail: { via: "confirm_code", note: "client has no elicitation; a person's approval was not verified" } });
    approval = "confirm_code_unverified";
  }
  const how = approval === "operator_prompt" ? { approval } : { approval, approval_note: UNVERIFIED_APPROVAL };

  const scratch = new Map<string, unknown>();
  const applied: { op: string; target: string; note?: string }[] = [];
  const delay = Math.min(ctx.ev.cfg.write_delay_ms, kind.writeDelayMs ?? Number.POSITIVE_INFINITY);

  for (const [i, change] of remaining.entries()) {
    if (i > 0) await sleep(delay);
    try {
      const note = await kind.execute(ctx, change, scratch);
      done.add(key(change));
      applied.push({ op: change.op, target: change.target, ...(note ? { note } : {}) });
      ctx.db.audit({ actor: ctx.actor, tool: `${kind.kind}:apply`, plan_id: plan.id, target: change.target, result: "ok", detail: { op: change.op, note } });
    } catch (err) {
      const message = errorMessage(err);
      ctx.db.updatePlanProgress(plan.id, "partial", [...done]);
      ctx.db.audit({ actor: ctx.actor, tool: `${kind.kind}:apply`, plan_id: plan.id, target: change.target, result: "error", detail: { op: change.op, error: message } });
      return {
        status: "partial",
        plan_id: plan.id,
        ...how,
        applied,
        failed: { ...publicChange(change), error: message },
        remaining: remaining.slice(i + 1).map(publicChange),
        next: `Fix the cause, then call apply again with the same plan_id${ctx.approver ? " (the operator is asked again)" : " and confirm_code"}. Only the remaining changes run.`,
      };
    }
  }

  ctx.db.updatePlanProgress(plan.id, "done", [...done]);
  return { status: "done", plan_id: plan.id, ...how, applied };
}
