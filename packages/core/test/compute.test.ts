// computeResults (SPEC 7.2, 7.4; design doc 4–6): the staged form, the shorthand, and the rules that block publishing.
import { describe, expect, it } from "vitest";
import { buildEventJson } from "../src/build/event-json.js";
import { checkConfig, stageFingerprint } from "../src/config/check.js";
import { merge } from "../src/config/merge.js";
import { parseResolved, type ResolvedConfig } from "../src/config/schema.js";
import { describeEvent } from "../src/describe/event.js";
import { computeResults, type ResultsSheet, type ResultsTeam } from "../src/results/compute.js";
import type { TeamMember } from "../src/runtime/types.js";

const PRIVACY = { purpose: "참가 확인", items: ["email", "성함", "소속"], retention: { days_after_event: 30 }, refusal: "신청할 수 없습니다.", contact: "운영진 메일" };

/** Two stages: a paper round with a gate and top-2 advancement, then a pitch whose final formula adds the paper score. */
const STAGED = {
  schema: 2,
  kind: "event",
  event: { id: "staged-2027", name: "Staged" },
  tracks: { a: { name: "A", teams: ["01-05"], order: 1, prizes: [{ place: 1, teams: 1, amount: 100 }, { place: 2, teams: 1 }] } },
  intake: { fields: [{ key: "성함", type: "text", roster: "name" }, { key: "소속", type: "single", options: ["학생", "직장인"] }] },
  scoring: {
    rubrics: {
      paper: { scale: { max: 10 }, criteria: [{ key: "fit", name: "주제 적합", type: "gate" }, { key: "idea", name: "아이디어" }] },
      pitch: { scale: { max: 10 }, criteria: [{ key: "tech", name: "기술" }, { key: "product", name: "완성도" }] },
    },
    stages: [
      { id: "paper", rubric: "paper", advance: { top_n: 2 } },
      { id: "pitch", rubric: "pitch" },
    ],
    final: { formula: "judge + paper.judge / 2 + bonus", tie_break: ["crit.tech"] },
  },
  bonuses: { student: { stage: "pitch", when: { field: "소속", eq: "학생" }, points: 1 } },
  privacy: PRIVACY,
};

function resolve(over: unknown = {}, base: unknown = STAGED): ResolvedConfig {
  const { config, diagnostics } = parseResolved(merge(base, over));
  if (!config) throw new Error(JSON.stringify(diagnostics, null, 2));
  return config;
}

const member = (id: string, 소속: string): TeamMember => ({ id, role: "leader", person: { email: `${id}@example.com`, answers: { 소속 } } });
const team = (id: string, extra: Partial<ResultsTeam> = {}): ResultsTeam => ({ id, track: "a", division: null, members: [member(`m${id}`, "직장인")], ...extra });
const paper = (judge: string, t: string, fit: number | null, idea: number): ResultsSheet => ({ stage: "paper", judge, team: t, scores: { fit, idea } });
const pitch = (judge: string, t: string, tech: number, product: number): ResultsSheet => ({ stage: "pitch", judge, team: t, scores: { tech, product } });

const TEAMS = [team("01"), team("02", { members: [member("m02", "학생")] }), team("03"), team("04")];
const SHEETS = [
  paper("j1", "01", 1, 8), paper("j2", "01", 1, 6),
  paper("j1", "02", 1, 6), paper("j2", "02", 1, 6),
  paper("j1", "03", 1, 9), paper("j2", "03", 0, 9),
  paper("j1", "04", 1, 4), paper("j2", "04", 1, 4),
  pitch("j1", "01", 8, 8), pitch("j2", "01", 6, 6),
  pitch("j1", "02", 7, 7), pitch("j2", "02", 7, 7),
];

describe("computeResults: the staged form", () => {
  const result = computeResults(resolve(), { teams: TEAMS, sheets: SHEETS });

  it("judges gates by majority and advances the top teams of the paper round", () => {
    const paperStage = result.stages[0]!;
    expect(paperStage.teams.map((t) => [t.team, t.score, t.status, t.advanced, t.advance_reason])).toEqual([
      ["01", 7, null, true, "RANK"],
      ["02", 6, null, true, "RANK"],
      // 1:1 on the gate is a tie, which fails under majority.
      ["03", 9, "GATE_FAILED", false, "GATE_FAILED"],
      ["04", 4, null, false, "BELOW_CUTOFF"],
    ]);
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "GATE_TIE", team: "03", stage: "paper" }));
  });

  it("adds the earlier stage and the bonus in the final formula, and ranks only teams that reached it", () => {
    expect(result.final.map((t) => [t.id, t.rank, t.score, t.judge, t.bonus])).toEqual([
      // 01: pitch 14 + paper 7 / 2 = 17.5; 02: pitch 14 + paper 6 / 2 + student bonus 1 = 18.
      ["02", 1, 18, 14, 1],
      ["01", 2, 17.5, 14, 0],
    ]);
    expect(result.prizes.map((p) => [p.id, p.awards.map((a) => a.team), p.status])).toEqual([
      ["a_p1", ["02"], "awarded"],
      ["a_p2", ["01"], "awarded"],
    ]);
    expect(result.publishable).toBe(true);
  });

  it("goes into event.json as the last stage plus every stage's rubric, and into the event view", () => {
    const json = buildEventJson(resolve());
    expect(json.stages?.map((s) => [s.id, s.scoring.criteria.map((c) => c.key), s.gates])).toEqual([
      ["paper", ["idea"], { paper: ["fit"] }],
      ["pitch", ["tech", "product"], { pitch: [] }],
    ]);
    expect(json.scoring.formula?.source).toBe("judge + paper.judge / 2 + bonus");
    const view = describeEvent(resolve());
    expect(view.scoring_form).toBe("staged");
    expect(view.stages.map((s) => [s.id, s.gate_rule, s.max_total])).toEqual([
      ["paper", "majority", 10],
      ["pitch", null, 20],
    ]);
    expect(view.tracks[0]!.places[0]).toMatchObject({ max_total: 20, method: "formula", tie_break: ["crit.tech"] });
  });

  it("gives no bonus without members, and says so", () => {
    const r = computeResults(resolve(), { teams: TEAMS.map((t) => ({ ...t, members: null })), sheets: SHEETS });
    expect(r.final.find((t) => t.id === "02")).toMatchObject({ bonus: 0, score: 17 });
    expect(r.warnings).toContainEqual(expect.objectContaining({ code: "MEMBERS_MISSING", team: "02", message: "팀 02의 팀원 정보가 없어 가산점·상 자격을 판정하지 않았습니다." }));
  });

  it("lets a gate-only stage pass every team whose gate was judged", () => {
    const config = resolve({ scoring: { rubrics: { paper: { criteria: [{ key: "fit", name: "주제 적합", type: "gate" }] } }, stages: [{ id: "paper", rubric: "paper" }, { id: "pitch", rubric: "pitch" }], final: { formula: "judge" } } });
    const r = computeResults(config, { teams: TEAMS, sheets: [...SHEETS.filter((s) => s.stage === "pitch"), { stage: "paper", judge: "j1", team: "01", scores: { fit: 1 } }, { stage: "paper", judge: "j1", team: "02", scores: { fit: 1 } }] });
    expect(r.stages[0]!.teams.map((t) => [t.team, t.status, t.advanced])).toEqual([
      ["01", null, true],
      ["02", null, true],
      ["03", "UNSCORED", false],
      ["04", "UNSCORED", false],
    ]);
    expect(r.blocking.map((b) => b.code)).not.toContain("UNSCORED");
  });

  it("normalizes judge totals with zscore, falling back to the mean shift for judges with few entries", () => {
    const config = resolve({ scoring: { stages: [{ id: "paper", rubric: "paper", advance: { top_n: 2 }, normalize: { method: "zscore", min_entries: 2 } }, { id: "pitch", rubric: "pitch" }] } });
    const r = computeResults(config, { teams: TEAMS, sheets: SHEETS });
    // j1 gives 8, 6, 9, 4 and j2 gives 6, 6, 9, 4: both have spread, so each total is rescaled to the pooled mean and sd.
    expect(r.stages[0]!.teams.map((t) => t.team)).toEqual(["01", "02", "03", "04"]);
    expect(r.stages[0]!.teams.every((t) => t.judge >= 0 && t.judge <= 10)).toBe(true);
    expect(r.warnings.filter((w) => w.code === "NORMALIZE_FALLBACK")).toEqual([]);
    const few = computeResults(resolve({ scoring: { stages: [{ id: "paper", rubric: "paper", advance: { top_n: 2 }, normalize: { method: "zscore" } }, { id: "pitch", rubric: "pitch" }] } }), { teams: TEAMS, sheets: SHEETS });
    expect(few.warnings.filter((w) => w.code === "NORMALIZE_FALLBACK").map((w) => w.message)).toEqual([
      "심사위원 j1는 채점 수가 4개(기준 5개)이거나 점수가 모두 같아 평균만 맞췄습니다.",
      "심사위원 j2는 채점 수가 4개(기준 5개)이거나 점수가 모두 같아 평균만 맞췄습니다.",
    ]);
  });
});

describe("computeResults: who is left out, and what blocks publishing (SPEC 7.4)", () => {
  const SHORT = { ...STAGED, scoring: { criteria: [{ key: "x", name: "X", max: 10 }], tie_break: [] }, bonuses: {} };
  const sheet = (judge: string, t: string, x: number): ResultsSheet => ({ judge, team: t, scores: { x } });

  it("leaves out teams without a final submission while the submit module is on", () => {
    const r = computeResults(resolve({}, SHORT), { teams: [team("01"), team("02", { submitted: false })], sheets: [sheet("j1", "01", 5)] });
    expect(r.final.map((t) => [t.id, t.rank, t.excluded])).toEqual([
      ["01", 1, null],
      ["02", null, "NOT_SUBMITTED"],
    ]);
    expect(r.warnings).toContainEqual({ code: "NOT_SUBMITTED", severity: "info", team: "02", message: "팀 02은 최종 제출이 없어 결과 계산에서 뺐습니다." });
    expect(r.publishable).toBe(true);
    const off = computeResults(resolve({ modules: { submit: false } }, SHORT), { teams: [team("01"), team("02", { submitted: false })], sheets: [sheet("j1", "01", 5)] });
    expect(off.final.find((t) => t.id === "02")!.excluded).toBe("UNSCORED");
  });

  it("blocks publishing for an unscored final team until it is excluded with a reason, except with judging off", () => {
    const input = { teams: [team("01"), team("02")], sheets: [sheet("j1", "01", 5)] };
    const r = computeResults(resolve({}, SHORT), input);
    expect(r.blocking.map((b) => [b.code, b.team])).toEqual([["UNSCORED", "02"]]);
    expect(r.publishable).toBe(false);
    const excluded = computeResults(resolve({}, SHORT), { ...input, decisions: [{ kind: "exclude", team: "02", scope: "all", reason: "중도 포기" }] });
    expect(excluded.publishable).toBe(true);
    expect(excluded.final.find((t) => t.id === "02")!.excluded).toBe("EXCLUDED");
    expect(computeResults(resolve({ modules: { judge: false } }, SHORT), input).blocking).toEqual([]);
  });

  it("holds a prize whose boundary tie is unresolved under manual, and shares it under share", () => {
    const input = { teams: [team("01"), team("02"), team("03")], sheets: [sheet("j1", "01", 5), sheet("j1", "02", 5), sheet("j1", "03", 3)] };
    const manual = computeResults(resolve({}, SHORT), input);
    expect(manual.prizes.map((p) => [p.place, p.awards.map((a) => a.team), p.status, p.blocked_by])).toEqual([
      [1, [], "pending_tie", null],
      [2, [], "pending_upstream", "a_p1"],
    ]);
    expect(manual.unresolved).toEqual([{ pool: "a", prize: "a_p1", place: 1, rank: 1, teams: ["01", "02"], eligible: ["01", "02"], slots: 1 }]);
    expect(manual.blocking.map((b) => b.code)).toEqual(["UNRESOLVED_TIE"]);
    const share = computeResults(resolve({ scoring: { unresolved_tie: "share" } }, SHORT), input);
    expect(share.prizes.map((p) => [p.awards.map((a) => a.team), p.status, p.tie_expanded])).toEqual([
      [["01", "02"], "awarded", true],
      [["03"], "awarded", false],
    ]);
    expect(share.publishable).toBe(true);
    // A tie_order decision settles it; one that no longer matches the ranking is reported as stale.
    const ordered = computeResults(resolve({}, SHORT), { ...input, decisions: [{ kind: "tie_order", pool: "a", teams: ["02", "01"], reason: "심사위원 협의" }] });
    expect(ordered.final.map((t) => [t.id, t.rank])).toEqual([["02", 1], ["01", 2], ["03", 3]]);
    expect(ordered.publishable).toBe(true);
    const stale = computeResults(resolve({}, SHORT), { ...input, decisions: [{ kind: "tie_order", pool: "a", teams: ["01", "03"], reason: "협의" }] });
    expect(stale.decisions.stale).toHaveLength(1);
    expect(stale.warnings.map((w) => w.code)).toContain("STALE_DECISION");
  });
});

describe("V17 and V20: stages", () => {
  const diags = (over: unknown, ctx = {}) => checkConfig(resolve(over), { files: [], ...ctx }).filter((d) => d.id === "V17" || d.id === "V20" || d.id === "V4");

  it("passes the staged example", () => {
    expect(diags({})).toEqual([]);
  });

  it("finds missing rubrics, a later stage read too early, and a bonus without a stage", () => {
    const found = diags({
      scoring: { stages: [{ id: "paper", rubric: "nope", advance: { top_n: 2 } }, { id: "pitch", rubric: "pitch" }], final: { formula: "judge + pitch.judge" } },
      bonuses: { student: { stage: null } },
    }).map((d) => [d.id, d.severity, d.path]);
    expect(found).toEqual([
      ["V17", "error", "scoring.stages[0].rubric"],
      ["V17", "error", "scoring.final.formula"],
      ["V17", "error", "bonuses.student.stage"],
    ]);
  });

  it("warns about a gate rule without gates and a min_score nobody can reach", () => {
    const found = diags({ scoring: { stages: [{ id: "paper", rubric: "pitch", gate_rule: "all", advance: { min_score: 30 } }, { id: "pitch", rubric: "pitch" }] } });
    expect(found.map((d) => [d.severity, d.path])).toEqual([
      ["warning", "scoring.stages[0].gate_rule"],
      ["warning", "scoring.stages[0].advance.min_score"],
    ]);
  });

  it("refuses shorthand keys next to stages", () => {
    const { diagnostics } = parseResolved(merge(STAGED, { scoring: { criteria: [{ key: "x", name: "X", max: 1 }] } }));
    expect(diagnostics.map((d) => d.path)).toEqual(["scoring"]);
  });

  it("V20: a locked stage keeps its rubric, weights and formula", () => {
    const fingerprint = stageFingerprint(resolve(), "pitch")!;
    expect(diags({}, { locks: [{ stage: "pitch", fingerprint }] })).toEqual([]);
    // The name is not locked; the weights and the final formula are.
    expect(stageFingerprint(resolve({ scoring: { stages: [{ id: "paper", rubric: "paper", advance: { top_n: 2 } }, { id: "pitch", rubric: "pitch", name: "본선" }] } }), "pitch")).toBe(fingerprint);
    const changed = diags({ scoring: { final: { formula: "judge" } } }, { locks: [{ stage: "pitch", fingerprint }] });
    expect(changed.map((d) => [d.id, d.path])).toEqual([["V20", "scoring.stages.pitch"]]);
    expect(diags({}, { locks: [{ stage: "gone", fingerprint }] }).map((d) => d.message)).toEqual([
      '심사가 시작되어 잠긴 단계 "gone"가 설정에서 사라졌습니다. 잠금을 풀려면 사유를 적고 잠금 해제 절차를 밟아 주세요.',
    ]);
  });
});

describe("prizes (SPEC 7.4, design doc 6.4–6.6)", () => {
  /** Two tracks with different full marks, no track tables: prize entities only. */
  const TWO = {
    ...STAGED,
    tracks: { a: { name: "A", teams: ["01-05"], order: 1 }, b: { name: "B", teams: ["06-09"], order: 2 } },
    scoring: { criteria: [{ key: "x", name: "X", max: 10 }], overrides: [{ when: { track: "b" }, criteria: [{ key: "x", name: "X", max: 20 }] }], tie_break: [] },
    bonuses: {},
    addons: { popular_vote: { enabled: true } },
  };
  const s = (judge: string, t: string, x: number): ResultsSheet => ({ judge, team: t, scores: { x } });
  const teams = [team("01"), team("02", { opt_ins: ["sp_1"] }), team("03", { members: [member("m03", "학생")] }), { ...team("06"), track: "b" }, { ...team("07"), track: "b", opt_ins: ["sp_2"] }];
  const sheets = [s("j1", "01", 9), s("j1", "02", 8), s("j1", "03", 7), s("j1", "06", 18), s("j1", "07", 6)];
  const run = (over: unknown, extra: Partial<Parameters<typeof computeResults>[1]> = {}) => computeResults(resolve(over, TWO), { teams, sheets, votes: { "01": 1, "03": 5 }, ...extra });
  const awards = (r: ReturnType<typeof computeResults>) => r.prizes.map((p) => [p.id, p.status, p.awards.map((a) => a.team)]);

  it("keeps one team from two places of one ladder, and lets other prizes go to the same team", () => {
    const r = run({
      prizes: [
        { id: "a_1", scope: { track: "a" }, place: 1, method: "rank" },
        { id: "a_2", scope: { track: "a" }, place: 2, method: "rank" },
        { id: "best", scope: "special", method: "formula", formula: "judge / max_total * 100" },
        { id: "popular", scope: { track: "a" }, method: "vote" },
      ],
    });
    expect(awards(r)).toEqual([
      ["a_1", "awarded", ["01"]],
      ["a_2", "awarded", ["02"]],
      // 06 has 18 of 20 = 90, ahead of 01's 9 of 10 = 90? Equal: both share under the default manual rule → pending.
      ["best", "pending_tie", []],
      ["popular", "awarded", ["03"]],
    ]);
    expect(r.unresolved).toEqual([{ pool: "formula:prize:best", prize: "best", place: 1, rank: 1, teams: ["01", "06"], eligible: ["01", "06"], slots: 1 }]);
  });

  it("applies max_per_team and exclusive, and says why a team was skipped", () => {
    const prizes = [
      { id: "a_1", scope: { track: "a" }, method: "rank" },
      { id: "popular", scope: { track: "a" }, method: "vote" },
      { id: "spirit", scope: "special", method: "rank" },
    ];
    const capped = run({ prizes, prize_policy: { max_per_team: 1 } });
    expect(awards(capped)).toEqual([
      ["a_1", "awarded", ["01"]],
      ["popular", "awarded", ["03"]],
      ["spirit", "awarded", ["06"]],
    ]);
    const exclusive = run({ prizes: [prizes[0], { ...prizes[1], scope: "overall" }], prize_policy: { exclusive: [["a_1", "popular"]] }, scoring: { unresolved_tie: "share" } }, { votes: { "01": 9, "03": 5 } });
    expect(exclusive.prizes[1]!.skipped).toEqual([
      { team: "02", reason: "NO_VOTES" },
      { team: "06", reason: "NO_VOTES" },
      { team: "07", reason: "NO_VOTES" },
      { team: "01", reason: "EXCLUSIVE" },
    ]);
    expect(exclusive.prizes[1]!.awards.map((a) => a.team)).toEqual(["03"]);
  });

  it("gives opt-in prizes only to teams that applied, filters by eligibility, and waits for manual awards", () => {
    const r = run(
      {
        prizes: [
          { id: "sp_1", scope: "sponsor", method: "rank", opt_in: true },
          { id: "student", scope: "overall", method: "rank", eligible: { when: { field: "소속", eq: "학생" } } },
          { id: "jury", scope: "overall", method: "manual" },
        ],
      },
      { decisions: [] },
    );
    expect(awards(r)).toEqual([
      ["sp_1", "awarded", ["02"]],
      ["student", "awarded", ["03"]],
      ["jury", "pending_manual", []],
    ]);
    expect(r.prizes[0]!.filtered).toEqual({ not_opted_in: 4, not_eligible: 0 });
    expect(r.blocking.map((b) => b.code)).toEqual(["MANUAL_PRIZE_PENDING"]);
    const decided = run({ prizes: [{ id: "jury", scope: "overall", method: "manual" }] }, { decisions: [{ kind: "manual_award", prize: "jury", teams: ["07"], reason: "심사위원 추천" }] });
    expect(awards(decided)).toEqual([["jury", "awarded", ["07"]]]);
    expect(decided.publishable).toBe(true);
  });

  it("holds a vote prize without votes, and blocks an unfilled prize when vacancies are not allowed", () => {
    const noVotes = computeResults(resolve({ prizes: [{ id: "popular", scope: "overall", method: "vote" }] }, TWO), { teams, sheets, votes: null });
    expect(noVotes.blocking.map((b) => b.code)).toEqual(["VOTES_MISSING"]);
    const strict = run({ prizes: [{ id: "a_1", scope: { track: "a" }, count: 5, method: "rank" }], prize_policy: { allow_vacant: false } });
    expect(strict.prizes[0]!.status).toBe("partial");
    expect(strict.blocking.map((b) => b.code)).toEqual(["PRIZE_UNFILLED"]);
  });

  it("V19 and V18 find broken prize references, mixed ladders and missing common scales", () => {
    const found = checkConfig(
      resolve(
        {
          addons: { popular_vote: null },
          prizes: [
            { id: "x_1", scope: { track: "x" }, method: "rank" },
            { id: "a_1", scope: { track: "a", division: "nope" }, method: "rank" },
            { id: "pop", scope: "overall", method: "vote" },
            { id: "f", scope: "overall", method: "formula" },
            { id: "m", scope: "overall", method: "manual", ladder: "l" },
            { id: "sp_1", scope: "sponsor", place: 1, method: "rank", opt_in: true },
            { id: "sp_2", scope: "sponsor", place: 2, method: "rank", opt_in: true },
            { id: "all_1", scope: "overall", method: "rank" },
          ],
          prize_policy: { exclusive: [["all_1", "ghost"]] },
        },
        TWO,
      ),
      { files: [] },
    ).filter((d) => d.id === "V19" || d.id === "V18");
    expect(found.map((d) => [d.id, d.severity, d.path, d.code ?? null])).toEqual([
      ["V19", "error", "prizes[0].scope.track", null],
      ["V19", "error", "prizes[1].scope.division", null],
      ["V19", "error", "prizes[2].method", null],
      ["V19", "error", "prizes[3].formula", null],
      ["V19", "error", "prizes[4].ladder", null],
      ["V19", "error", "prize_policy.exclusive[0][1]", null],
      ["V19", "warning", "prizes[5].ladder", "PRIZE_LADDER_HINT"],
      ["V18", "warning", "prizes[5].scope", null],
      ["V18", "warning", "prizes[6].scope", null],
      ["V18", "warning", "prizes[7].scope", null],
    ]);
  });
});

describe("computeResults: input, row and panel warnings (design doc 4.3, 4.6, 6.1, 6.8)", () => {
  const DIV = {
    ...STAGED,
    scoring: { criteria: [{ key: "x", name: "X", max: 10 }], tie_break: [], rank_groups: ["track", "division"] },
    bonuses: {},
    tracks: { a: { name: "A", teams: ["01-05"], order: 1, divisions: ["s", "g"] } },
    divisions: { s: { name: "학생", when: { field: "소속", eq: "학생" } }, g: { name: "일반" } },
    prizes: [{ id: "best", scope: { track: "a" }, method: "rank" }],
  };
  const sheet = (judge: string, t: string, x: number): ResultsSheet => ({ judge, team: t, scores: { x } });

  it("blocks a team without a division, leaves it out of division ranks, and keeps it for the track's prize", () => {
    const r = computeResults(resolve({}, DIV), { teams: [team("01", { division: "s" }), team("02", { division: null })], sheets: [sheet("j1", "01", 5), sheet("j1", "02", 9)] });
    expect(r.blocking.map((b) => [b.code, b.team])).toEqual([["DIVISION_MISSING", "02"]]);
    expect(r.final.find((t) => t.id === "02")).toMatchObject({ rank: null, excluded: "DIVISION_MISSING" });
    expect(r.final.find((t) => t.id === "01")).toMatchObject({ rank: 1, excluded: null });
    expect(r.prizes.find((p) => p.id === "best")!.awards.map((a) => a.team)).toEqual(["02"]); // a <track> pool keeps it
    expect(r.publishable).toBe(false);
  });

  it("leaves out a team of an unknown track and treats an unknown division as none", () => {
    const r = computeResults(resolve({}, DIV), { teams: [team("01", { division: "s" }), team("03", { track: "zz" }), team("04", { division: "nope" })], sheets: [sheet("j1", "01", 5), sheet("j1", "03", 5), sheet("j1", "04", 5)] });
    expect(r.final.map((t) => t.id).sort()).toEqual(["01", "04"]);
    expect(r.warnings.map((w) => [w.code, w.team]).filter(([c]) => c !== "UNSCORED")).toEqual(
      expect.arrayContaining([["TEAM_UNKNOWN_TRACK", "03"], ["DIVISION_INVALID", "04"], ["DIVISION_MISSING", "04"]]),
    );
  });

  it("names sheets it cannot count: unknown stage, unknown team, a team that did not advance, an unknown criterion", () => {
    const sheets = [...SHEETS, { stage: "nope", judge: "j1", team: "01", scores: {} }, paper("j1", "99", 1, 5), pitch("j1", "04", 5, 5), { stage: "pitch", judge: "j2", team: "02", scores: { tech: 7, product: 7, luck: 3 } }];
    const r = computeResults(resolve(), { teams: TEAMS, sheets });
    expect(r.warnings.filter((w) => w.code.startsWith("ROW_")).map((w) => [w.code, w.team, w.judge])).toEqual([
      ["ROW_UNKNOWN_STAGE", "01", "j1"],
      ["ROW_UNKNOWN_TEAM", "99", "j1"],
      ["ROW_NOT_ENTRANT", "04", "j1"],
      ["ROW_UNKNOWN_CRITERION", "02", "j2"],
    ]);
    expect(r.problems).toEqual([]);
  });

  it("warns when fewer judges than judges_per_project were counted, and when a full panel makes normalizing moot", () => {
    const config = resolve({ scoring: { stages: [{ id: "paper", rubric: "paper", advance: { top_n: 2 }, judges_per_project: 2, normalize: { method: "zscore", min_entries: 2 } }, { id: "pitch", rubric: "pitch" }] } });
    const r = computeResults(config, { teams: TEAMS, sheets: SHEETS.filter((s) => !(s.stage === "paper" && s.team === "04" && s.judge === "j2")) });
    expect(r.warnings.filter((w) => w.code === "FEWER_JUDGES").map((w) => w.message)).toEqual(["팀 04은 심사위원 2명 기준인데 1명만 집계되었습니다."]);
    expect(r.warnings.filter((w) => w.code === "NORMALIZE_FULL_PANEL")).toEqual([]);
    const full = computeResults(config, { teams: TEAMS, sheets: SHEETS });
    expect(full.warnings.filter((w) => w.code === "NORMALIZE_FULL_PANEL").map((w) => w.stage)).toEqual(["paper"]);
  });
});
