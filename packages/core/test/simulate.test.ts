// simulateResults: the reference case through the same path as golden.test.ts, from a merged config.
import { describe, expect, it } from "vitest";
import { simulateResults } from "../src/results/simulate.js";
import { buildExample, referenceCase } from "./examples.js";

const { config, eventJson } = buildExample("reference");
const sample = referenceCase(eventJson);

describe("simulateResults", () => {
  it("gives the golden scores, ranks and prizes of the reference case", () => {
    const result = simulateResults(config, sample);
    expect(result.problems).toEqual([]);
    const hack = result.teams.filter((t) => t.group === "hackathon");
    expect(hack.slice(0, 3).map((t) => [t.id, t.rank, t.score, t.votes])).toEqual([
      ["03", 1, 80.99, 27],
      ["06", 2, 63.83, 3],
      // Team 01 has votes but no judge sheet: unscored teams leave the ranking and block publishing (SPEC 7.4, Q15 ②).
      ["01", null, 15, 80],
    ]);
    expect(result.blocking.filter((b) => b.code === "UNSCORED")).toHaveLength(18);
    expect(result.publishable).toBe(false);
    expect(result.prizes[0]).toMatchObject({ id: "hackathon_p1", pool: "hackathon", place: 1, amount: 500000, awards: [{ team: "03", place: 1, shared: false }], status: "awarded" });
  });

  it("follows a changed formula", () => {
    const changed = structuredClone(config);
    changed.scoring.formula = "judge";
    const hack = simulateResults(changed, sample).teams.filter((t) => t.group === "hackathon");
    expect(hack.slice(0, 2).map((t) => [t.id, t.score])).toEqual([
      ["03", 80],
      ["06", 70],
    ]);
  });

  it("leaves out teams and sheets the config cannot place, and says why", () => {
    const result = simulateResults(config, {
      teams: [...sample.teams, { id: "99", track: "nope", division: null }, { id: "03", track: "hackathon", division: null }, { id: "98", track: "hackathon", division: "student" }],
      sheets: [...sample.sheets, { judge: "j1", team: "77", scores: {} }, { judge: "j1", team: "01", scores: { nope: 3 } }],
      votes: sample.votes,
    });
    expect(result.problems).toEqual(["팀 03이(가) 두 번 있어 뒤의 것을 뺐습니다.", "팀 77의 채점표는 그 팀이 표본에 없어 뺐습니다."]);
    // The engine's input warnings (design doc 6.8): an unknown track leaves the team out, an unknown division is none.
    const codes = result.warnings.map((w) => [w.code, w.team]);
    expect(codes).toContainEqual(["TEAM_UNKNOWN_TRACK", "99"]);
    expect(codes).toContainEqual(["DIVISION_INVALID", "98"]);
    expect(codes).toContainEqual(["ROW_UNKNOWN_CRITERION", "01"]);
    expect(result.teams.map((t) => t.id)).toContain("98");
    expect(result.teams).toHaveLength(21);
  });

  it("does not use votes while popular_vote is off", () => {
    const { config: company } = buildExample("company");
    const result = simulateResults(company, { teams: [{ id: "01", track: "main", division: "staff" }], sheets: [], votes: { "01": 3 } });
    expect(result.problems).toEqual(["popular_vote add-on이 꺼져 있어 득표를 쓰지 않았습니다."]);
    expect(result.teams[0]).toMatchObject({ id: "01", votes: null, excluded: "UNSCORED", rank: null });
    expect(result.blocking.map((b) => b.code)).toEqual(["UNSCORED"]);
  });
});
