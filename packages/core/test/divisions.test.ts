import { describe, expect, it } from "vitest";
import { describeDivision, RULE_TEMPLATES } from "../src/describe/division.js";
import { divisionNeedsReview, freezeDivision, resolveDivision, teamRuleHolds } from "../src/runtime/divisions.js";
import { EngineError } from "../src/runtime/errors.js";
import type { Answer, Cond, DivisionDef, DivisionInput, DivisionTrack, TeamMember, TeamRule } from "../src/runtime/types.js";

const STUDENT: Cond = { field: "신분", in: ["대학생", "대학원생"] };
let seq = 0;
const member = (신분: string, role: TeamMember["role"] = "member", answers: Record<string, Answer> = {}, email = "someone@example.com"): TeamMember => ({
  id: `m${++seq}`,
  role,
  person: { email, answers: { 신분, ...answers } },
});
const holds = (rule: TeamRule, members: TeamMember[]) => teamRuleHolds(rule, STUDENT, members);
const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof EngineError ? `${e.code} ${e.detail[0]}` : String(e);
  }
  return "no error";
};

describe("teamRuleHolds", () => {
  const two = () => [member("대학생", "leader"), member("대학원생")];
  const mixed = () => [member("대학생", "leader"), member("직장인"), member("직장인")];

  it("counts members for all_members, any_member, no_member and majority", () => {
    expect(holds("all_members", two())).toEqual({ ok: true, rule: "all_members", passed: 2, total: 2, need: 2, failed: [] });
    expect(holds("all_members", mixed())).toEqual({ ok: false, rule: "all_members", passed: 1, total: 3, need: 3, failed: [{ path: "", field: "신분", op: "in" }] });
    expect(holds("any_member", mixed())).toMatchObject({ ok: true, need: 1 });
    expect(holds("any_member", [member("직장인")]).ok).toBe(false);
    expect(holds("no_member", [member("직장인"), member("직장인")])).toMatchObject({ ok: true, passed: 0, need: 0 });
    expect(holds("no_member", mixed()).ok).toBe(false);
    expect(holds("majority", [member("대학생"), member("대학생"), member("직장인")])).toMatchObject({ ok: true, need: 2 });
    expect(holds("majority", [member("대학생"), member("직장인")])).toMatchObject({ ok: false, need: 2 });
  });

  it("checks at_least, at_most and ratio with integer arithmetic", () => {
    expect(holds({ at_least: 1 }, mixed())).toMatchObject({ ok: true, need: 1 });
    expect(holds({ at_least: 2 }, mixed())).toMatchObject({ ok: false, need: 2 });
    expect(holds({ at_most: 1 }, mixed())).toMatchObject({ ok: true, need: 1 });
    expect(holds({ at_most: 0 }, mixed()).ok).toBe(false);
    // 1 of 3 is 33.3333...%: ratio 0.333333 holds, 0.333334 does not.
    expect(holds({ ratio: 0.333333 }, mixed())).toMatchObject({ ok: true, need: 1 });
    expect(holds({ ratio: 0.333334 }, mixed())).toMatchObject({ ok: false, need: 2 });
    expect(holds({ ratio: 1 }, two())).toMatchObject({ ok: true, need: 2 });
    // 0.07 × 100 members: R = 70000, need ⌈7⌉ = 7, not 8 from 7.000000000000001.
    const hundred = Array.from({ length: 50 }, (_, i) => member(i < 4 ? "대학생" : "직장인"));
    expect(holds({ ratio: 0.07 }, hundred)).toMatchObject({ ok: true, need: 4, passed: 4 });
  });

  it("leader needs every leader to qualify, and a leader to exist", () => {
    expect(holds("leader", mixed())).toMatchObject({ ok: true, passed: 1, total: 1, need: 1 });
    expect(holds("leader", [member("직장인", "leader"), member("대학생")])).toMatchObject({ ok: false, total: 1 });
    expect(holds("leader", [member("대학생")])).toMatchObject({ ok: false, total: 0 });
  });

  it("pick judges the members with the largest or smallest value, ties included", () => {
    const kinds = { kind: "number" as const };
    const team = [member("대학생", "leader", { 나이: 20 }), member("직장인", "member", { 나이: "31" }), member("대학생", "member", { 나이: 31 }), member("직장인")];
    expect(holds({ pick: { by: "나이", order: "max", ...kinds } }, team)).toMatchObject({ ok: false, rule: "pick", passed: 1, total: 2, need: 2 });
    expect(holds({ pick: { by: "나이", order: "min", ...kinds } }, team)).toMatchObject({ ok: true, passed: 1, total: 1 });
    const rank = { by: "학위", order: "max" as const, kind: "rank" as const, rank: ["학사", "석사", "박사"] };
    const degrees = [member("직장인", "member", { 학위: "박사" }), member("대학원생", "member", { 학위: "석사" }), member("대학생", "member", { 학위: "기타" })];
    expect(holds({ pick: rank }, degrees)).toMatchObject({ ok: false, total: 1 });
    expect(holds({ pick: { ...rank, order: "min" } }, degrees)).toMatchObject({ ok: true, total: 1 });
    const dates = [member("대학생", "member", { 생일: "2004-01-01" }), member("직장인", "member", { 생일: "1990-01-01" })];
    expect(holds({ pick: { by: "생일", order: "max", kind: "date" } }, dates).ok).toBe(true);
    expect(holds({ pick: { by: "없음", order: "max", kind: "number" } }, dates)).toMatchObject({ ok: false, total: 0 });
  });

  it("is false for every rule on a team without members", () => {
    const rules: TeamRule[] = ["all_members", "any_member", "no_member", "majority", "leader", { at_least: 1 }, { at_most: 3 }, { ratio: 0.5 }, { pick: { by: "나이", order: "max" } }];
    for (const rule of rules) expect(holds(rule, []).ok, JSON.stringify(rule)).toBe(false);
  });

  it("refuses bad member ids, duplicates and teams over 50 with E_INPUT", () => {
    const bad = (id: string) => [{ ...member("대학생"), id }];
    expect(code(() => holds("all_members", bad("kim@example.com")))).toBe("E_INPUT members[0].id");
    expect(code(() => holds("all_members", bad("constructor")))).toBe("E_INPUT members[0].id");
    expect(code(() => holds("all_members", bad("__proto__")))).toBe("E_INPUT members[0].id");
    const m = member("대학생");
    expect(code(() => holds("all_members", [m, { ...m }]))).toBe("E_INPUT members[1].id");
    expect(code(() => holds("all_members", Array.from({ length: 51 }, () => member("대학생"))))).toBe("E_INPUT members");
  });

  it("refuses a malformed team rule with E_CONFIG", () => {
    for (const rule of ["everyone", { at_least: 0 }, { at_most: -1 }, { ratio: 0 }, { ratio: 1.5 }, { at_least: 1.5 }, { pick: { by: "x", order: "up" } }, { at_least: 1, at_most: 2 }]) {
      expect(code(() => holds(rule as TeamRule, [member("대학생")])), JSON.stringify(rule)).toBe("E_CONFIG team_rule");
    }
  });
});

describe("resolveDivision", () => {
  const def = (team_rule: TeamRule, name = "학생부", when: Cond = STUDENT): DivisionDef => ({ name, when, team_rule });
  const DIVS = { student: def("all_members"), general: def("all_members", "일반부", {}) };
  const track = (division_mode: DivisionTrack["division_mode"], divisions = ["student", "general"], unit?: DivisionTrack["unit"]): DivisionTrack => ({ divisions, division_mode, ...(unit ? { unit } : {}) });
  const input = (t: DivisionTrack, members: TeamMember[], more: Partial<DivisionInput> = {}): DivisionInput => ({ track: t, divisions: DIVS, members, ...more });
  const students = () => [member("대학생", "leader"), member("대학원생")];
  const mixed = () => [member("대학생", "leader"), member("직장인")];

  it("gives a track without divisions no division", () => {
    expect(resolveDivision(input(track("auto", []), mixed()))).toEqual({ division: null, ok: true, source: "none", reasons: [], problem: null });
  });

  it("auto: the first division in order that fits, with the reasons judged so far", () => {
    const r = resolveDivision(input(track("auto"), students()));
    expect(r).toMatchObject({ division: "student", ok: true, source: "auto", problem: null });
    expect(r.reasons).toHaveLength(1);
    const m = resolveDivision(input(track("auto"), mixed()));
    expect(m).toMatchObject({ division: "general", ok: true, source: "auto" });
    expect(m.reasons.map((x) => [x.division, x.ok, x.passed, x.total])).toEqual([
      ["student", false, 1, 2],
      ["general", true, 2, 2],
    ]);
    const none = resolveDivision(input(track("auto", ["student"]), mixed()));
    expect(none).toMatchObject({ division: null, ok: false, problem: "NO_MATCH" });
  });

  it("declared: checks the chosen division", () => {
    expect(resolveDivision(input(track("declared"), students(), { declared: "student" }))).toMatchObject({ division: "student", ok: true, source: "declared" });
    expect(resolveDivision(input(track("declared"), mixed()))).toMatchObject({ division: null, ok: false, problem: "NOT_DECLARED", reasons: [] });
    expect(resolveDivision(input(track("declared"), mixed(), { declared: "senior" }))).toMatchObject({ ok: false, problem: "DECLARED_NOT_OPEN" });
    const unmet = resolveDivision(input(track("declared"), mixed(), { declared: "student" }));
    expect(unmet).toMatchObject({ division: null, ok: false, problem: "DECLARED_NOT_MET" });
    expect(unmet.reasons[0]).toEqual({ division: "student", ok: false, rule: "all_members", k: null, ratio_ppm: null, pick: null, passed: 1, total: 2, need: 2, failed: [{ path: "", field: "신분", op: "in" }] });
  });

  it("override wins while its division is open, keeps the computed reasons and never the reason text", () => {
    const override = { division: "student", reason: "재학증명서 확인(내부 메모)" };
    const r = resolveDivision(input(track("auto"), mixed(), { override }));
    expect(r).toMatchObject({ division: "student", ok: true, source: "override", problem: null });
    expect(r.reasons.map((x) => x.division)).toEqual(["student", "general"]);
    expect(JSON.stringify(r)).not.toContain("내부 메모");
    expect(resolveDivision(input(track("auto", ["general"]), mixed(), { override }))).toMatchObject({ division: null, ok: false, source: "override", problem: "OVERRIDE_NOT_OPEN" });
    expect(code(() => resolveDivision(input(track("auto"), mixed(), { override: { division: "student", reason: "" } })))).toBe("E_INPUT override.reason");
    expect(code(() => resolveDivision(input(track("auto"), mixed(), { override: { division: "student", reason: "x".repeat(501) } })))).toBe("E_INPUT override.reason");
  });

  it("carries k, ratio_ppm and pick in the reasons", () => {
    const divisions = { a: def({ at_least: 2 }), b: def({ ratio: 0.07 }), c: def({ pick: { by: "나이", order: "max", kind: "number" } }) };
    const r = resolveDivision({ track: track("auto", ["a", "b", "c"]), divisions, members: mixed() });
    expect(r.reasons.map((x) => [x.rule, x.k, x.ratio_ppm, x.pick])).toEqual([
      ["at_least", 2, null, null],
      ["ratio", null, 70000, null],
    ]);
    const c = resolveDivision({ track: track("declared", ["c"]), divisions, members: mixed(), declared: "c" });
    expect(c.reasons[0]).toMatchObject({ rule: "pick", pick: { by: "나이", order: "max" }, total: 0 });
  });

  it("individual tracks apply when to the one member, without a quantifier", () => {
    const t = track("auto", ["student", "general"], "individual");
    expect(resolveDivision(input(t, [member("대학생")])).reasons[0]).toMatchObject({ rule: "individual", ok: true, passed: 1, total: 1, need: 1 });
    expect(resolveDivision(input(t, [member("직장인")]))).toMatchObject({ division: "general" });
    expect(code(() => resolveDivision(input(t, mixed())))).toBe("E_INPUT members");
    expect(code(() => resolveDivision(input(t, [])))).toBe("E_INPUT members");
  });

  it("throws E_CONFIG when a track opens a division that is not defined, or the mode is unknown", () => {
    expect(code(() => resolveDivision(input(track("auto", ["ghost"]), mixed())))).toBe("E_CONFIG divisions.ghost");
    expect(code(() => resolveDivision(input(track("vote" as "auto"), mixed())))).toBe("E_CONFIG division_mode");
  });

  it("never puts a member's answers or email in the result", () => {
    const secretive = [member("비밀 신분 값", "leader", {}, "secret.person@corp.example"), member("다른 비밀", "member", {}, "other@corp.example")];
    const divisions = { student: def("any_member"), general: def("leader", "일반부", { not: { field: "신분", eq: "비밀 신분 값" } }) };
    const result = resolveDivision({ track: track("auto"), divisions, members: secretive });
    expect(result.ok).toBe(false);
    const text = JSON.stringify(result) + describeDivision(result, { names: { student: "학생부", general: "일반부" }, open: ["student", "general"] }).reasons.join();
    for (const value of ["비밀 신분 값", "다른 비밀", "secret.person", "other@", "corp.example"]) expect(text).not.toContain(value);
  });
});

describe("freezeDivision and divisionNeedsReview", () => {
  const DIVS = { student: { name: "학생부", when: STUDENT, team_rule: "all_members" as const }, general: { name: "일반부", when: {}, team_rule: "all_members" as const } };
  const t: DivisionTrack = { divisions: ["student", "general"], division_mode: "auto" };
  const a = member("대학생", "leader");
  const b = member("대학원생");
  const c = member("직장인");

  it("records the division, the members in order and the override reason", () => {
    const rec = freezeDivision({ track: t, divisions: DIVS, members: [b, a] }, "team_lock", "2027-03-02T09:00:00+09:00", 7);
    expect(rec).toMatchObject({ division: "student", ok: true, as_of: "team_lock", at: "2027-03-02T09:00:00+09:00", rule_revision: 7, source: "auto", override_reason: null });
    expect(rec.members).toEqual([a.id, b.id].sort());
    const over = freezeDivision({ track: t, divisions: DIVS, members: [a, c], override: { division: "student", reason: "사유" } }, "team_lock", "2027-03-02T10:00:00+09:00", 7);
    expect(over).toMatchObject({ division: "student", source: "override", override_reason: "사유" });
    const none = freezeDivision({ track: { ...t, divisions: ["student"] }, divisions: DIVS, members: [a, c] }, "submission", "2027-03-03T10:00:00+09:00", 8);
    expect(none).toMatchObject({ division: null, ok: false });
  });

  it("asks for review when members change, the division changes or nothing fits", () => {
    const rec = freezeDivision({ track: t, divisions: DIVS, members: [a, b] }, "team_lock", "2027-03-02T09:00:00+09:00", 1);
    expect(divisionNeedsReview(rec, { track: t, divisions: DIVS, members: [b, a] })).toEqual({ review: false, reasons: [] });
    expect(divisionNeedsReview(rec, { track: t, divisions: DIVS, members: [a, b, c] })).toEqual({ review: true, reasons: ["MEMBERS_CHANGED", "DIVISION_CHANGED"] });
    const strict = { track: { ...t, divisions: ["student"] }, divisions: DIVS, members: [a, b, c] };
    expect(divisionNeedsReview(rec, strict).reasons).toEqual(["MEMBERS_CHANGED", "DIVISION_CHANGED", "NOT_ELIGIBLE"]);
    // A change that gives the same division is still a member change.
    const same = { track: t, divisions: DIVS, members: [a, member("대학생")] };
    expect(divisionNeedsReview(rec, same).reasons).toEqual(["MEMBERS_CHANGED"]);
  });

  it("checks an overridden record only for members and the division still being open", () => {
    const rec = freezeDivision({ track: t, divisions: DIVS, members: [a, c], override: { division: "student", reason: "사유" } }, "team_lock", "2027-03-02T09:00:00+09:00", 1);
    expect(divisionNeedsReview(rec, { track: t, divisions: DIVS, members: [a, c] })).toEqual({ review: false, reasons: [] });
    expect(divisionNeedsReview(rec, { track: { ...t, divisions: ["general"] }, divisions: DIVS, members: [a] }).reasons).toEqual(["MEMBERS_CHANGED", "OVERRIDE_NOT_OPEN"]);
  });
});

describe("describeDivision", () => {
  const names = { student: "학생부", general: "일반부" };
  const reason = (rule: string, more: object = {}) => ({ division: "student", ok: false, rule, k: null, ratio_ppm: null, pick: null, passed: 1, total: 3, need: 3, failed: [{ path: "", field: "신분", op: "in" as const }], ...more });

  it("says the counts and the failed checks, in Korean and English", () => {
    const result = { division: null, ok: false, source: "declared" as const, reasons: [reason("all_members")], problem: "DECLARED_NOT_MET" as const };
    expect(describeDivision(result, { names, open: ["student", "general"] })).toEqual({
      reasons: ['학생부: 팀원 3명 중 1명 충족 · 팀원 전원이 조건을 만족해야 합니다. 맞지 않은 조건: "신분"(in)'],
      problem: "고른 부문(학생부)의 조건을 만족하지 않습니다.",
    });
    expect(describeDivision(result, { names: { student: "Student" }, open: ["student"] }, "en").reasons[0]).toBe(
      'Student: 1 of 3 members qualify · every member must meet the condition. Conditions not met: "신분"(in)',
    );
  });

  it("writes ratio percentages from the integer ppm, and the special cases", () => {
    const say = (r: object) => describeDivision({ division: null, ok: false, source: "auto", reasons: [reason("x", r)], problem: "NO_MATCH" }, { names, open: [] }).reasons[0];
    expect(say({ rule: "ratio", ratio_ppm: 70000 })).toMatch(/팀원의 7% 이상/);
    expect(say({ rule: "ratio", ratio_ppm: 333333 })).toMatch(/팀원의 33\.3333% 이상/);
    expect(say({ rule: "at_least", k: 2 })).toMatch(/2명 이상이/);
    expect(say({ rule: "leader", total: 0, failed: [] })).toBe("학생부: 조장이 없습니다");
    expect(say({ rule: "pick", total: 0, pick: { by: "나이", order: "max" }, failed: [] })).toBe("학생부: 기준 값(나이)이 있는 팀원이 없습니다");
    expect(say({ rule: "pick", total: 2, passed: 1, pick: { by: "나이", order: "max" }, failed: [] })).toBe("학생부: 기준 팀원(나이 최댓값) 2명 중 1명 충족 · 기준 팀원이 모두 만족해야 합니다");
    expect(say({ rule: "all_members", total: 0, failed: [] })).toBe("학생부: 팀원이 없습니다");
    expect(say({ rule: "individual", ok: true, failed: [] })).toBe("학생부: 조건을 만족합니다");
  });

  it("lists the open divisions for NOT_DECLARED", () => {
    const result = { division: null, ok: false, source: "declared" as const, reasons: [], problem: "NOT_DECLARED" as const };
    expect(describeDivision(result, { names, open: ["student", "general"] }).problem).toBe("부문을 골라 주세요. 고를 수 있는 부문: 학생부, 일반부");
  });

  it("has the same template keys in both languages", () => {
    expect(Object.keys(RULE_TEMPLATES.en).sort()).toEqual(Object.keys(RULE_TEMPLATES.ko).sort());
  });
});
