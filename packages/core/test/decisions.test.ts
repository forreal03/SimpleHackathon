// Decision patches (SPEC 10.3, 10.4): the schema, the allowed paths and the edits of event.yaml.
import YAML from "yaml";
import { describe, expect, it } from "vitest";
import { applyDecisions, checkRosterDecisions, decisionPatchJsonSchema, DecisionPatchSchema, editYaml, prizeTotal, rulePathAllowed } from "../src/config/decisions.js";
import { merge } from "../src/config/merge.js";
import { parseResolved, type ResolvedConfig } from "../src/config/schema.js";

const EVENT_YAML = `# 운영진이 쓴 설명은 남아야 합니다.
schema: 2
kind: event
event: { id: test-2027, name: Test }
tracks:
  a:
    name: A
    teams: ["01-05"]
    team_size: { min: 2, max: 4 }
    prizes:
      - { place: 1, teams: 1, amount: 1000000 }
  b:
    name: B
    teams: ["06-10"]
    divisions: [student, general]
    prizes:
      student: [{ place: 1, teams: 1, amount: 500000 }]
      general: []
intake: { fields: [{ key: 성함, type: text, roster: name }] }
scoring: { criteria: [{ key: x, name: X, max: 10 }] }
privacy: { purpose: 참가 확인, items: [email, 성함], retention: { days_after_event: 30 }, refusal: 신청할 수 없습니다., contact: 운영진 메일 }
`;

function resolve(text: string): ResolvedConfig {
  const { config, diagnostics } = parseResolved(merge({}, YAML.parse(text)));
  if (!config) throw new Error(JSON.stringify(diagnostics, null, 2));
  return config;
}
const CFG = resolve(EVENT_YAML);
const ev = { locator: "1쪽", quote: "그렇게 하기로 했다" };
const none = { rules: [], schedule: [], prizes: [], content: [] };

describe("DecisionPatchSchema", () => {
  it("takes a patch with defaults and refuses an operator in staff", () => {
    const ok = DecisionPatchSchema.parse({ source: { file: "회의록.md", kind: "meeting_notes" }, decisions: {} });
    expect(ok.decisions.rules).toEqual([]);
    const bad = DecisionPatchSchema.safeParse({ source: { file: "a.md", kind: "plan" }, decisions: { staff: [{ email: "op@example.com", role: "operator", evidence: ev }] } });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad.error?.issues)).toContain("운영자 추가");
  });

  it("needs evidence on every decision", () => {
    const r = DecisionPatchSchema.safeParse({ source: { file: "a.md", kind: "plan" }, decisions: { rules: [{ path: "scoring.precision", value: 1 }] } });
    expect(r.success).toBe(false);
  });

  it("exports a JSON Schema", () => {
    const s = decisionPatchJsonSchema();
    expect(s.type).toBe("object");
    expect(Object.keys(s.properties as object)).toEqual(["source", "decisions", "budget_total", "unresolved", "skipped"]);
  });
});

describe("rulePathAllowed", () => {
  it.each(["scoring.precision", "schedule.main.start", "addons.popular_vote.enabled", "tracks.a.team_size.max", "divisions.student.when", "privacy.retention.days_after_event", "prizes", "prize_policy.max_per_team"])(
    "allows %s",
    (p) => expect(rulePathAllowed(p)).toBe(true),
  );
  it.each(["github.org", "privacy.purpose", "intake.fields", "event.id", "tracks.a.teams", "backend.sheet", "scoring.__proto__.x", "modules.site", "site.tagline"])("refuses %s", (p) =>
    expect(rulePathAllowed(p)).toBe(false),
  );
});

describe("applyDecisions", () => {
  it("writes rules and schedule into the YAML and keeps its comments", () => {
    const r = applyDecisions(EVENT_YAML, CFG, {
      ...none,
      rules: [{ path: "scoring.precision", value: 1, evidence: ev }],
      schedule: [{ key: "main.start", at: "2027-04-03T19:00:00+09:00", evidence: ev }],
    });
    expect(r.refused).toEqual([]);
    expect(r.text).toContain("# 운영진이 쓴 설명은 남아야 합니다.");
    const out = YAML.parse(r.text);
    expect(out.scoring.precision).toBe(1);
    expect(out.schedule.main.start).toBe("2027-04-03T19:00:00+09:00");
  });

  it("refuses paths outside SPEC 10.4 and changes nothing for them", () => {
    const r = applyDecisions(EVENT_YAML, CFG, { ...none, rules: [{ path: "github.org", value: "evil", evidence: ev }], content: [{ path: "privacy.purpose", op: "set", value: "x", evidence: ev }] });
    expect(r.refused.map((x) => x.ref)).toEqual(["rules[0]", "content[0]"]);
    expect(r.edits).toEqual([]);
    expect(YAML.parse(r.text)).toEqual(YAML.parse(EVENT_YAML));
  });

  it("marks turning an add-on on as high impact", () => {
    const r = applyDecisions(EVENT_YAML, CFG, {
      ...none,
      rules: [
        { path: "addons.popular_vote.enabled", value: true, evidence: ev },
        { path: "addons.integrity_check", value: { enabled: true }, evidence: ev },
        { path: "addons.certificates.enabled", value: false, evidence: ev },
      ],
    });
    expect(r.edits.map((e) => e.high_impact)).toEqual(["add-on popular_vote 켜기", "add-on integrity_check 켜기", undefined]);
  });

  it("edits a track prize row, in a plain and a per-division table, one after another", () => {
    const r = applyDecisions(EVENT_YAML, CFG, {
      ...none,
      prizes: [
        { scope: { track: "a" }, place: 2, count: 2, amount: 300000, evidence: ev },
        { scope: { track: "a" }, place: 1, count: 1, amount: 2000000, evidence: ev },
        { scope: { track: "b", division: "general" }, place: 1, count: 1, amount: 400000, evidence: ev },
      ],
    });
    expect(r.refused).toEqual([]);
    const out = YAML.parse(r.text);
    expect(out.tracks.a.prizes).toEqual([
      { place: 1, teams: 1, amount: 2000000 },
      { place: 2, teams: 2, amount: 300000 },
    ]);
    expect(out.tracks.b.prizes).toEqual({ student: [{ place: 1, teams: 1, amount: 500000 }], general: [{ place: 1, teams: 1, amount: 400000 }] });
    expect(prizeTotal(resolve(r.text))).toBe(2000000 + 600000 + 500000 + 400000);
  });

  it("refuses a prize on an unknown track or division, or without the division a table needs", () => {
    const r = applyDecisions(EVENT_YAML, CFG, {
      ...none,
      prizes: [
        { scope: { track: "zz" }, place: 1, count: 1, evidence: ev },
        { scope: { track: "b", division: "zz" }, place: 1, count: 1, evidence: ev },
        { scope: { track: "b" }, place: 1, count: 1, evidence: ev },
      ],
    });
    expect(r.refused.map((x) => x.ref)).toEqual(["prizes[0]", "prizes[1]", "prizes[2]"]);
  });

  it("updates the count and amount of a prize entity through an update directive", () => {
    const text = EVENT_YAML + "prizes:\n  - { id: best-a, scope: { track: a }, place: 1, method: rank, amount: 10 }\n";
    const cfg = resolve(text);
    const r = applyDecisions(text, cfg, { ...none, prizes: [{ scope: { track: "a" }, place: 1, count: 2, amount: 20, evidence: ev }] });
    expect(YAML.parse(r.text).prizes).toEqual([{ id: "best-a", scope: { track: "a" }, place: 1, method: "rank", amount: 20, count: 2 }]);
  });

  it("adds links, sets site text and the contact, and leaves site.about and site.faq for M3", () => {
    const r = applyDecisions(EVENT_YAML, CFG, {
      ...none,
      content: [
        { path: "site.tagline", op: "set", value: "함께 만듭니다", evidence: ev },
        { path: "site.links", op: "add", value: { label: "안내", url: "https://example.com/a" }, evidence: ev },
        { path: "site.links", op: "add", value: { label: "규정", url: "https://example.com/b" }, evidence: ev },
        { path: "org.contact", op: "set", value: { email: "help@example.com" }, evidence: ev },
        { path: "site.tagline", op: "add", value: "x", evidence: ev },
        { path: "site.faq", op: "add", value: { q: "몇 명?", a: "2–4명" }, evidence: ev },
      ],
    });
    const out = YAML.parse(r.text);
    expect(out.site.tagline).toBe("함께 만듭니다");
    expect(out.site.links).toHaveLength(2);
    expect(out.site.contact).toEqual({ email: "help@example.com" });
    expect(r.refused.map((x) => [x.ref, x.reason.slice(0, 12)])).toEqual([
      ["content[4]", "op add는 site"],
      ["content[5]", "지금 설정에는 이 문구"],
    ]);
    expect(resolve(r.text).site.links).toHaveLength(2);
  });
});

describe("checkRosterDecisions", () => {
  it("finds unknown tracks, team sizes, two leaders and one person in two teams", () => {
    const p = checkRosterDecisions(CFG, {
      teams: [
        { team: { no: 1 }, track: "a", members: [{ email: "a@example.com", role: "leader" }, { email: "b@example.com", role: "leader" }], evidence: ev },
        { team: { no: 2 }, track: "a", members: [{ email: "A@example.com" }], evidence: ev },
        { team: { no: 3 }, track: "zz", members: [{ application_id: "r1" }], evidence: ev },
      ],
      staff: [{ email: "j@example.com", role: "judge", tracks: ["zz"], evidence: ev }],
    });
    expect(p).toEqual([
      "teams[0]: 조장이 두 명 이상입니다.",
      "teams[1]: 팀원 1명은 트랙의 팀 인원 2–4명 밖입니다.",
      "teams[1]: 한 사람이 팀 1과(와) 팀 2에 함께 있습니다(1인 1팀).",
      'teams[2]: 트랙 "zz"이(가) 설정에 없습니다.',
      'staff[0]: 트랙 "zz"이(가) 설정에 없습니다.',
    ]);
  });
});

describe("editYaml", () => {
  it("makes the same text as applyDecisions from the edits alone", () => {
    const r = applyDecisions(EVENT_YAML, CFG, {
      ...none,
      rules: [{ path: "scoring.precision", value: 1, evidence: ev }],
      prizes: [
        { scope: { track: "a" }, place: 2, count: 1, amount: 5, evidence: ev },
        { scope: { track: "a" }, place: 3, count: 1, amount: 1, evidence: ev },
      ],
    });
    expect(editYaml(EVENT_YAML, r.edits)).toBe(r.text);
  });
});
