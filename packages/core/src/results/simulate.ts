// Trial scoring of a config on sample raw scores (SPEC 7.3 "지난 대회 원자료로 다시 계산", event_plan):
// the sample is checked against the config's tracks and divisions, then computed the way a results
// preview computes (computeResults: stages, gates, bonuses, ranks, prizes, what blocks publishing).
import { addonEnabled } from "../addons/registry.js";
import type { ResolvedConfig } from "../config/schema.js";
import type { TeamVotes } from "../runtime/types.js";
import type { PrizeResult } from "./prizes.js";
import { computeResults, type Blocking, type FinalTeamResult, type ResultsComputation, type ResultsDecision, type ResultsSheet, type ResultsTeam, type ResultsWarning } from "./compute.js";

export interface SimulationSample {
  teams: readonly ResultsTeam[];
  sheets: readonly ResultsSheet[];
  /** Valid votes per team id; used only while popular_vote is on (a team left out has 0). */
  votes?: TeamVotes | null;
  /** Staff decisions to try (exclude, tie_order), as results_plan would record them. */
  decisions?: readonly ResultsDecision[];
}

export type SimulatedTeam = FinalTeamResult;

export interface SimulationResult {
  /** Rank-group order; teams with `excluded` set have rank null. */
  teams: SimulatedTeam[];
  prizes: PrizeResult[];
  unresolved: ResultsComputation["unresolved"];
  stages: ResultsComputation["stages"];
  warnings: ResultsWarning[];
  /** What would stop results_publish (SPEC 7.4): ties at a prize boundary under manual, unscored final teams. */
  blocking: Blocking[];
  publishable: boolean;
  decisions: ResultsComputation["decisions"];
  /** Sample rows that were left out and why (Korean). */
  problems: string[];
}

/**
 * Scores, ranks and prizes of `sample` under `resolved`. Teams whose track the config does not have, or whose
 * division is not one of the track's, are left out with a problem, as are sheets of teams not in the sample.
 */
export function simulateResults(resolved: ResolvedConfig, sample: SimulationSample): SimulationResult {
  const problems: string[] = [];
  const teams: ResultsTeam[] = [];
  const seen = new Set<string>();
  for (const team of sample.teams) {
    const track = Object.hasOwn(resolved.tracks, team.track) ? resolved.tracks[team.track] : undefined;
    if (seen.has(team.id)) problems.push(`팀 ${team.id}이(가) 두 번 있어 뒤의 것을 뺐습니다.`);
    else if (!track) problems.push(`팀 ${team.id}의 트랙 ${team.track}이(가) 설정에 없어 뺐습니다.`);
    else if (team.division !== null && !track.divisions.includes(team.division)) problems.push(`팀 ${team.id}의 부문 ${team.division}이(가) 트랙 ${team.track}에 없어 뺐습니다.`);
    else if (team.division === null && track.divisions.length > 0) problems.push(`팀 ${team.id}은(는) 부문이 있는 트랙 ${team.track}에 있는데 부문이 없어 뺐습니다.`);
    else {
      teams.push({ id: team.id, track: team.track, division: team.division, ...(team.submitted !== undefined ? { submitted: team.submitted } : {}), ...(team.members ? { members: team.members } : {}), ...(team.opt_ins ? { opt_ins: team.opt_ins } : {}) });
      seen.add(team.id);
    }
  }
  const orphan = new Set(sample.sheets.filter((s) => !seen.has(s.team)).map((s) => s.team));
  for (const id of orphan) problems.push(`팀 ${id}의 채점표는 그 팀이 표본에 없어 뺐습니다.`);
  const sheets = sample.sheets.filter((s) => seen.has(s.team));
  const popular = addonEnabled(resolved, "popular_vote");
  if (!popular && sample.votes) problems.push("popular_vote add-on이 꺼져 있어 득표를 쓰지 않았습니다.");

  let result: ResultsComputation;
  try {
    result = computeResults(resolved, { teams, sheets, votes: popular ? (sample.votes ?? {}) : null, decisions: sample.decisions ?? [] });
  } catch (e) {
    // A formula that does not fit some team's criteria (check V4 reports it); nothing to rank then.
    return { teams: [], prizes: [], unresolved: [], stages: [], warnings: [], blocking: [], publishable: false, decisions: { applied: [], stale: [] }, problems: [...problems, (e as Error).message] };
  }
  const all = [...problems, ...result.problems];
  return {
    teams: result.final,
    prizes: result.prizes,
    unresolved: result.unresolved,
    stages: result.stages,
    warnings: result.warnings,
    blocking: result.blocking,
    publishable: result.publishable && all.length === 0,
    decisions: result.decisions,
    problems: all,
  };
}
