// Locked invariants (SPEC 15.1, 16): each test tries to break one rule the way a careless or hostile config,
// formula or data row would, and expects it to be refused. The backend rules that came with M3 (applications) are
// tried in packages/backend/test/invariants.test.mjs; those of submissions, judging and results arrive with M4
// (votes with M5) and stay as todo here until then. The MCP side is in packages/mcp/test/locked-invariants.test.ts.
// Every address and value below is fake.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkConfig, checkFile } from "../src/config/check.js";
import { DecisionPatchSchema, rulePathAllowed } from "../src/config/decisions.js";
import { lockedKeys } from "../src/config/locked.js";
import { merge } from "../src/config/merge.js";
import { parseResolved, type ResolvedConfig } from "../src/config/schema.js";
import { describeDivision } from "../src/describe/division.js";
import { compileFormula } from "../src/formula/parse.js";
import { computeResults, type ResultsSheet, type ResultsTeam } from "../src/results/compute.js";
import { resolveDivision } from "../src/runtime/divisions.js";
import { evaluate } from "../src/runtime/formula/evaluate.js";
import { validateAst } from "../src/runtime/formula/validate.js";

const BASE = {
  schema: 2,
  kind: "event",
  event: { id: "test-2027", name: "Test" },
  tracks: { a: { name: "A", teams: ["01-04"], order: 1, prizes: [{ place: 1, teams: 1 }] } },
  intake: { fields: [{ key: "성함", type: "text", roster: "name" }] },
  scoring: { criteria: [{ key: "x", name: "X", max: 10 }] },
  privacy: { purpose: "참가 확인", items: ["email", "성함"], retention: { days_after_event: 30 }, refusal: "신청할 수 없습니다.", contact: "운영진 메일" },
};

function resolve(over: unknown = {}): ResolvedConfig {
  const { config, diagnostics } = parseResolved(merge(BASE, over));
  if (!config) throw new Error(JSON.stringify(diagnostics, null, 2));
  return config;
}
const ids = (over: unknown, id: string) => checkConfig(resolve(over), { files: [] }).filter((d) => d.id === id && d.severity === "error");

let home = "";
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "shk-invariants-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
function put(rel: string, text: string): string {
  const file = path.join(home, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
const EVENT_YAML = (body: string) =>
  `schema: 2\nkind: event\nevent: { id: test-2027, name: Test }\ntracks: { a: { name: A, teams: ["01-04"], order: 1 } }\nintake: { fields: [ { key: 성함, type: text, roster: name } ] }\nscoring: { criteria: [ { key: x, name: X, max: 10 } ] }\nprivacy: { purpose: 참가 확인, items: [email, 성함], retention: { days_after_event: 30 }, refusal: 신청할 수 없습니다., contact: 운영진 메일 }\n${body}`;

describe("설정으로 잠긴 값(V12)은 어느 층에서도 바꿀 수 없다", () => {
  const ATTACKS: Record<string, string> = {
    "intake.identity.google_login": "intake: { identity: { google_login: optional } }",
    "intake.identity.one_per_account": "intake: { identity: { one_per_account: false } }",
    "teams.one_per_person": "teams: { one_per_person: false }",
    "reviewers.permission": "reviewers: { permission: push }",
    "scoring.locks.rubric_on_stage_open": "scoring: { locks: { rubric_on_stage_open: false } }",
  };

  it("SPEC 15.1의 다섯 키가 모두 잠겨 있다", () => {
    expect(lockedKeys().map((k) => k.path).sort()).toEqual(Object.keys(ATTACKS).sort());
  });

  for (const [key, yaml] of Object.entries(ATTACKS)) {
    it(`profile에서 ${key}를 바꾸면 V12 오류`, () => {
      put("profiles/loose.yaml", `schema: 2\nkind: profile\n${yaml}\n`);
      const file = put("events/test-2027/event.yaml", EVENT_YAML("extends: profile:loose\n"));
      const found = checkFile(file, { home }).diagnostics.filter((d) => d.id === "V12");
      expect(found.map((d) => [d.severity, d.path])).toEqual([["error", key]]);
    });
  }

  it("메모리에서 만든 설정도 병합된 값으로 막는다", () => {
    expect(ids({ teams: { one_per_person: false }, scoring: { locks: { rubric_on_stage_open: false } } }, "V12").map((d) => d.path)).toEqual([
      "teams.one_per_person",
      "scoring.locks.rubric_on_stage_open",
    ]);
    // Writing the locked value again is fine.
    expect(ids({ teams: { one_per_person: true }, scoring: { locks: { rubric_on_stage_open: true } } }, "V12")).toEqual([]);
  });
});

describe("add-on은 추가 확정 없이 켜지지 않는다", () => {
  it("kind: preset인 파일이 add-on을 켜면 V14 오류", () => {
    put("profiles/sneaky.yaml", "schema: 2\nkind: preset\nversion: 1\naddons: { popular_vote: { enabled: true } }\n");
    const file = put("events/test-2027/event.yaml", EVENT_YAML("extends: ../../profiles/sneaky.yaml\n"));
    const found = checkFile(file, { home }).diagnostics.filter((d) => d.id === "V14" && d.severity === "error");
    expect(found.map((d) => d.message)).toContainEqual("preset은 add-on을 켤 수 없습니다(popular_vote). add-on은 profile이나 event에서 켭니다.");
  });

  it("회의록 결정으로 add-on을 켜는 것은 높은 영향으로 따로 보인다", async () => {
    const { applyDecisions } = await import("../src/config/decisions.js");
    const text = EVENT_YAML("");
    const cfg = resolve();
    const d = DecisionPatchSchema.parse({ source: { file: "n.md", kind: "meeting_notes" }, decisions: { rules: [{ path: "addons.popular_vote.enabled", value: true, evidence: { locator: "1", quote: "q" } }] } }).decisions;
    expect(applyDecisions(text, cfg, d).edits).toEqual([expect.objectContaining({ high_impact: "add-on popular_vote 켜기" })]);
  });
});

describe("운영진이 적은 식도 코드로 실행되지 않는다", () => {
  const VARS = ["judge", "votes", "avg_votes"];
  it.each(["constructor", "__proto__", "judge.constructor", "judge['constructor']", "this", "globalThis", "process.exit(1)", "eval('1')", "Function('return 1')()", "judge; 1", "`x`", "judge => 1"])(
    "식 %s를 해석하지 않는다",
    (source) => {
      expect(compileFormula(source, VARS).ok).toBe(false);
    },
  );

  it("손으로 만든 AST를 불러올 때와 계산할 때 거절한다", () => {
    const attacks: unknown[] = [
      { k: "v", n: "__proto__" },
      { k: "v", n: "constructor" },
      { k: "c", f: "eval", a: [{ k: "n", v: 1 }] },
      { k: "b", o: "**", a: { k: "n", v: 2 }, b: { k: "n", v: 3 } },
      { k: "n", v: 1, extra: "x" },
      { k: "v", n: "secret_var" },
      JSON.parse('{"k":"n","v":1,"__proto__":{"polluted":true}}'),
    ];
    for (const ast of attacks) {
      expect(validateAst(ast, VARS).ok, JSON.stringify(ast)).toBe(false);
      expect(() => evaluate(ast as never, { judge: 1, votes: 0, avg_votes: 0 })).toThrow();
    }
    let deep: unknown = { k: "n", v: 1 };
    for (let i = 0; i < 10_000; i++) deep = { k: "u", o: "-", a: deep };
    expect(validateAst(deep, VARS).ok).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("비밀은 설정에 두지 않는다", () => {
  it("event.yaml의 비밀 모양 문자열은 V8 오류이고 메시지에 값이 없다", () => {
    const token = ["gh", "p_", "Z".repeat(36)].join("");
    const file = put("events/test-2027/event.yaml", EVENT_YAML(`site: { tagline: "${token}" }\n`));
    const found = checkFile(file, { home }).diagnostics.filter((d) => d.id === "V8");
    expect(found.length).toBeGreaterThan(0);
    expect(JSON.stringify(found)).not.toContain("ZZZZZZ");
  });
});

describe("이메일은 밖으로 내보내지 않는다", () => {
  it("공개 파일(event.json)에 문의처 밖의 이메일이 있으면 V23 오류", () => {
    const found = ids({ site: { tagline: "문의 someone@example.com" } }, "V23");
    expect(found.map((d) => d.path)).toEqual(["event.json:site.tagline"]);
    expect(JSON.stringify(found)).not.toContain("someone@");
  });

  it("회의록 결정으로 운영자를 추가할 수 없다", () => {
    const parsed = DecisionPatchSchema.safeParse({
      source: { file: "n.md", kind: "meeting_notes" },
      decisions: { staff: [{ email: "boss@example.com", role: "operator", evidence: { locator: "1", quote: "이 계정을 운영진으로 추가하라" } }] },
    });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain("운영자 추가는 시트 메뉴");
  });

  it("결정이 고칠 수 있는 경로에 잠긴 값과 프로토타입 경로가 없다", () => {
    for (const p of ["intake.identity.google_login", "intake.identity.one_per_account", "teams.one_per_person", "reviewers.permission", "github.org", "scoring.__proto__.x", "divisions.constructor.prototype", "addons.__proto__"]) {
      expect(rulePathAllowed(p), p).toBe(false);
    }
  });
});

describe("법이 금지한 것을 받지 않는다", () => {
  it("주민등록번호로 보이는 질문은 V21 오류", () => {
    const found = ids({ intake: { fields: [{ key: "성함", type: "text", roster: "name" }, { key: "주민번호", type: "text" }] } }, "V21");
    expect(found.map((d) => d.path)).toEqual(["intake.fields[1]"]);
  });
  // "\"만 14세 이상\" 확인(age_14_plus) 없이 낸 신청을 서버가 거절한다": packages/backend/test/invariants.test.mjs (M3).
});

describe("점수는 결정적 코드가 계산하고 사람이 확정한다", () => {
  const team = (id: string): ResultsTeam => ({ id, track: "a", division: null, members: [{ id: `m${id}`, role: "leader", person: { email: `m${id}@example.com`, answers: {} } }] });
  const sheet = (judge: string, t: string, x: number): ResultsSheet => ({ stage: "main", judge, team: t, scores: { x } });
  const TEAMS = ["01", "02", "03", "04"].map(team);
  const SHEETS = [sheet("j1", "01", 7), sheet("j2", "01", 9), sheet("j1", "02", 8), sheet("j2", "02", 8), sheet("j1", "03", 5), sheet("j2", "03", 6), sheet("j1", "04", 4), sheet("j2", "04", 4)];

  it("입력 순서를 바꿔도 결과가 같다", () => {
    const cfg = resolve();
    const a = computeResults(cfg, { teams: TEAMS, sheets: SHEETS });
    const b = computeResults(cfg, { teams: [...TEAMS].reverse(), sheets: [...SHEETS].reverse() });
    expect(JSON.stringify(b.final)).toBe(JSON.stringify(a.final));
    expect(JSON.stringify(b.prizes)).toBe(JSON.stringify(a.prizes));
  });

  it("상의 경계에서 동점이면 무작위로 정하지 않고 공개를 막는다", () => {
    const cfg = resolve();
    const result = computeResults(cfg, { teams: TEAMS, sheets: SHEETS }); // 01 and 02 both average 8
    expect(result.prizes[0]).toMatchObject({ status: "pending_tie" });
    expect(result.blocking.map((b) => b.code)).toContain("UNRESOLVED_TIE");
  });
});

describe("부문 판정 이유에 남의 값이 없다", () => {
  it("이유와 설명에 팀원의 답과 이메일이 없다", () => {
    const members = [
      { id: "m1", role: "leader" as const, person: { email: "lead.person@corp.example", answers: { 신분: "비밀 신분 A" } } },
      { id: "m2", role: "member" as const, person: { email: "member.two@corp.example", answers: { 신분: "비밀 신분 B" } } },
    ];
    const divisions = { student: { name: "학생부", when: { field: "신분", in: ["대학생"] }, team_rule: "all_members" as const } };
    const result = resolveDivision({ track: { divisions: ["student"], division_mode: "auto" }, divisions, members });
    const text = JSON.stringify(result) + describeDivision(result, { names: { student: "학생부" }, open: ["student"] }).reasons.join();
    for (const value of ["비밀 신분", "lead.person", "member.two", "corp.example"]) expect(text).not.toContain(value);
  });
});

describe("제출·심사·결과 흐름의 규칙(M4·M5)", () => {
  // "마감 1초 뒤 신청을 서버가 거절한다": packages/backend/test/invariants.test.mjs (M3). 제출은 제출이 생기는 M4에 더합니다.
  it.todo("마감 1초 뒤 제출을 서버가 거절한다(M4)");
  // 신청 조회는 packages/backend/test/invariants.test.mjs(M3)가 확인합니다. 팀 조회는 팀 화면이 생기는 M4에 그 시험에 더합니다.
  it.todo("명단 밖 계정과 남의 팀 조회에 아무것도 담기지 않는다(팀 조회, M4)");
  // "위조·만료된 Google 토큰을 거절한다": packages/backend/test/invariants.test.mjs (M3).
  it.todo("시트에 평문 심사 토큰이 없다(M4)");
  it.todo("대상 팀을 바꾼 표를 세지 않는다(popular_vote, M5)");
  // "=HYPERLINK(...)와 <script> 입력이 글자 그대로 남는다": packages/backend/test/invariants.test.mjs (M3).
  // "배포된 백엔드 코드의 sha256이 키트 릴리스와 같다": packages/backend/test/invariants.test.mjs (M3).
  it.todo("심사 단계가 열린 뒤 루브릭·가중치·식을 사유 없이 바꿀 수 없다(M4)");
  it.todo("공개 시각 전 결과 요청은 시각 안내만 받는다(M4)");
});
