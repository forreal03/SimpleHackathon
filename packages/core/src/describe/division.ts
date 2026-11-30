// Sentences for a division result (design doc 7.7). The runtime returns rule names and counts only;
// the site and this function fill the same templates (src/i18n/rules.<lang>.json). The sentences
// count members and name question keys and operators, never anyone's answer or email.
import en from "../i18n/rules.en.json" with { type: "json" };
import ko from "../i18n/rules.ko.json" with { type: "json" };
import type { DivisionReason, DivisionResult } from "../runtime/types.js";
import { fmt, hasOwn } from "../runtime/util.js";

export type Lang = "ko" | "en";
export type RuleKey = keyof typeof ko;
export const RULE_TEMPLATES: Readonly<Record<Lang, Readonly<Record<RuleKey, string>>>> = { ko, en };

export interface DivisionContext {
  /** Division names by id, in the requested language. */
  names: Readonly<Record<string, string>>;
  /** Division ids open in the track, in order (for "divisions you can choose"). */
  open: readonly string[];
}

export interface DivisionText {
  /** One sentence per judged division. */
  reasons: string[];
  /** Why the team cannot be locked, or null. */
  problem: string | null;
}

export function describeDivision(result: DivisionResult, ctx: DivisionContext, lang: Lang = "ko"): DivisionText {
  const t = RULE_TEMPLATES[lang];
  const name = (id: string) => (hasOwn(ctx.names, id) ? ctx.names[id]! : id);
  const reasons = result.reasons.map((r) => describeReason(r, name(r.division), lang));
  const args = { division: result.reasons.length === 1 ? name(result.reasons[0]!.division) : "", divisions: ctx.open.map(name).join(", ") };
  return { reasons, problem: result.problem === null ? null : fmt(t[`division.problem.${result.problem}`], args) };
}

/** One reason: the rule's sentence, then the failed checks as "question"(op) when it did not hold. */
export function describeReason(r: DivisionReason, division: string, lang: Lang = "ko"): string {
  const t = RULE_TEMPLATES[lang];
  const order = r.pick ? t[`division.pick.${r.pick.order}`] : "";
  const args = { division, total: r.total, passed: r.passed, k: r.k ?? "", pct: r.ratio_ppm === null ? "" : String(r.ratio_ppm / 10000), by: r.pick?.by ?? "", order };
  let key: RuleKey;
  if (r.rule === "leader") key = r.total === 0 ? "division.leader.none" : r.ok ? "division.leader.ok" : "division.leader.fail";
  else if (r.rule === "pick") key = r.total === 0 ? "division.pick.none" : "division.pick";
  else if (r.rule === "individual") key = r.ok ? "division.individual.ok" : "division.individual.fail";
  else key = r.total === 0 ? "division.empty" : (`division.${r.rule}` as RuleKey);
  const text = fmt(hasOwn(t, key) ? t[key] : t["division.empty"], args);
  const checks = r.failed.filter((f) => f.field !== null).map((f) => `"${f.field}"(${f.op})`);
  return r.ok || checks.length === 0 ? text : `${text}. ${fmt(t["division.failed"], { list: checks.join(", ") })}`;
}
