// What the tool files share: the operation registry, argument schemas, annotations and the per-call contexts.
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { EVENT_ID_RE, eventDir, loadEvent } from "../config/load.js";
import { githubFor } from "../github/client.js";
import type { GhApi } from "../github/api.js";
import { openState } from "../state/db.js";
import { UserError } from "../lib/util.js";
import { createPlan, type Approver, type Ctx, type PlanKind } from "../plans/engine.js";
import type { EventCtx } from "../event/plan.js";
import { safeSettings } from "../setup/settings.js";

export type Annotations = { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };

/** Thrown by an Opener that has no answer yet: the tool returns a URL-mode elicitation and is called again. */
export class OpenNeeded extends Error {
  constructor(
    readonly url: string,
    readonly prompt: string,
  ) {
    super(prompt);
    this.name = "OpenNeeded";
  }
}

/** Opens a local page through the client (URL-mode elicitation, SPEC 9.4); present only when the client supports it. */
export interface Opener {
  /** This call carries the answer to an earlier prompt: show the page that is already open, not a new one. */
  answering: boolean;
  open(url: string, message: string): Promise<"accepted" | "declined" | "cancelled">;
}

/** What a call gets besides its arguments: the person's approval prompt and the page opener, when the client has them. */
export interface CallCtx {
  approver?: Approver;
  opener?: Opener;
}

/** One operation, by its 0.2.0 tool name. server.ts groups them into the SPEC 12.4 tools. */
export interface Op {
  description: string;
  input: z.ZodRawShape;
  annotations: Annotations;
  /** Applies changes: clients must ask a person every time (MCP-3). */
  needsPerson?: boolean;
  run: (args: Record<string, unknown>, call: CallCtx) => Promise<unknown>;
}

/** Plan kinds by `kind`, with whether applying needs GitHub, so plan_apply can apply any plan. */
export type Kinds = Map<string, { kind: PlanKind<unknown>; online: boolean }>;

export class Registry {
  readonly ops = new Map<string, Op>();
  readonly kinds: Kinds = new Map();

  op<S extends z.ZodRawShape>(name: string, def: { description: string; input: S; annotations: Annotations; needsPerson?: boolean }, run: (a: z.infer<z.ZodObject<S>>, call: CallCtx) => Promise<unknown>) {
    this.ops.set(name, { ...def, run: run as Op["run"] });
  }

  /** An operation that takes only the event and works on its GitHub context (offline: no GitHub client). */
  read(name: string, description: string, annotations: Annotations, run: (ctx: Ctx) => unknown, online = true) {
    this.op(name, { description, input: { event: eventArg }, annotations }, async (a) => run(await ctxFor(a.event, online)));
  }

  /** A plan on the 0.2.0 config: `name` computes it, plan_apply applies it. */
  plan<S extends z.ZodRawShape, I>(name: string, kind: PlanKind<I>, description: string, input: S, toInput: (a: z.infer<z.ZodObject<S>>) => I, online = true) {
    this.kinds.set(kind.kind, { kind: kind as PlanKind<unknown>, online });
    this.op(name, { description, input: { event: eventArg, ...input }, annotations: PLAN }, async (a, call) => {
      const { event, ...rest } = a as { event: string };
      return createPlan(await ctxFor(event, online, call.approver), kind, toInput(rest as z.infer<z.ZodObject<S>>));
    });
  }
}

// Argument descriptions stay short (MCP-7); the instructions and hackathon://guide/tools explain them.
export const eventArg = z.string().regex(EVENT_ID_RE);
export const teamNosArg = z.array(z.string()).optional().describe('e.g. ["01", "07"]; omit for all.');
/** Team and judge ids of a scoring sample: the id rule of core (contract 0.2), so no emails or free text. */
export const idArg = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "Ids are letters, digits, _ and -, up to 64 characters (no emails).");

export const READ: Annotations = { readOnlyHint: true, openWorldHint: true };
export const LOCAL_READ: Annotations = { readOnlyHint: true, openWorldHint: false };
export const PLAN: Annotations = { readOnlyHint: true, openWorldHint: true };
export const LOCAL_WRITE: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** Name in the audit log: HACKATHON_OPS_OPERATOR, then config.json's operator, then the OS user. */
export function operator(): string {
  return process.env.HACKATHON_OPS_OPERATOR || safeSettings().operator || os.userInfo().username;
}

function offlineGh(org: string): GhApi {
  return new Proxy({ org, authMode: "token" } as GhApi, {
    get(target, prop) {
      if (prop in target) return target[prop as keyof GhApi];
      return () => {
        throw new UserError("This tool works offline and does not call GitHub.");
      };
    },
  });
}

/** Context for the GitHub tools: the event's config, local state and (online) a GitHub client. */
export async function ctxFor(eventId: string, online = true, approver?: Approver): Promise<Ctx> {
  const ev = loadEvent(eventId);
  const db = await openState(ev.dir);
  const gh = online ? await githubFor(ev.cfg.github.org) : offlineGh(ev.cfg.github.org);
  return { ev, gh, db, actor: operator(), ...(approver ? { approver } : {}) };
}

/** Context for plans on the v2 config alone: no GitHub client. */
export async function eventCtxFor(eventId: string, approver?: Approver, newEvent = false): Promise<EventCtx> {
  const dir = eventDir(eventId);
  if (newEvent) mkdirSync(dir, { recursive: true }); // event_init_plan copying a past event into a new folder
  else if (!existsSync(path.join(dir, "event.yaml"))) throw new UserError(`No config for event "${eventId}" (looked for events/${eventId}/event.yaml).`);
  const db = await openState(dir);
  return { ev: { id: eventId, cfg: { write_delay_ms: 0 } }, dir, db, actor: operator(), ...(approver ? { approver } : {}) };
}
