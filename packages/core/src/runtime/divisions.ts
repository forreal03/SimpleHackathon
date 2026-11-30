// Team quantifiers, division resolution and frozen division records (design doc 7.4–7.6). Results
// carry rule names and counts only; sentences are made outside the runtime from i18n templates (7.7).
import { DATE_RE, NUMBER_RE, evaluateCondition, guardCondition } from "./conditions.js";
import { EngineError } from "./errors.js";
import { ENGINE_MESSAGES } from "./messages.js";
import type { Cond, CondFailure, DivisionAsOf, DivisionDef, DivisionInput, DivisionProblem, DivisionReason, DivisionRecord, DivisionResult, DivisionReview, PickRule, QuantifierResult, TeamMember, TeamRule } from "./types.js";
import { fmt, hasOwn, isId } from "./util.js";

/** Team rules: the only registry (DIV-10); config cannot add to it. */
export const TEAM_RULES: readonly string[] = ["all_members", "any_member", "no_member", "majority", "leader", "at_least", "at_most", "ratio", "pick"];
export const MAX_MEMBERS = 50;

/** Whether a team meets `when` under `rule`. A team without members meets no rule (D42). */
export function teamRuleHolds(rule: TeamRule, when: Cond, members: readonly TeamMember[]): QuantifierResult {
  checkMembers(members);
  guardCondition(when);
  const name = ruleName(rule);
  const x = typeof rule === "string" ? 0 : (rule as Record<string, number>)[name]!;
  const judged = name === "leader" ? members.filter((m) => m.role === "leader") : name === "pick" ? picked((rule as { pick: PickRule }).pick, members) : members;
  const results = judged.map((m) => evaluateCondition(when, m.person));
  const [p, n, R] = [results.filter((r) => r.ok).length, judged.length, Math.round(x * 1000000)];
  // [holds, need] per rule (design doc 7.4); ratio compares integers, R = round(x × 1000000) (D43).
  const table: Record<string, [boolean, number]> = { all_members: [p === n, n], any_member: [p >= 1, 1], no_member: [p === 0, 0], at_least: [p >= x, x], at_most: [p <= x, x],
    ratio: [p * 1000000 >= R * n, Math.ceil((R * n) / 1000000)], majority: [p * 2 > n, Math.floor(n / 2) + 1], leader: [p === n, n], pick: [p === n, n] };
  const failed: CondFailure[] = [];
  for (const f of results.flatMap((r) => r.failed)) if (!failed.some((g) => g.path === f.path && g.field === f.field && g.op === f.op)) failed.push(f);
  return { ok: n > 0 && table[name]![0], rule: name, passed: p, total: n, need: table[name]![1], failed };
}

/** Which division a team is in now: override, else auto (first that fits) or declared (design doc 7.5). */
export function resolveDivision(input: DivisionInput): DivisionResult {
  const { track, override, declared } = input;
  const open = track.divisions;
  if (override && !(typeof override.reason === "string" && override.reason.length >= 1 && override.reason.length <= 500)) throw new EngineError("E_INPUT", ["override.reason", ENGINE_MESSAGES.OVERRIDE_REASON]);
  if (open.length === 0) return result(null, "none", [], null);
  if (override) {
    const { reasons } = resolveDivision({ ...input, override: null });
    return result(open.indexOf(override.division) >= 0 ? override.division : null, "override", reasons, open.indexOf(override.division) >= 0 ? null : "OVERRIDE_NOT_OPEN");
  }
  if (track.division_mode === "auto") {
    const reasons: DivisionReason[] = [];
    for (const id of open) if (reasons.push(judge(id, input)) && reasons[reasons.length - 1]!.ok) return result(id, "auto", reasons, null);
    return result(null, "auto", reasons, "NO_MATCH");
  }
  if (track.division_mode !== "declared") throw new EngineError("E_CONFIG", ["division_mode", ENGINE_MESSAGES.DIVISION_MODE]);
  if (!declared || open.indexOf(declared) < 0) return result(null, "declared", [], declared ? "DECLARED_NOT_OPEN" : "NOT_DECLARED");
  const reason = judge(declared, input);
  return result(reason.ok ? declared : null, "declared", [reason], reason.ok ? null : "DECLARED_NOT_MET");
}

/** The record kept when a team's division is fixed at `as_of` (design doc 7.6), even when nothing fits. */
export function freezeDivision(input: DivisionInput, as_of: DivisionAsOf, at: string, rule_revision: number): DivisionRecord {
  const { division, ok, reasons, source } = resolveDivision(input);
  return { division, ok, reasons, members: input.members.map((m) => m.id).sort(), as_of, at, rule_revision, source, override_reason: input.override ? input.override.reason : null };
}

/** What staff should look at again for a frozen team (DIV-5). */
export function divisionNeedsReview(record: DivisionRecord, input: DivisionInput): DivisionReview {
  const reasons: DivisionReview["reasons"] = [];
  if (input.members.map((m) => m.id).sort().join("\n") !== record.members.slice().sort().join("\n")) reasons.push("MEMBERS_CHANGED");
  if (record.source === "override" && (record.division === null || input.track.divisions.indexOf(record.division) < 0)) reasons.push("OVERRIDE_NOT_OPEN");
  if (record.source === "auto" || record.source === "declared") {
    const now = resolveDivision({ ...input, override: null });
    if (now.division !== record.division) reasons.push("DIVISION_CHANGED");
    if (!record.ok || !now.ok) reasons.push("NOT_ELIGIBLE");
  }
  return { review: reasons.length > 0, reasons };
}

function result(division: string | null, source: DivisionResult["source"], reasons: DivisionReason[], problem: DivisionProblem | null): DivisionResult {
  return { division, ok: problem === null, source, reasons, problem };
}

/** One division judged for the team: the quantifier, or `when` alone for an individual track (D45). */
function judge(id: string, input: DivisionInput): DivisionReason {
  const def: DivisionDef | undefined = hasOwn(input.divisions, id) ? input.divisions[id] : undefined;
  if (!def) throw new EngineError("E_CONFIG", [`divisions.${id}`, fmt(ENGINE_MESSAGES.DIVISION_UNDEFINED, { id })]);
  const single = input.track.unit === "individual" && (checkMembers(input.members), true);
  if (single && input.members.length !== 1) throw new EngineError("E_INPUT", ["members", ENGINE_MESSAGES.INDIVIDUAL_MEMBERS]);
  const r = single ? evaluateCondition(def.when, input.members[0]!.person) : null;
  const q = r ? { ok: r.ok, rule: "individual", passed: r.ok ? 1 : 0, total: 1, need: 1, failed: r.failed } : teamRuleHolds(def.team_rule, def.when, input.members);
  const arg = typeof def.team_rule === "object" ? (def.team_rule as Record<string, unknown>)[q.rule] : null;
  const pick = q.rule === "pick" ? (arg as PickRule) : null;
  const k = q.rule === "at_least" || q.rule === "at_most" ? (arg as number) : null;
  const ratio_ppm = q.rule === "ratio" ? Math.round((arg as number) * 1000000) : null;
  return { division: id, ok: q.ok, rule: q.rule, k, ratio_ppm, pick: pick && { by: pick.by, order: pick.order }, passed: q.passed, total: q.total, need: q.need, failed: q.failed };
}

/** Checks the rule's shape (design doc 7.4) and gives its name; a broken rule is a config error. */
function ruleName(rule: TeamRule): string {
  const obj = typeof rule === "object" && rule !== null && Object.keys(rule).length === 1 ? (rule as Record<string, unknown>) : null;
  const name = typeof rule === "string" ? rule : obj ? Object.keys(obj)[0]! : "";
  const v = obj ? obj[name] : undefined;
  const p = v as PickRule;
  const shapes: Record<string, boolean> = { at_least: Number.isInteger(v) && (v as number) >= 1, at_most: Number.isInteger(v) && (v as number) >= 0,
    ratio: typeof v === "number" && v > 0 && v <= 1, pick: typeof v === "object" && v !== null && typeof p.by === "string" && (p.order === "max" || p.order === "min") };
  if (TEAM_RULES.indexOf(name) < 0 || (obj ? shapes[name] !== true : hasOwn(shapes, name))) throw new EngineError("E_CONFIG", ["team_rule", ENGINE_MESSAGES.TEAM_RULE]);
  return name;
}

/** pick: everyone holding the largest (max) or smallest (min) `by` value; people without one are left out (D44). */
function picked(pick: PickRule, members: readonly TeamMember[]): TeamMember[] {
  const valued = members.map((m) => ({ m, v: pickValue(pick, hasOwn(m.person.answers, pick.by) ? m.person.answers[pick.by] : null) })).filter((x) => x.v !== null);
  const best = valued.reduce<number | string | null>((b, { v }) => (b === null || (pick.order === "max" ? v! > b : v! < b) ? v : b), null);
  return valued.filter((x) => x.v === best).map((x) => x.m);
}

/** rank: position in the options (later is larger); date: "YYYY-MM-DD"; number (default): a number or numeric text. */
function pickValue(pick: PickRule, raw: unknown): number | string | null {
  const rank = typeof raw === "string" && pick.rank ? pick.rank.indexOf(raw) : -1;
  if (pick.kind === "rank" || pick.kind === "date") return pick.kind === "rank" ? (rank >= 0 ? rank : null) : typeof raw === "string" && DATE_RE.test(raw) ? raw : null;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : typeof raw === "string" && NUMBER_RE.test(raw) ? Number(raw) : null;
}

function checkMembers(members: readonly TeamMember[]): void {
  if (!Array.isArray(members) || members.length > MAX_MEMBERS) throw new EngineError("E_INPUT", ["members", ENGINE_MESSAGES.MEMBERS]);
  const bad = members.findIndex((m, i) => !isId(m.id) || members.findIndex((o) => o.id === m.id) !== i);
  if (bad >= 0) throw new EngineError("E_INPUT", [`members[${bad}].id`, ENGINE_MESSAGES.MEMBER_ID]);
}
