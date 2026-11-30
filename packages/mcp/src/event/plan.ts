// event_plan and its apply through plan_apply (SPEC 12.1, 12.2, 17 M2): the difference between the event's v2
// config file and the applied revision, the config check, and a trial of the scoring engine on sample scores.
//
// The applied revision stands in for the sheet's _config and the site's event.json until M3 makes them: it is
// applied/_config.json and applied/event.json in the event folder, always written together with one revision.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  addonEnabled,
  addonNotShippedMessage,
  addonShipped,
  buildEventJson,
  diffConfigs,
  hashOf,
  KIT_VERSION,
  simulateResults,
  type JsonPatchOp,
  type ResolvedConfig,
  type SimulationResult,
  type SimulationSample,
} from "@simple-hackathon/core";
import { untrusted, UserError } from "../lib/util.js";
import { unknownOp, type PlanCtx, type PlanKind } from "../plans/engine.js";
import { V010_NOTE } from "./get.js";
import { checkSummary, configErrors, loadV2Event } from "./source.js";

/** The local applied revision (applied/_config.json). */
export interface AppliedConfig {
  kind: "_config";
  schema: 1;
  revision: number;
  config_hash: string;
  /** event.json's own hash (its config_hash field). */
  public_hash: string;
  kit_version: string;
  applied_at: string;
  config: ResolvedConfig;
}

export interface EventPlanInput {
  sample?: SimulationSample;
}

export type EventCtx = PlanCtx & { dir: string };

const APPLIED_DIR = "applied";
const MAX_PATCH_OPS = 200;
/** A patch value longer than this (as JSON) is left out of the result; the path still shows. */
const MAX_VALUE_CHARS = 400;

export function readApplied(dir: string): AppliedConfig | null {
  const file = path.join(dir, APPLIED_DIR, "_config.json");
  if (!existsSync(file)) return null;
  let data: AppliedConfig;
  try {
    data = JSON.parse(readFileSync(file, "utf8")) as AppliedConfig;
  } catch (e) {
    throw new UserError(`applied/_config.json cannot be read (${(e as Error).message}). Restore it from a backup or delete the applied/ folder to start again from revision 1.`);
  }
  if (data?.kind !== "_config" || !Number.isInteger(data.revision) || data.revision < 1 || typeof data.config !== "object") {
    throw new UserError("applied/_config.json is not an applied revision. Restore it or delete the applied/ folder to start again from revision 1.");
  }
  return data;
}

/** The patch as a result shows it: values too long to read are left out, and at most MAX_PATCH_OPS operations. */
function shownPatch(patch: JsonPatchOp[]) {
  const ops = patch.slice(0, MAX_PATCH_OPS).map((op) => {
    if (op.op === "remove") return op;
    const json = JSON.stringify(op.value) ?? "null";
    return json.length > MAX_VALUE_CHARS ? { op: op.op, path: op.path, value_omitted: `${json.length} characters` } : op;
  });
  return { ops, ...(patch.length > MAX_PATCH_OPS ? { omitted: patch.length - MAX_PATCH_OPS } : {}) };
}

/** Top-level sections the patch touches, for the plain summary ("scoring", "tracks.hackathon"). */
function touched(patch: JsonPatchOp[]): string[] {
  const out: string[] = [];
  for (const op of patch) {
    const parts = op.path.split("/").slice(1, 3).map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    const label = parts.length === 0 ? "(all)" : parts[0] === "tracks" || parts[0] === "divisions" || parts[0] === "addons" ? parts.join(".") : parts[0]!;
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

/** Team and judge ids come from the sample (the sheet): data, capped like other outside text. */
function shownSimulation(result: SimulationResult) {
  const id = (s: string) => untrusted(s, 64);
  return {
    publishable: result.publishable,
    blocking: result.blocking.map((b) => ({ ...b, ...(b.team ? { team: id(b.team) } : {}), ...(b.teams ? { teams: b.teams.map(id) } : {}), message: untrusted(b.message, 300) })),
    teams: result.teams.map((t) => ({ ...t, id: id(t.id), warnings: t.warnings.map((w) => untrusted(w, 200)) })),
    prizes: result.prizes.map((p) => ({ ...p, awards: p.awards.map((a) => ({ ...a, team: id(a.team) })), skipped: p.skipped.map((s) => ({ ...s, team: id(s.team) })) })),
    unresolved: result.unresolved.map((u) => ({ ...u, teams: u.teams.map(id), eligible: u.eligible.map(id) })),
    stages: result.stages.length > 1 ? result.stages.map((s) => ({ id: s.id, teams: s.teams.map((t) => ({ ...t, team: id(t.team) })) })) : undefined,
    warnings: result.warnings.map((w) => ({ ...w, ...(w.team ? { team: id(w.team) } : {}), message: untrusted(w.message, 300) })),
    decisions: { applied: result.decisions.applied.length, stale: result.decisions.stale.map((s) => untrusted(s.reason, 200)) },
    problems: result.problems.map((p) => untrusted(p, 200)),
  };
}

/** Per team, the rank and score under the applied config next to the new one; only teams where something moved. */
function moved(before: SimulationResult, after: SimulationResult) {
  const old = new Map(before.teams.map((t) => [t.id, t]));
  const out: { id: string; group: string; rank: [number | null, number | null]; score: [number | null, number] }[] = [];
  for (const t of after.teams) {
    const b = old.get(t.id);
    if (!b || b.rank !== t.rank || b.score !== t.score || b.group !== t.group) {
      out.push({ id: untrusted(t.id, 64), group: t.group, rank: [b?.rank ?? null, t.rank], score: [b?.score ?? null, t.score] });
    }
  }
  return out;
}

export const eventPlan: PlanKind<EventPlanInput, "write_revision", EventCtx> = {
  kind: "event",
  codePrefix: "EVENT",

  async compute(ctx, input) {
    const ev = loadV2Event(ctx.ev.id);
    if (ev.format === "0.1.0") throw new UserError(V010_NOTE);
    if (!ev.config || ev.errors > 0) throw configErrors(ev.diagnostics, `events/${ev.id}/event.yaml`, " Fix them and call event_plan again (event_get shows the same list):");
    const config = ev.config;
    const applied = readApplied(ev.dir);
    const patch = diffConfigs(applied?.config ?? null, config);
    const base = { revision: applied?.revision ?? 0, config_hash: applied?.config_hash ?? null };
    const target = { revision: base.revision + 1, config_hash: hashOf(config), public_hash: buildEventJson(config).config_hash };
    const sections = touched(patch);

    const simulation = input.sample
      ? (() => {
          const after = simulateResults(config, input.sample);
          // The applied file is ours, but a hand-edited one must not stop the plan: then there is no comparison.
          let before: SimulationResult | null = null;
          try {
            before = applied ? simulateResults(applied.config, input.sample) : null;
          } catch {
            before = null;
          }
          const level = config.results.public_level;
          return {
            public_level: level,
            // SPEC 7.4 (Q14): say it when the public results go beyond the winners.
            ...(level !== "winners" ? { public_notice: "상을 받지 못한 팀의 등수도 공개되고 사이트 저장소에 남습니다." } : {}),
            after: shownSimulation(after),
            ...(before ? { moved_since_applied: moved(before, after), prizes_applied: shownSimulation(before).prizes } : {}),
          };
        })()
      : null;

    const check = checkSummary(ev.diagnostics);
    const notShipped = notShippedTurnedOn(applied?.config ?? null, config);
    return {
      changes:
        patch.length === 0
          ? []
          : [
              {
                op: "write_revision",
                target: `revision ${target.revision}`,
                summary:
                  `설정 revision ${target.revision}을(를) 반영본(applied/_config.json, applied/event.json)에 씁니다. ` +
                  (applied ? `바뀌는 곳 ${patch.length}개: ${sections.join(", ")}` : "처음 반영하는 설정입니다."),
                // Base and target hashes make the plan stale when the file or the applied revision changes in between.
                params: { base, target },
              },
            ],
      warnings: [...notShipped, ...ev.diagnostics.filter((d) => d.severity === "warning").map((d) => `[${d.id}] ${d.path}: ${d.message}`)],
      info: {
        base,
        target,
        sections,
        patch: shownPatch(patch),
        check: { errors: check.errors, warnings: check.warnings, infos: check.infos, diagnostics: check.diagnostics.filter((d) => d.severity === "info") },
        simulation,
        note: "Until the event sheet and the participant site exist (SPEC M3), plan_apply writes the applied revision into the event folder (applied/).",
      },
    };
  },

  async execute(ctx, change) {
    switch (change.op) {
      case "write_revision": {
        const { base, target } = change.params as { base: { revision: number }; target: { revision: number; config_hash: string; public_hash: string } };
        const ev = loadV2Event(ctx.ev.id);
        if (!ev.config || ev.errors > 0 || hashOf(ev.config) !== target.config_hash) {
          throw new UserError("event.yaml changed while the plan was being applied. Nothing was written; make a new plan.");
        }
        if ((readApplied(ev.dir)?.revision ?? 0) !== base.revision) throw new UserError("The applied revision changed while the plan was being applied. Make a new plan.");
        writeApplied(ctx.dir, ev.config, target.revision, ctx.now?.() ?? new Date());
        return `applied revision ${target.revision} (config ${target.config_hash}, event.json ${target.public_hash})`;
      }
      default:
        return unknownOp(change.op);
    }
  },
};

/**
 * Add-ons the new config turns on that this kit version does not hold (D99). The applied revision is local until M3,
 * so 0.3.0 warns; backend_plan (M3) refuses to deploy them (SPEC 17 item 16).
 */
export function notShippedTurnedOn(before: ResolvedConfig | null, after: ResolvedConfig): string[] {
  return Object.keys(after.addons)
    .filter((id) => addonEnabled(after, id) && !(before && addonEnabled(before, id)) && !addonShipped(id, KIT_VERSION))
    .map((id) => `${addonNotShippedMessage(id)} 대회 시트와 사이트에 반영하는 계획(M3)은 이 add-on을 켠 설정을 거절합니다.`);
}

/** Writes event.json, then _config.json (the base the next plan diffs against), each through a temp file and rename. */
export function writeApplied(dir: string, config: ResolvedConfig, revision: number, now: Date): AppliedConfig {
  const out = path.join(dir, APPLIED_DIR);
  mkdirSync(out, { recursive: true });
  const eventJson = buildEventJson(config);
  const applied: AppliedConfig = {
    kind: "_config",
    schema: 1,
    revision,
    config_hash: hashOf(config),
    public_hash: eventJson.config_hash,
    kit_version: KIT_VERSION,
    applied_at: now.toISOString(),
    config,
  };
  const write = (name: string, data: unknown) => {
    const file = path.join(out, name);
    writeFileSync(`${file}.tmp`, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  };
  write("event.json", { revision, ...eventJson });
  write("_config.json", applied);
  return applied;
}
