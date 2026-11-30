// What MCP event_get shows besides the check result (SPEC 12.1): per place the leaf weights and full marks,
// the division rules of each track, one timeline of the schedule, and the add-ons that are on.
import { findAddon, addonEnabled } from "../addons/registry.js";
import { buildEventJson, KIT_VERSION, toCriteria } from "../build/event-json.js";
import type { ResolvedConfig } from "../config/schema.js";
import { compilePlan, type StagePlan } from "../results/compute.js";
import { maxTotal, overrideApplies } from "../runtime/scoring.js";
import type { Cond, Criterion, TeamRule } from "../runtime/types.js";
import { roundHalfAway } from "../runtime/util.js";

type Scoring = ResolvedConfig["scoring"];

/** One leaf criterion of a place's rubric and how much of the judge total it can carry. */
export interface LeafWeight {
  key: string;
  name: string;
  /** Keys from the top criterion down to this leaf. */
  path: string[];
  /** Product of the weights on the path. */
  weight: number;
  max: number;
  /** weight × max: the most this leaf adds to a judge's total. */
  max_points: number;
  /** max_points / max_total × 100, one decimal (0 when max_total is 0). */
  share: number;
}

/** The scoring a team in one (track, division) gets: the base settings with the matching overrides applied. */
export interface PlaceScoring {
  track: string;
  division: string | null;
  max_total: number;
  leaves: LeafWeight[];
  /** "formula" when a final-score formula applies, else the weighted sum of `components`. */
  method: "formula" | "weighted_sum";
  formula: string | null;
  components: Scoring["components"];
  tie_break: string[];
  precision: number;
  judge_aggregate: Scoring["judge_aggregate"];
  require_complete: boolean;
  input_step: number;
}

export interface TrackView {
  id: string;
  name: string;
  teams: string[];
  division_mode: "declared" | "auto";
  divisions: { id: string; name: string; team_rule: TeamRule; when: Cond }[];
  prizes: ResolvedConfig["tracks"][string]["prizes"];
  places: PlaceScoring[];
}

/** One dated moment of the schedule. `path` is where it is set. */
export interface TimelineEntry {
  at: string;
  what: string;
  track: string | null;
  path: string;
}

export interface EventView {
  event: { id: string | null; name: string | null; timezone: string };
  kit_version: string;
  /** event.json's config_hash for this config, or null when event.json cannot be built (check has errors). */
  public_hash: string | null;
  timeline: TimelineEntry[];
  tracks: TrackView[];
  modules: ResolvedConfig["modules"];
  addons: { id: string; name: string; adds: string; status: string }[];
  /** "staged" with rubrics and stages (SPEC 7.2); the places then show the last stage. */
  scoring_form: "shorthand" | "staged";
  /** The stages in order; one "main" stage for the shorthand. */
  stages: StageView[];
}

export interface StageView {
  id: string;
  /** Gate keys per rubric, and how their votes pass (null without gates). */
  gates: Record<string, string[]>;
  gate_rule: string | null;
  normalize: StagePlan["normalize"]["method"];
  advance: StagePlan["advance"];
  /** Full marks of the stage's base rubric. */
  max_total: number;
}

/** The computed views of a merged config. Call it on a config that passed check; it does not validate. */
export function describeEvent(resolved: ResolvedConfig): EventView {
  let publicHash: string | null = null;
  try {
    publicHash = resolved.kind === "event" ? buildEventJson(resolved).config_hash : null;
  } catch {
    publicHash = null;
  }
  const plan = compilePlan(resolved).plan;
  return {
    event: { id: resolved.event.id ?? null, name: resolved.event.name ?? null, timezone: resolved.event.timezone },
    kit_version: KIT_VERSION,
    public_hash: publicHash,
    timeline: timeline(resolved),
    tracks: Object.keys(resolved.tracks)
      .sort()
      .map((id) => trackView(resolved, id, plan?.form === "staged" ? plan.stages[plan.stages.length - 1]! : null)),
    modules: resolved.modules,
    addons: Object.keys(resolved.addons)
      .filter((id) => addonEnabled(resolved, id))
      .sort()
      .map((id) => {
        const def = findAddon(id);
        return { id, name: def?.name ?? id, adds: def?.adds ?? "", status: def?.status ?? "unknown" };
      }),
    scoring_form: plan?.form ?? (resolved.scoring.stages ? "staged" : "shorthand"),
    stages: (plan?.stages ?? []).map((s) => ({ id: s.id, gates: s.gates, gate_rule: s.gateRule, normalize: s.normalize.method, advance: s.advance, max_total: roundHalfAway(maxTotal(s.criteria), 6) })),
  };
}

function trackView(resolved: ResolvedConfig, id: string, last: StagePlan | null): TrackView {
  const track = resolved.tracks[id]!;
  const divisions = track.divisions.map((d) => {
    const def = Object.hasOwn(resolved.divisions, d) ? resolved.divisions[d] : undefined;
    return { id: d, name: def?.name ?? d, team_rule: def?.team_rule ?? "all_members", when: (def?.when ?? {}) as Cond };
  });
  // Contract 0.2 "place list": one (track, null) for a track without divisions, else one per division in order.
  const places = track.divisions.length === 0 ? [null] : track.divisions;
  return {
    id,
    name: track.name,
    teams: track.teams,
    division_mode: track.division_mode,
    divisions,
    prizes: track.prizes,
    places: places.map((division) => (last ? stagePlace(last, id, division) : placeScoring(resolved.scoring, id, division))),
  };
}

/** The scoring settings of one place: the base, then every matching override in order (later wins). */
export function placeScoring(scoring: Scoring, track: string, division: string | null): PlaceScoring {
  let s = {
    criteria: scoring.criteria,
    input_step: scoring.input_step,
    judge_aggregate: scoring.judge_aggregate,
    require_complete: scoring.require_complete,
    components: scoring.components,
    formula: scoring.formula,
    precision: scoring.precision,
    tie_break: scoring.tie_break,
  };
  for (const { when, popular_normalize: _p, ...fields } of scoring.overrides) {
    if (!overrideApplies(when, track, division)) continue;
    const set = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    s = { ...s, ...set };
  }
  const criteria = toCriteria(s.criteria);
  const total = maxTotal(criteria);
  return {
    track,
    division,
    max_total: total,
    leaves: leafWeights(criteria, total),
    method: s.formula === null ? "weighted_sum" : "formula",
    formula: s.formula,
    components: s.components,
    tie_break: s.tie_break,
    precision: s.precision,
    judge_aggregate: s.judge_aggregate,
    require_complete: s.require_complete,
    input_step: s.input_step,
  };
}

/** A place of the staged form: the last stage's rubric, aggregate and final formula after its overrides. */
function stagePlace(stage: StagePlan, track: string, division: string | null): PlaceScoring {
  const s = stage.scoring;
  let criteria = s.criteria;
  let formula = s.formula;
  let tieBreak = s.tieBreak;
  let precision = s.precision;
  let aggregate = s.judgeAggregate;
  let complete = s.requireComplete;
  for (const o of s.overrides) {
    if (!overrideApplies(o.when, track, division)) continue;
    if (o.criteria !== undefined) criteria = o.criteria;
    if (o.formula !== undefined) formula = o.formula;
    if (o.tieBreak !== undefined) tieBreak = o.tieBreak;
    if (o.precision !== undefined) precision = o.precision;
    if (o.judgeAggregate !== undefined) aggregate = o.judgeAggregate;
    if (o.requireComplete !== undefined) complete = o.requireComplete;
  }
  const total = maxTotal(criteria);
  return {
    track,
    division,
    max_total: total,
    leaves: leafWeights(criteria, total),
    method: formula ? "formula" : "weighted_sum",
    formula: formula?.source ?? null,
    components: { judge: 1 },
    tie_break: tieBreak.map((t) => t.source),
    precision,
    judge_aggregate: aggregate as Scoring["judge_aggregate"],
    require_complete: complete,
    input_step: s.inputStep,
  };
}

/** Every leaf in tree order with its effective weight (contract 4.1 effectiveWeights, without scale_normalize). */
export function leafWeights(criteria: readonly Criterion[], total: number): LeafWeight[] {
  const out: LeafWeight[] = [];
  const walk = (nodes: readonly Criterion[], path: string[], weight: number) => {
    for (const c of nodes) {
      const w = weight * c.weight;
      if (c.children && c.children.length > 0) {
        walk(c.children, [...path, c.key], w);
        continue;
      }
      const max = c.max ?? 0;
      const points = w * max;
      out.push({ key: c.key, name: c.name, path: [...path, c.key], weight: w, max, max_points: points, share: total > 0 ? roundHalfAway((points / total) * 100, 1) : 0 });
    }
  };
  walk(criteria, [], 1);
  return out;
}

/** Every time the schedule sets, earliest first; a time that does not parse goes last (V1 reports it). */
function timeline(resolved: ResolvedConfig): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  const add = (at: string | undefined, what: string, path: string, track: string | null = null) => {
    if (at !== undefined && at !== "off") out.push({ at, what, track, path });
  };
  const s = resolved.schedule;
  add(s.recruit?.open, "모집 시작", "schedule.recruit.open");
  add(s.recruit?.close, "모집 마감", "schedule.recruit.close");
  s.sessions.forEach((session, i) => add(session.at, session.title, `schedule.sessions[${i}].at`));
  add(s.main?.start, "본 행사 시작", "schedule.main.start");
  add(s.main?.submit_deadline, "제출 마감", "schedule.main.submit_deadline");
  for (const id of Object.keys(resolved.tracks).sort()) {
    const t = resolved.tracks[id]!;
    add(t.submit_deadline, "트랙 제출 마감", `tracks.${id}.submit_deadline`, id);
    add(t.vote?.from, "투표 시작", `tracks.${id}.vote.from`, id);
    add(t.vote?.until, "투표 마감", `tracks.${id}.vote.until`, id);
  }
  add(s.score_until, "심사 마감", "schedule.score_until");
  add(s.results_at, "결과 공개", "schedule.results_at");
  add(s.main?.end, "본 행사 끝", "schedule.main.end");
  const time = (e: TimelineEntry) => {
    const t = Date.parse(e.at);
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
  };
  return out
    .map((e, i) => ({ e, i, t: time(e) }))
    .sort((a, b) => (a.t === b.t ? a.i - b.i : a.t < b.t ? -1 : 1))
    .map((x) => x.e);
}
