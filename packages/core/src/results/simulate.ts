// Trial scoring of a config on sample raw scores (SPEC 7.3 "지난 대회 원자료로 다시 계산", event_plan):
// the same path a results preview takes, compileScoring → computeTeamScores → rankTeams → assignPrizes.
import { addonEnabled } from "../addons/registry.js";
import { compileScoring } from "../build/event-json.js";
import type { ResolvedConfig } from "../config/schema.js";
import { assignPrizes, prizesByTrack, rankTeams } from "../runtime/ranking.js";
import { computeTeamScores } from "../runtime/scoring.js";
import type { JudgeSheet, PrizeAward, TeamRef, TeamVotes } from "../runtime/types.js";

export interface SimulationSample {
  teams: readonly TeamRef[];
  sheets: readonly JudgeSheet[];
  /** Valid votes per team id; used only while popular_vote is on (a team left out has 0). */
  votes?: TeamVotes | null;
}

export interface SimulatedTeam {
  id: string;
  track: string;
  division: string | null;
  /** Rank group ("hackathon", "main/staff"). */
  group: string;
  rank: number;
  score: number;
  judge: number;
  judges: number;
  unscored: boolean;
  tie_break: number[];
  votes: number | null;
  warnings: string[];
}

export interface SimulationResult {
  teams: SimulatedTeam[];
  prizes: PrizeAward[];
  /** Sample rows that were left out and why (Korean). */
  problems: string[];
}

/** How the first core engine settles the cases SPEC 19.4 Q15 asks about; results carry it so nobody reads more into them. */
export const ENGINE_NOTES = [
  "채점된 심사위원이 없는 팀(unscored)도 0점 심사 점수로 순위와 상에 듭니다(core 1차 구현, SPEC 19.4 Q15 ②).",
  "상 경계에 끝까지 같은 팀이 남으면 모두 그 상을 받습니다(tieExpanded, Q15 ③).",
];

/**
 * Scores, ranks and prizes of `sample` under `resolved`. Teams whose track the config does not have, or whose
 * division is not one of the track's, are left out with a problem, as are sheets of teams not in the sample.
 * Returns the teams in rank-group order, ranked inside each group.
 */
export function simulateResults(resolved: ResolvedConfig, sample: SimulationSample): SimulationResult {
  const problems: string[] = [];
  const { scoring, errors } = compileScoring(resolved);
  if (!scoring) return { teams: [], prizes: [], problems: errors.map((e) => `${e.path}: ${e.message}`) };

  const teams: TeamRef[] = [];
  const seen = new Set<string>();
  for (const team of sample.teams) {
    const track = Object.hasOwn(resolved.tracks, team.track) ? resolved.tracks[team.track] : undefined;
    if (seen.has(team.id)) problems.push(`팀 ${team.id}이(가) 두 번 있어 뒤의 것을 뺐습니다.`);
    else if (!track) problems.push(`팀 ${team.id}의 트랙 ${team.track}이(가) 설정에 없어 뺐습니다.`);
    else if (team.division !== null && !track.divisions.includes(team.division)) problems.push(`팀 ${team.id}의 부문 ${team.division}이(가) 트랙 ${team.track}에 없어 뺐습니다.`);
    else if (team.division === null && track.divisions.length > 0) problems.push(`팀 ${team.id}은(는) 부문이 있는 트랙 ${team.track}에 있는데 부문이 없어 뺐습니다.`);
    else {
      teams.push({ id: team.id, track: team.track, division: team.division });
      seen.add(team.id);
    }
  }
  const orphan = new Set(sample.sheets.filter((s) => !seen.has(s.team)).map((s) => s.team));
  for (const id of orphan) problems.push(`팀 ${id}의 채점표는 그 팀이 표본에 없어 뺐습니다.`);
  const sheets = sample.sheets.filter((s) => seen.has(s.team));

  const popular = addonEnabled(resolved, "popular_vote");
  if (!popular && sample.votes) problems.push("popular_vote add-on이 꺼져 있어 득표를 쓰지 않았습니다.");
  let scores;
  try {
    scores = computeTeamScores(scoring, teams, sheets, popular ? (sample.votes ?? {}) : null);
  } catch (e) {
    // A formula that does not fit some team's criteria (check V4 reports it); nothing to rank then.
    return { teams: [], prizes: [], problems: [...problems, (e as Error).message] };
  }
  const ranked = rankTeams(scores, scoring.rankGroups);
  return {
    teams: ranked.map((t) => ({
      id: t.id,
      track: t.track,
      division: t.division,
      group: t.group,
      rank: t.rank,
      score: t.score,
      judge: t.judge,
      judges: t.judges,
      unscored: t.unscored,
      tie_break: t.tieBreak,
      votes: t.popularVote ? t.popularVote.votes : null,
      warnings: t.warnings,
    })),
    prizes: assignPrizes(ranked, prizesByTrack(resolved.tracks)),
    problems,
  };
}
