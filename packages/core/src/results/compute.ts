// Scores, ranks and prizes of an event from raw scores (SPEC 7.2, 7.4; design doc 4–6): the staged
// form (rubrics, stages, final) with gates, normalization, advancement and bonuses, and the single-stage
// shorthand as stage "main". Each stage is scored by the runtime's computeTeamScores; this module adds
// what lies between stages and around ranking: who enters, who is left out and why, who advances, the
// tie and unscored rules that block publishing, and staff decisions (exclude, tie_order).
// Results are computed in the MCP server only (SPEC 7.5), so this is Node code.
import { addonEnabled } from "../addons/registry.js";
import { compileScoring, toCriteria } from "../build/event-json.js";
import type { ResolvedConfig, RubricCriterionConfig } from "../config/schema.js";
import { compileFormula } from "../formula/parse.js";
import { teamRuleHolds } from "../runtime/divisions.js";
import { rankGroupKey, rankTeams } from "../runtime/ranking.js";
import { aggregate, computeTeamScores, criterionMax, maxTotal, overrideApplies, scoringVariables, type ExtraVars } from "../runtime/scoring.js";
import { allocatePrizes, inPool, normalizePrizes, type PrizeDecision, type PrizeResult, type Unresolved } from "./prizes.js";
import type { CompiledFormula, Criterion, JudgeAggregate, JudgeSheet, RankGroupKey, ScoringConfig, ScoringOverride, TeamMember, TeamRef, TeamRule, TeamScore, TeamVotes } from "../runtime/types.js";
import { roundHalfAway } from "../runtime/util.js";

export type GateRule = "all" | "majority" | "any";

/** One stage, ready to score: the runtime config of its score criteria and what the runtime does not know. */
export interface StagePlan {
  id: string;
  scoring: ScoringConfig;
  /** Gate leaf keys per rubric id; the team's rubric comes from `rubricOf`. */
  gates: Record<string, string[]>;
  /** Per rubric id, the leaf scales when the rubric normalizes them (scale_normalize), else absent. */
  scales: Record<string, Record<string, [number, number]>>;
  rubricOf: (team: TeamRef) => string;
  gateRule: GateRule | null;
  normalize: { method: "none" | "zscore" | "minmax"; minEntries: number };
  /** Judges each team should have (FEWER_JUDGES when fewer are counted and there are no assignments). */
  judgesPerProject?: number;
  advance: { top_n?: number; top_percent?: number; min_score?: number; per: RankGroupKey[] } | null;
  /** The base rubric's score criteria (for `<stage>.crit.*` variables). */
  criteria: Criterion[];
  /** Formula variables a team has in this stage (formula prizes of the last stage compile with them). */
  variables: string[];
}

export interface ScoringPlan {
  form: "shorthand" | "staged";
  stages: StagePlan[];
  unresolvedTie: "manual" | "share";
}

export interface PlanError {
  path: string;
  message: string;
}

const SHORT_STAGE = "main";

/** The stage each bonus belongs to: its `stage`, or the only stage. Unknown or missing stages are V17's to report. */
export function bonusStages(resolved: ResolvedConfig): Record<string, string | null> {
  const ids = resolved.scoring.stages?.map((s) => s.id) ?? [SHORT_STAGE];
  return Object.fromEntries(Object.entries(resolved.bonuses).map(([id, b]) => [id, b.stage ?? (ids.length === 1 ? ids[0]! : null)]));
}

/** Formula variables a stage's own score has besides its criteria: `bonus` when bonuses point at it. */
function hasBonus(resolved: ResolvedConfig, stage: string): boolean {
  return Object.values(bonusStages(resolved)).includes(stage);
}

/** `<stage>.judge` etc. of every stage before `index` (design doc 3.1). */
export function earlierStageVars(resolved: ResolvedConfig, plans: readonly { id: string; criteria: Criterion[] }[], index: number): string[] {
  const out: string[] = [];
  for (const p of plans.slice(0, index)) {
    out.push(`${p.id}.judge`, `${p.id}.judges`, `${p.id}.max_total`);
    for (const k of nodeKeys(p.criteria)) out.push(`${p.id}.crit.${k}`);
    for (const k of nodeKeys(p.criteria)) out.push(`${p.id}.critmax.${k}`);
    if (hasBonus(resolved, p.id)) out.push(`${p.id}.bonus`);
  }
  return out;
}

function nodeKeys(criteria: readonly Criterion[]): string[] {
  return criteria.flatMap((c) => [c.key, ...nodeKeys(c.children ?? [])]);
}

/** A rubric's score tree as runtime criteria, its top-level gate leaves, and its leaf scales when it normalizes them. */
export function rubricCriteria(rubric: NonNullable<ResolvedConfig["scoring"]["rubrics"]>[string]): { criteria: Criterion[]; gates: string[]; scales: Record<string, [number, number]> | null } {
  const scales: Record<string, [number, number]> = {};
  const convert = (c: RubricCriterionConfig): Criterion => {
    const children = (c.children ?? []).filter((x) => x.type !== "gate").map(convert);
    if (children.length > 0) return { key: c.key, name: c.name, weight: c.weight ?? 1, children };
    const min = c.min ?? rubric.scale.min;
    const max = c.max ?? rubric.scale.max ?? 0;
    if (rubric.scale_normalize) {
      scales[c.key] = [min, max];
      return { key: c.key, name: c.name, weight: c.weight ?? 1, min: 0, max: 1 };
    }
    return { key: c.key, name: c.name, weight: c.weight ?? 1, min, max };
  };
  return {
    criteria: rubric.criteria.filter((c) => c.type !== "gate").map(convert),
    gates: rubric.criteria.filter((c) => c.type === "gate").map((c) => c.key),
    scales: rubric.scale_normalize ? scales : null,
  };
}

const judgeAggregate = (a: { method: JudgeAggregate["method"]; trim?: number }): JudgeAggregate => (a.method === "trimmed_mean" ? { method: a.method, trim: a.trim ?? 1 } : { method: a.method });

/** The stages of `resolved`, compiled, or every problem found while compiling (check reports them with more detail). */
export function compilePlan(resolved: ResolvedConfig): { plan: ScoringPlan; errors: [] } | { plan: null; errors: PlanError[] } {
  const s = resolved.scoring;
  const popular = addonEnabled(resolved, "popular_vote");
  if (!s.rubrics || !s.stages) {
    const { scoring, errors } = compileScoring(resolved);
    if (!scoring) return { plan: null, errors };
    const trees = [s.criteria, ...s.overrides.map((o) => o.criteria ?? [])].map((t) => toCriteria(t)).flat();
    const variables = scoringVariables(trees, popular);
    const stage: StagePlan = { id: SHORT_STAGE, scoring, gates: {}, scales: {}, rubricOf: () => SHORT_STAGE, gateRule: null, normalize: { method: "none", minEntries: 5 }, advance: null, criteria: scoring.criteria, variables };
    return { plan: { form: "shorthand", stages: [stage], unresolvedTie: s.unresolved_tie }, errors: [] };
  }

  const rubrics = s.rubrics;
  const errors: PlanError[] = [];
  const trees: Record<string, ReturnType<typeof rubricCriteria>> = {};
  for (const [id, r] of Object.entries(rubrics)) trees[id] = rubricCriteria(r);
  const tree = (id: string, path: string) => {
    const t = Object.hasOwn(trees, id) ? trees[id] : undefined;
    if (!t) errors.push({ path, message: `루브릭 "${id}"가 scoring.rubrics에 없습니다.` });
    return t ?? { criteria: [], gates: [], scales: null };
  };
  const final: NonNullable<ResolvedConfig["scoring"]["final"]> | Record<string, never> = s.final ?? {};
  const formulaSource = final.formula !== undefined ? final.formula : s.formula;
  const tieBreak = final.tie_break ?? s.tie_break;
  const precision = final.precision ?? s.precision;
  const rankGroups = final.rank_groups ?? s.rank_groups;
  const last = s.stages.length - 1;
  if (final.stage !== undefined && final.stage !== s.stages[last]!.id) errors.push({ path: "scoring.final.stage", message: "scoring.final.stage는 마지막 단계여야 합니다." });

  const plans: StagePlan[] = [];
  s.stages.forEach((st, i) => {
    const at = `scoring.stages[${i}]`;
    const base = tree(st.rubric, `${at}.rubric`);
    const overrides: ScoringOverride[] = st.overrides.map((o, k) => {
      const out: ScoringOverride = { when: { ...o.when } };
      if (o.rubric !== undefined) out.criteria = tree(o.rubric, `${at}.overrides[${k}].rubric`).criteria;
      if (o.aggregate !== undefined) out.judgeAggregate = judgeAggregate(o.aggregate);
      if (o.require_complete !== undefined) out.requireComplete = o.require_complete;
      return out;
    });
    const allTrees = [base.criteria, ...overrides.map((o) => o.criteria ?? [])].flat();
    const allowed = [...scoringVariables(allTrees, popular && i === last), ...earlierStageVars(resolved, plans, i), ...(hasBonus(resolved, st.id) ? ["bonus"] : [])];
    const compile = (source: string, path: string): CompiledFormula => {
      const result = compileFormula(source, allowed);
      if (result.ok) return { source, ast: result.ast };
      for (const e of result.errors) errors.push({ path, message: e.message });
      return { source, ast: { k: "n", v: 0 } };
    };
    if (i === last) {
      final.overrides?.forEach((o, k) => {
        const out: ScoringOverride = { when: { ...o.when } };
        const fat = `scoring.final.overrides[${k}]`;
        if (o.formula !== undefined) out.formula = o.formula === null ? null : compile(o.formula, `${fat}.formula`);
        if (o.tie_break !== undefined) out.tieBreak = o.tie_break.map((t, n) => compile(t, `${fat}.tie_break[${n}]`));
        if (o.precision !== undefined) out.precision = o.precision;
        overrides.push(out);
      });
    }
    const scoring: ScoringConfig = {
      criteria: base.criteria,
      inputStep: rubrics[st.rubric]?.scale_normalize ? 0 : (rubrics[st.rubric]?.scale.step ?? 0.01),
      judgeAggregate: judgeAggregate(st.aggregate),
      requireComplete: st.require_complete,
      components: { judge: 1 },
      popularNormalize: { method: "share_of_max" },
      formula: i === last && formulaSource ? compile(formulaSource, final.formula !== undefined ? "scoring.final.formula" : "scoring.formula") : null,
      precision,
      tieBreak: i === last ? tieBreak.map((t, n) => compile(t, `scoring.final.tie_break[${n}]`)) : [],
      rankGroups: [...rankGroups],
      overrides,
    };
    const rubricIds = [st.rubric, ...st.overrides.map((o) => o.rubric).filter((r): r is string => r !== undefined)];
    const gates: Record<string, string[]> = {};
    const scales: Record<string, Record<string, [number, number]>> = {};
    for (const r of rubricIds) {
      gates[r] = tree(r, `${at}.rubric`).gates;
      const sc = tree(r, `${at}.rubric`).scales;
      if (sc) scales[r] = sc;
    }
    const anyGate = rubricIds.some((r) => (gates[r] ?? []).length > 0);
    plans.push({
      id: st.id,
      scoring,
      gates,
      scales,
      rubricOf: (team) => {
        let r = st.rubric;
        for (const o of st.overrides) if (o.rubric !== undefined && overrideApplies(o.when, team.track, team.division)) r = o.rubric;
        return r;
      },
      gateRule: st.gate_rule ?? (anyGate ? "majority" : null),
      normalize: { method: st.normalize.method, minEntries: st.normalize.min_entries },
      ...(st.judges_per_project !== undefined ? { judgesPerProject: st.judges_per_project } : {}),
      advance: i === last ? null : st.advance ? { ...st.advance, per: [...st.advance.per] } : null,
      criteria: base.criteria,
      variables: allowed,
    });
  });
  if (errors.length > 0) return { plan: null, errors };
  return { plan: { form: "staged", stages: plans, unresolvedTie: final.unresolved_tie ?? s.unresolved_tie }, errors: [] };
}

// ── input and output ──────────────────────────────────────────────────────────────────────────

export interface ResultsTeam extends TeamRef {
  /** Whether the team handed in its final submission. Default true; with the submit module on, false leaves it out (SPEC 7.4). */
  submitted?: boolean;
  /** Members with their answers, for bonuses and prize eligibility. Without them neither is given (MEMBERS_MISSING). */
  members?: TeamMember[] | null;
  /** Ids of the opt-in prizes the team applied for when it submitted. */
  opt_ins?: string[];
}

/** A raw score sheet; `stage` defaults to the only stage, or the last one. */
export interface ResultsSheet extends JudgeSheet {
  stage?: string;
}

/** Staff decisions with a reason (design doc 6.3), as far as this engine applies them. */
export type ResultsDecision =
  | { kind: "exclude"; team: string; scope: "all" | "prizes"; reason: string }
  | { kind: "tie_order"; pool: string; teams: string[]; reason: string }
  | PrizeDecision;

export interface ResultsInput {
  teams: readonly ResultsTeam[];
  sheets: readonly ResultsSheet[];
  votes?: TeamVotes | null;
  decisions?: readonly ResultsDecision[];
}

export type TeamStatus = "EXCLUDED" | "NOT_SUBMITTED" | "GATE_FAILED" | "UNSCORED" | "DIVISION_MISSING";

export interface GateResult {
  judged: boolean;
  passed: boolean;
  yes: number;
  no: number;
}

export interface StageTeamResult {
  team: string;
  judge: number;
  judges: number;
  bonus: number;
  score: number;
  gate: GateResult | null;
  status: TeamStatus | null;
  /** Null on the last stage. */
  advanced: boolean | null;
  advance_reason: null | "RANK" | "BELOW_CUTOFF" | TeamStatus;
}

export interface FinalTeamResult {
  id: string;
  track: string;
  division: string | null;
  group: string;
  rank: number | null;
  score: number;
  judge: number;
  judges: number;
  bonus: number;
  tie_break: number[];
  votes: number | null;
  excluded: TeamStatus | null;
  /** Left out of prizes by an exclude(prizes) decision, still ranked. */
  no_prizes: boolean;
  warnings: string[];
}


export interface ResultsWarning {
  code: string;
  severity: "warning" | "info";
  team?: string;
  judge?: string;
  prize?: string;
  stage?: string;
  message: string;
}

export type BlockingCode = "UNRESOLVED_TIE" | "UNSCORED" | "MANUAL_PRIZE_PENDING" | "PRIZE_UNFILLED" | "VOTES_MISSING" | "DIVISION_MISSING";
export interface Blocking {
  code: BlockingCode;
  team?: string;
  prize?: string;
  teams?: string[];
  message: string;
}

export interface ResultsComputation {
  form: "shorthand" | "staged";
  stages: { id: string; teams: StageTeamResult[] }[];
  /** Rank-group order, ranked teams first inside each group. */
  final: FinalTeamResult[];
  prizes: PrizeResult[];
  /** Boundary ties staff must order (tie_order) before publishing, under unresolved_tie: manual. */
  unresolved: Unresolved[];
  decisions: { applied: ResultsDecision[]; stale: { decision: ResultsDecision; reason: string }[] };
  warnings: ResultsWarning[];
  blocking: Blocking[];
  publishable: boolean;
  /** Input rows left out and why (Korean). */
  problems: string[];
}

// ── computation ───────────────────────────────────────────────────────────────────────────────

/** Population standard deviation, two passes in the given order (design doc 4.7). */
function popSd(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / xs.length);
}
const meanOf = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Computes every stage, the final ranking and the track prize tables of `resolved` from `input`.
 * Throws only on a config check would refuse (compile errors are returned as problems).
 */
export function computeResults(resolved: ResolvedConfig, input: ResultsInput): ResultsComputation {
  const out: ResultsComputation = { form: "shorthand", stages: [], final: [], prizes: [], unresolved: [], decisions: { applied: [], stale: [] }, warnings: [], blocking: [], publishable: false, problems: [] };
  const compiled = compilePlan(resolved);
  if (!compiled.plan) {
    out.problems = compiled.errors.map((e) => `${e.path}: ${e.message}`);
    return out;
  }
  const plan = compiled.plan;
  out.form = plan.form;
  const decisions = input.decisions ?? [];
  const excludedAll = new Set(decisions.filter((d) => d.kind === "exclude" && d.scope === "all").map((d) => (d as { team: string }).team));
  const excludedPrizes = new Set(decisions.filter((d) => d.kind === "exclude" && d.scope === "prizes").map((d) => (d as { team: string }).team));
  // Input checks (design doc 6.8): a team of an unknown track is left out, an unknown division becomes none, and a
  // team without a division in a track that has divisions blocks publishing (DIVISION_MISSING, D78).
  const missingDivision = new Set<string>();
  const teams: ResultsTeam[] = [];
  for (const t0 of input.teams) {
    const track = Object.hasOwn(resolved.tracks, t0.track) ? resolved.tracks[t0.track]! : null;
    if (!track) {
      out.warnings.push({ code: "TEAM_UNKNOWN_TRACK", severity: "warning", team: t0.id, message: `팀 ${t0.id}의 트랙 "${t0.track}"가 설정에 없어 결과에서 뺐습니다.` });
      continue;
    }
    let t = t0;
    if (t.division !== null && !track.divisions.includes(t.division)) {
      out.warnings.push({ code: "DIVISION_INVALID", severity: "warning", team: t.id, message: `팀 ${t.id}의 부문 "${t.division}"가 트랙에서 열리지 않아 부문 없음으로 봤습니다.` });
      t = { ...t, division: null };
    }
    if (t.division === null && track.divisions.length > 0) {
      const message = `팀 ${t.id}의 부문이 정해지지 않았습니다. 부문을 정하기 전에는 결과를 공개할 수 없습니다.`;
      out.warnings.push({ code: "DIVISION_MISSING", severity: "warning", team: t.id, message });
      out.blocking.push({ code: "DIVISION_MISSING", team: t.id, message });
      missingDivision.add(t.id);
    }
    teams.push(t);
  }
  const known = new Set(teams.map((t) => t.id));
  for (const d of decisions) {
    if (d.kind === "exclude") {
      if (known.has(d.team)) out.decisions.applied.push(d);
      else out.decisions.stale.push({ decision: d, reason: "팀이 결과 계산에 없습니다." });
    }
  }

  // Who enters the first stage.
  const submitOn = resolved.modules.submit;
  const leftOut: FinalTeamResult[] = [];
  let entrants: ResultsTeam[] = [];
  for (const t of teams) {
    const status: TeamStatus | null = excludedAll.has(t.id) ? "EXCLUDED" : submitOn && t.submitted === false ? "NOT_SUBMITTED" : null;
    if (status === "NOT_SUBMITTED") out.warnings.push({ code: "NOT_SUBMITTED", severity: "info", team: t.id, message: `팀 ${t.id}은 최종 제출이 없어 결과 계산에서 뺐습니다.` });
    if (status) leftOut.push(emptyFinal(t, status, plan));
    else entrants.push(t);
  }
  const membersOf = new Map(teams.map((t) => [t.id, t.members ?? null]));
  const stageIds = plan.stages.map((p) => p.id);
  const defaultStage = stageIds[stageIds.length - 1]!;
  // Sheets the stage cannot count (design doc 4.3, ROW_*). Assignments and epochs (ROW_UNASSIGNED, ROW_STALE)
  // come with the judging sheet (M4); the sample has neither.
  const rowWarning = (code: string, sheet: ResultsSheet, why: string) =>
    out.warnings.push({ code, severity: "warning", team: sheet.team, judge: sheet.judge, ...(sheet.stage ? { stage: sheet.stage } : {}), message: `원점수 행을 집계에서 뺐습니다: ${why}.` });
  for (const sheet of input.sheets) {
    if (sheet.stage !== undefined && !stageIds.includes(sheet.stage)) rowWarning("ROW_UNKNOWN_STAGE", sheet, `단계 ${sheet.stage}가 설정에 없습니다`);
    else if (!known.has(sheet.team) && !input.teams.some((t) => t.id === sheet.team)) rowWarning("ROW_UNKNOWN_TEAM", sheet, `팀 ${sheet.team}이 입력 팀이 아닙니다`);
  }

  const earlier: Map<string, Record<string, number>> = new Map();
  let finalScores: TeamScore[] = [];
  type FinalInputs = { entrants: ResultsTeam[]; sheets: JudgeSheet[]; votes: TeamVotes | null; extra: ExtraVars };
  let finalInputs = null as FinalInputs | null;
  let finalStage: StageTeamResult[] = [];
  plan.stages.forEach((st, i) => {
    const isLast = i === plan.stages.length - 1;
    const ids = new Set(entrants.map((t) => t.id));
    const entrantById = new Map(entrants.map((t) => [t.id, t]));
    const mine = input.sheets.filter((s) => (s.stage ?? defaultStage) === st.id && known.has(s.team) && !excludedAll.has(s.team));
    for (const s of mine) {
      const team = entrantById.get(s.team);
      if (!team) {
        if (!leftOut.some((l) => l.id === s.team)) rowWarning("ROW_NOT_ENTRANT", s, `팀 ${s.team}은 ${st.id} 단계의 참가 팀이 아닙니다`);
        continue;
      }
      const leaves = new Set(allNodes(criteriaFor(st.scoring, team)).filter((c) => !c.children?.length).map((c) => c.key));
      for (const key of Object.keys(s.scores)) if (!leaves.has(key) && !(st.gates[st.rubricOf(team)] ?? []).includes(key)) rowWarning("ROW_UNKNOWN_CRITERION", s, `"${key}"은 팀 ${s.team}의 루브릭에 없는 기준입니다`);
    }
    const sheets = mine.filter((s) => ids.has(s.team)).map((s) => scaled(st, entrants, s));
    const bonuses = new Map(entrants.map((t) => [t.id, bonusFor(resolved, st.id, t, membersOf.get(t.id) ?? null, out)]));
    const normalized = normalizeJudges(st, entrants, sheets, out);
    const extra: ExtraVars = {
      names: [...earlierStageVars(resolved, plan.stages, i), ...(hasBonus(resolved, st.id) ? ["bonus"] : [])],
      values: (id) => ({ ...(earlier.get(id) ?? {}), bonus: bonuses.get(id) ?? 0, ...(normalized.has(id) ? { judge: normalized.get(id)! } : {}) }),
    };
    const scores = computeTeamScores(st.scoring, entrants, sheets, isLast && addonEnabled(resolved, "popular_vote") ? (input.votes ?? {}) : null, extra);
    const results: StageTeamResult[] = scores.map((sc, k) => {
      const team = entrants[k]!;
      const judge = normalized.get(team.id) ?? sc.judge;
      const bonus = bonuses.get(team.id) ?? 0;
      // Without a formula the score is judge + bonus (the shorthand keeps its weighted sum and adds bonus).
      if (!formulaFor(st.scoring, team)) {
        const base = plan.form === "shorthand" ? sc.rawScore : judge;
        sc.rawScore = base + bonus;
        sc.score = roundHalfAway(sc.rawScore, precisionFor(st.scoring, team));
      }
      const gate = gateFor(st, team, input.sheets.filter((s) => (s.stage ?? defaultStage) === st.id && s.team === team.id), sc.unscored, out);
      // A gate-only rubric has no score leaves: a team whose gates were judged is scored (design doc D77).
      const gateOnly = criteriaFor(st.scoring, team).length === 0;
      const unscored = gateOnly ? !gate?.judged : sc.unscored;
      const status: TeamStatus | null = gate && gate.judged && !gate.passed ? "GATE_FAILED" : unscored ? "UNSCORED" : null;
      if (st.judgesPerProject !== undefined && !unscored && sc.judges < st.judgesPerProject) {
        out.warnings.push({ code: "FEWER_JUDGES", severity: "warning", team: team.id, stage: st.id, message: `팀 ${team.id}은 심사위원 ${st.judgesPerProject}명 기준인데 ${sc.judges}명만 집계되었습니다.` });
      }
      // A team without a division cannot advance in a division group (design doc 4.8, D78).
      const noDivision = !status && !isLast && missingDivision.has(team.id) && st.advance?.per.includes("division");
      return { team: team.id, judge, judges: sc.judges, bonus, score: sc.score, gate, status: noDivision ? ("DIVISION_MISSING" as const) : status, advanced: isLast ? null : false, advance_reason: null };
    });
    for (const [k, sc] of scores.entries()) {
      const r = results[k]!;
      const vars: Record<string, number> = { ...(earlier.get(sc.id) ?? {}), [`${st.id}.judge`]: r.judge, [`${st.id}.judges`]: r.judges, [`${st.id}.max_total`]: maxTotal(st.criteria), [`${st.id}.bonus`]: r.bonus };
      for (const c of allNodes(st.criteria)) {
        vars[`${st.id}.crit.${c.key}`] = sc.crit[c.key] ?? 0;
        vars[`${st.id}.critmax.${c.key}`] = criterionMax(c);
      }
      earlier.set(sc.id, vars);
    }
    if (!isLast) {
      advance(st, entrants, results);
      entrants = entrants.filter((_, k) => results[k]!.advanced);
    } else {
      finalScores = scores;
      finalInputs = { entrants: entrants.slice(), sheets, votes: isLast && addonEnabled(resolved, "popular_vote") ? (input.votes ?? {}) : null, extra };
      finalStage = results;
    }
    out.stages.push({ id: st.id, teams: results.slice().sort((a, b) => byId(a.team, b.team)) });
  });

  // Final ranking: teams with a status keep rank null; tie_order decisions settle ties in their group.
  const finalPlan = plan.stages[plan.stages.length - 1]!;
  const eligible = finalScores.filter((_, k) => finalStage[k]!.status === null).map((s) => ({ ...s, tieBreak: s.tieBreak.slice() }));
  // A tie_order names every team of one tied rank in a pool (a rank group or a prize pool, design doc 6.3).
  for (const d of decisions) {
    if (d.kind !== "tie_order") continue;
    const inThePool = rankTeams(eligible.filter((t) => inPool(d.pool, t)), []);
    const tied = inThePool.filter((t) => d.teams.includes(t.id));
    const rank = tied[0]?.rank;
    if (tied.length !== d.teams.length || tied.length < 2 || tied.some((t) => t.rank !== rank) || inThePool.filter((t) => t.rank === rank).length !== tied.length) {
      out.decisions.stale.push({ decision: d, reason: "결정에 적은 팀들이 그 순위 묶음에서 지금 같은 등수의 팀 전부가 아닙니다." });
      continue;
    }
    out.decisions.applied.push(d);
    for (const t of eligible) t.tieBreak.push(d.teams.includes(t.id) ? d.teams.length - d.teams.indexOf(t.id) : 0);
  }
  const byDivision = finalPlan.scoring.rankGroups.includes("division");
  const ranked = rankTeams(byDivision ? eligible.filter((t) => !missingDivision.has(t.id)) : eligible, finalPlan.scoring.rankGroups);

  const rankedById = new Map(ranked.map((t) => [t.id, t]));
  const stageById = new Map(finalStage.map((r) => [r.team, r]));
  const finals: FinalTeamResult[] = finalScores.map((s) => {
    const r = rankedById.get(s.id);
    const st = stageById.get(s.id)!;
    return {
      id: s.id,
      track: s.track,
      division: s.division,
      group: rankGroupKey(s, finalPlan.scoring.rankGroups),
      rank: r ? r.rank : null,
      score: s.score,
      judge: st.judge,
      judges: s.judges,
      bonus: st.bonus,
      tie_break: s.tieBreak,
      votes: s.popularVote ? s.popularVote.votes : null,
      excluded: st.status ?? (byDivision && missingDivision.has(s.id) ? "DIVISION_MISSING" : null),
      no_prizes: excludedPrizes.has(s.id),
      warnings: s.warnings,
    };
  });
  out.final = [...finals, ...leftOut].sort((a, b) => byId(a.group, b.group) || (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) || byId(a.id, b.id));

  // Prizes (SPEC 7.4, design doc 6.6): the track tables and the prize entities, in order.
  const finalStatus = new Map(finalStage.map((r) => [r.team, r.status as string | null]));
  const allocation = allocatePrizes(resolved, normalizePrizes(resolved, finalPlan.scoring.rankGroups.includes("division")), {
    teams: [...finalScores.map((s) => ({ id: s.id, track: s.track, division: s.division, status: finalStatus.get(s.id) ?? null })), ...leftOut.map((t) => ({ id: t.id, track: t.track, division: t.division, status: t.excluded }))],
    scored: eligible,
    votes: addonEnabled(resolved, "popular_vote") ? (input.votes ?? null) : null,
    members: membersOf,
    optIns: new Map(teams.map((t) => [t.id, t.opt_ins ?? []])),
    noPrizes: excludedPrizes,
    decisions: decisions.filter((d): d is PrizeDecision => d.kind === "manual_award" || d.kind === "vacate"),
    unresolvedTie: plan.unresolvedTie,
    formulaScores: (source) => {
      if (!finalInputs) return null;
      const compiled = compileFormula(source, finalPlan.variables);
      if (!compiled.ok) return null;
      const scoring: ScoringConfig = { ...finalPlan.scoring, formula: { source, ast: compiled.ast }, tieBreak: [], overrides: finalPlan.scoring.overrides.map(({ formula: _f, tieBreak: _t, ...o }) => o) };
      const ids = new Set(eligible.map((t) => t.id));
      return computeTeamScores(scoring, finalInputs.entrants, finalInputs.sheets, finalInputs.votes, finalInputs.extra).filter((t) => ids.has(t.id));
    },
  });
  out.prizes = allocation.prizes;
  out.unresolved = allocation.unresolved;
  out.blocking.push(...allocation.blocking.map((b) => ({ ...b, code: b.code as BlockingCode })));
  out.warnings.push(...allocation.warnings);
  out.decisions.applied.push(...allocation.applied);
  out.decisions.stale.push(...allocation.stale);

  // A final-stage team nobody scored blocks publishing unless judging is off (SPEC 7.4, Q15 ②, D120).
  if (resolved.modules.judge) {
    for (const st of out.stages) {
      for (const r of st.teams) {
        if (r.status !== "UNSCORED") continue;
        const message = `${st.id} 단계에서 팀 ${r.team}을 집계할 채점표가 없습니다. 최종 단계면 순위와 순위형·식형 상에서 빠지고, 다시 채점하거나 제외 결정을 남기기 전에는 결과를 공개할 수 없습니다.`;
        out.warnings.push({ code: "UNSCORED", severity: "warning", team: r.team, stage: st.id, message });
        if (st.id === finalPlan.id) out.blocking.push({ code: "UNSCORED", team: r.team, message });
      }
    }
  }
  for (const { reason } of out.decisions.stale) {
    out.warnings.push({ code: "STALE_DECISION", severity: "warning", message: `기록된 결정을 적용하지 못했습니다: ${reason} 결과가 바뀌었다면 다시 결정해 주세요.` });
  }
  for (const s of finalScores) for (const w of s.warnings) out.warnings.push({ code: w.split(":")[0]!, severity: "warning", team: s.id, stage: finalPlan.id, message: w });
  out.publishable = out.blocking.length === 0 && out.problems.length === 0;
  return out;
}

function emptyFinal(t: TeamRef, status: TeamStatus, plan: ScoringPlan): FinalTeamResult {
  const groups = plan.stages[plan.stages.length - 1]!.scoring.rankGroups;
  return { id: t.id, track: t.track, division: t.division, group: rankGroupKey(t, groups), rank: null, score: 0, judge: 0, judges: 0, bonus: 0, tie_break: [], votes: null, excluded: status, no_prizes: false, warnings: [] };
}

function allNodes(criteria: readonly Criterion[]): Criterion[] {
  return criteria.flatMap((c) => [c, ...allNodes(c.children ?? [])]);
}

function criteriaFor(scoring: ScoringConfig, team: TeamRef): Criterion[] {
  let c = scoring.criteria;
  for (const o of scoring.overrides) if (o.criteria !== undefined && overrideApplies(o.when, team.track, team.division)) c = o.criteria;
  return c;
}

/** The team's effective formula and precision under the stage's overrides (as the runtime applies them). */
function formulaFor(scoring: ScoringConfig, team: TeamRef): CompiledFormula | null {
  let f = scoring.formula ?? null;
  for (const o of scoring.overrides) if (o.formula !== undefined && overrideApplies(o.when, team.track, team.division)) f = o.formula ?? null;
  return f;
}
function precisionFor(scoring: ScoringConfig, team: TeamRef): number {
  let p = scoring.precision;
  for (const o of scoring.overrides) if (o.precision !== undefined && overrideApplies(o.when, team.track, team.division)) p = o.precision;
  return p;
}

/** A sheet with values on a normalized scale moved to 0..1 (scale_normalize, design doc 4.1). */
function scaled(st: StagePlan, teams: readonly TeamRef[], sheet: JudgeSheet): JudgeSheet {
  const team = teams.find((t) => t.id === sheet.team);
  const scales = team ? st.scales[st.rubricOf(team)] : undefined;
  if (!scales) return sheet;
  const scores: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(sheet.scores)) {
    const range = Object.hasOwn(scales, k) ? scales[k] : undefined;
    scores[k] = range && typeof v === "number" && range[1] > range[0] ? (Math.min(range[1], Math.max(range[0], v)) - range[0]) / (range[1] - range[0]) : v;
  }
  return { ...sheet, scores };
}

/** The bonus points of a team in a stage (design doc 5). */
function bonusFor(resolved: ResolvedConfig, stage: string, team: ResultsTeam, members: TeamMember[] | null, out: ResultsComputation): number {
  const stages = bonusStages(resolved);
  const ids = Object.keys(resolved.bonuses).filter((id) => stages[id] === stage).sort(byId);
  if (ids.length === 0) return 0;
  const individual = resolved.tracks[team.track]?.unit === "individual";
  if (!members || members.length === 0 || (individual && members.length !== 1)) {
    out.warnings.push({ code: "MEMBERS_MISSING", severity: "warning", team: team.id, stage, message: `팀 ${team.id}의 팀원 정보가 없어 가산점·상 자격을 판정하지 않았습니다.` });
    return 0;
  }
  let total = 0;
  for (const id of ids) {
    const b = resolved.bonuses[id]!;
    const rule: TeamRule = individual ? "all_members" : (b.team_rule as TeamRule);
    if (teamRuleHolds(rule, b.when, members).ok) total += b.points;
  }
  return total;
}

/** Normalized judge scores per team (design doc 4.6), or an empty map when the stage does not normalize. */
function normalizeJudges(st: StagePlan, teams: readonly ResultsTeam[], sheets: readonly JudgeSheet[], out: ResultsComputation): Map<string, number> {
  const result = new Map<string, number>();
  if (st.normalize.method === "none") return result;
  // Each judge's total per team: the stage config with one sheet (last sheet per judge counts).
  const latest = new Map<string, JudgeSheet>();
  for (const s of sheets) latest.set(`${s.team}\u0000${s.judge}`, s);
  const units = new Map<string, { team: string; judge: string; total: number }[]>();
  const teamById = new Map(teams.map((t) => [t.id, t]));
  for (const s of latest.values()) {
    const team = teamById.get(s.team)!;
    const [score] = computeTeamScores({ ...st.scoring, formula: null, tieBreak: [], components: { judge: 1 } }, [team], [s]);
    if (!score || score.unscored) continue;
    const unit = st.rubricOf(team);
    const list = units.get(unit) ?? [];
    list.push({ team: s.team, judge: s.judge, total: score.judge });
    units.set(unit, list);
  }
  // Every counted judge scored every team of the stage: normalizing changes almost nothing (design doc 4.6).
  const counted = [...units.values()].flat();
  const pairs = new Set(counted.map((e) => `${e.team}\u0000${e.judge}`));
  const judges = new Set(counted.map((e) => e.judge));
  if (teams.length > 1 && judges.size > 0 && [...judges].every((j) => teams.every((t) => pairs.has(`${t.id}\u0000${j}`)))) {
    out.warnings.push({ code: "NORMALIZE_FULL_PANEL", severity: "warning", stage: st.id, message: `${st.id} 단계는 모든 심사위원이 모든 팀을 채점해 정규화의 효과가 거의 없습니다.` });
  }
  const fallback = new Set<string>();
  for (const [unit, entries] of units) {
    entries.sort((a, b) => byId(a.team, b.team) || byId(a.judge, b.judge));
    const all = entries.map((e) => e.total);
    const mu = meanOf(all);
    const sd = popSd(all);
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const anyTeam = teams.find((t) => st.rubricOf(t) === unit)!;
    const crit = st.scoring.overrides.reduce((c, o) => (o.criteria && overrideApplies(o.when, anyTeam.track, anyTeam.division) ? o.criteria : c), st.scoring.criteria);
    const maxT = maxTotal(crit);
    const minT = minTotal(crit);
    const perJudge = new Map<string, number[]>();
    for (const e of entries) perJudge.set(e.judge, [...(perJudge.get(e.judge) ?? []), e.total]);
    const adjusted = new Map<string, number[]>();
    for (const e of entries) {
      const mine = perJudge.get(e.judge)!;
      const mj = meanOf(mine);
      let t: number;
      if (st.normalize.method === "zscore" && mine.length >= st.normalize.minEntries && popSd(mine) > 0) t = mu + ((e.total - mj) / popSd(mine)) * sd;
      else if (st.normalize.method === "minmax" && mine.length >= st.normalize.minEntries && Math.max(...mine) > Math.min(...mine)) t = lo + ((e.total - Math.min(...mine)) / (Math.max(...mine) - Math.min(...mine))) * (hi - lo);
      else {
        t = e.total - mj + mu;
        if (!fallback.has(e.judge)) {
          fallback.add(e.judge);
          out.warnings.push({ code: "NORMALIZE_FALLBACK", severity: "info", stage: st.id, message: `심사위원 ${e.judge}는 채점 수가 ${mine.length}개(기준 ${st.normalize.minEntries}개)이거나 점수가 모두 같아 평균만 맞췄습니다.` });
        }
      }
      const clamped = Math.min(Math.max(t, minT), maxT);
      if (clamped !== t) out.warnings.push({ code: "NORMALIZE_CLAMPED", severity: "info", stage: st.id, team: e.team, message: `심사위원 ${e.judge}의 팀 ${e.team} 총점이 정규화 뒤 척도 밖이라 ${clamped}로 맞췄습니다.` });
      adjusted.set(e.team, [...(adjusted.get(e.team) ?? []), clamped]);
    }
    for (const [team, totals] of adjusted) {
      const t = teamById.get(team)!;
      const how = st.scoring.overrides.reduce<JudgeAggregate>((a, o) => (o.judgeAggregate && overrideApplies(o.when, t.track, t.division) ? o.judgeAggregate : a), st.scoring.judgeAggregate);
      result.set(team, aggregate(totals, how));
    }
  }
  return result;
}

function minTotal(criteria: readonly Criterion[]): number {
  let total = 0;
  for (const c of criteria) total += c.weight * (c.children && c.children.length > 0 ? minTotal(c.children) : (c.min ?? 0));
  return total;
}

/** Gate votes of a team in a stage (design doc 4.5): 1 passes, 0 fails, per judge's last sheet. */
function gateFor(st: StagePlan, team: TeamRef, sheets: readonly JudgeSheet[], unscored: boolean, out: ResultsComputation): GateResult | null {
  const keys = st.gates[st.rubricOf(team)] ?? [];
  if (keys.length === 0 || !st.gateRule) return null;
  const latest = new Map<string, JudgeSheet>();
  for (const s of sheets) latest.set(s.judge, s);
  let yes = 0;
  let no = 0;
  let passed = true;
  const per = keys.map((k) => {
    let y = 0;
    let n = 0;
    for (const s of latest.values()) {
      const v = Object.hasOwn(s.scores, k) ? s.scores[k] : null;
      if (v === 1) y++;
      else if (v === 0) n++;
    }
    return { k, y, n };
  });
  const judged = !unscored || per.some((g) => g.y + g.n > 0);
  if (!judged) return { judged: false, passed: false, yes: 0, no: 0 };
  for (const { k, y, n } of per) {
    yes += y;
    no += n;
    let ok: boolean;
    if (y + n === 0) {
      ok = false;
      out.warnings.push({ code: "GATE_NO_VOTES", severity: "warning", team: team.id, stage: st.id, message: `팀 ${team.id}의 게이트 "${k}"에 표가 없어 탈락으로 봤습니다.` });
    } else if (st.gateRule === "all") ok = y >= 1 && n === 0;
    else if (st.gateRule === "any") ok = y >= 1;
    else {
      ok = y > n;
      if (y === n) out.warnings.push({ code: "GATE_TIE", severity: "warning", team: team.id, stage: st.id, message: `팀 ${team.id}의 게이트 "${k}"가 ${y}:${n} 동수라 탈락으로 봤습니다.` });
    }
    passed = passed && ok;
  }
  return { judged: true, passed, yes, no };
}

/** Marks who advances from a non-final stage (design doc 4.8): ties at the boundary all advance. */
function advance(st: StagePlan, teams: readonly TeamRef[], results: StageTeamResult[]): void {
  const groups = new Map<string, number[]>();
  results.forEach((r, k) => {
    if (r.status) {
      r.advanced = false;
      r.advance_reason = r.status;
      return;
    }
    if (!st.advance) {
      r.advanced = true;
      r.advance_reason = "RANK";
      return;
    }
    const key = rankGroupKey(teams[k]!, st.advance.per) || "*";
    groups.set(key, [...(groups.get(key) ?? []), k]);
  });
  const a = st.advance;
  if (!a) return;
  for (const members of groups.values()) {
    const sorted = members.slice().sort((x, y) => results[y]!.score - results[x]!.score);
    const n = a.top_n ?? (a.top_percent !== undefined ? Math.max(1, Math.floor((Math.round(a.top_percent * 100) * sorted.length) / 10000)) : Infinity);
    let rank = 0;
    sorted.forEach((k, i) => {
      if (i === 0 || results[sorted[i - 1]!]!.score !== results[k]!.score) rank = i + 1;
      const ok = a.min_score !== undefined ? results[k]!.score >= a.min_score : rank <= n;
      results[k]!.advanced = ok;
      results[k]!.advance_reason = ok ? "RANK" : "BELOW_CUTOFF";
    });
  }
}
