// The V8 tests below use fake secret-shaped strings (tokens, keys) to test the config check's secret scan.
// None of them is a real credential; they are assembled at runtime so secret scanners do not flag this file.
import { describe, expect, it } from "vitest";
import { buildEventJson } from "../src/build/event-json.js";
import { checkConfig, type Diagnostic } from "../src/config/check.js";
import type { SourceFile } from "../src/config/load.js";
import { merge } from "../src/config/merge.js";
import { parseResolved, type ResolvedConfig } from "../src/config/schema.js";

/** A small valid event: one track of five teams, one question, one criterion. */
const BASE = {
  schema: 2,
  kind: "event",
  event: { id: "test-2027", name: "Test" },
  tracks: { a: { name: "A", teams: ["01-05"], order: 1 } },
  intake: { fields: [{ key: "성함", type: "text", roster: "name" }] },
  scoring: { criteria: [{ key: "x", name: "X", max: 10 }] },
  privacy: { purpose: "참가 확인", items: ["email", "성함"], retention: { days_after_event: 30 }, refusal: "신청할 수 없습니다.", contact: "운영진 메일" },
};

/** BASE with `over` merged on (null deletes), resolved; throws when the schema rejects it. */
function resolve(over: unknown = {}): ResolvedConfig {
  const { config, diagnostics } = parseResolved(merge(BASE, over));
  if (!config) throw new Error(JSON.stringify(diagnostics, null, 2));
  return config;
}

const run = (over: unknown = {}, files: SourceFile[] = []) => checkConfig(resolve(over), { files });
const problems = (over: unknown = {}, files: SourceFile[] = []) => run(over, files).filter((d) => d.severity !== "info");
const schemaErrors = (over: unknown) => parseResolved(merge(BASE, over)).diagnostics.map((d) => [d.id, d.path, d.message]);
const only = (id: string, list: Diagnostic[]) => list.filter((d) => d.id === id).map((d) => [d.severity, d.path, d.message]);

const POPULAR = { addons: { popular_vote: { enabled: true } } };

describe("checkConfig on a valid config", () => {
  it("finds no problems and reports max_total", () => {
    expect(run()).toEqual([{ id: "V3", severity: "info", path: "scoring.criteria", message: "심사 총점의 만점(max_total)은 10점입니다." }]);
  });
});

describe("V1: times", () => {
  const SCHEDULE = {
    schedule: {
      recruit: { open: "2027-03-01T08:00:00+09:00", close: "2027-03-20T23:59:59+09:00" },
      sessions: [{ id: "kickoff", at: "2027-03-25T19:00:00+09:00", title: "kickoff" }],
      main: { start: "2027-04-03T19:00:00+09:00", end: "2027-04-04T15:00:00+09:00", submit_deadline: "2027-04-04T10:00:00+09:00" },
      score_until: "2027-04-04T14:25:00+09:00",
      results_at: "off",
    },
    tracks: {
      a: { vote: { from: "2027-04-04T12:00:00+09:00", until: "2027-04-04T12:15:00+09:00" } },
      b: { name: "B", teams: ["06-10"], order: 2, submit_deadline: "2027-04-04T00:00:00Z", vote: { from: "2027-04-04T05:15:00Z", until: "2027-04-04T05:20:00Z" } },
    },
  };

  it("passes an ordered schedule with offsets; a track may have its own deadline", () => {
    expect(problems(SCHEDULE)).toEqual([]);
  });

  it("needs an offset on every time", () => {
    expect(only("V1", run(merge(SCHEDULE, { schedule: { main: { end: "2027-04-04T15:00:00" } } })))).toEqual([
      ["error", "schedule.main.end", '시각은 "2027-04-04T10:00:00+09:00"처럼 날짜, 시각, UTC 오프셋을 함께 적어야 합니다: 2027-04-04T15:00:00'],
    ]);
    expect(only("V1", run(merge(SCHEDULE, { schedule: { results_at: "2027-04-05" } })))).toHaveLength(1);
  });

  it("orders recruit, sessions, start, deadlines, vote windows and score_until", () => {
    const cases: [unknown, string, string][] = [
      [{ schedule: { recruit: { open: "2027-03-21T00:00:00+09:00" } } }, "schedule.recruit.close", "늦어야 합니다"],
      [{ schedule: { sessions: [{ id: "k", at: "2027-03-10T00:00:00+09:00", title: "k" }] } }, "schedule.sessions[0].at", "앞설 수 없습니다"],
      [{ schedule: { sessions: [{ id: "k", at: "2027-04-03T20:00:00+09:00", title: "k" }] } }, "schedule.main.start", "앞설 수 없습니다"],
      [{ schedule: { main: { submit_deadline: "2027-04-03T19:00:00+09:00" } } }, "schedule.main.submit_deadline", "늦어야 합니다"],
      [{ tracks: { a: { vote: { from: "2027-04-04T09:59:00+09:00" } } } }, "tracks.a.vote.from", "앞설 수 없습니다"],
      [{ tracks: { a: { vote: { until: "2027-04-04T12:00:00+09:00" } } } }, "tracks.a.vote.until", "늦어야 합니다"],
      [{ tracks: { a: { vote: { until: "2027-04-04T14:30:00+09:00" } } } }, "schedule.score_until", "앞설 수 없습니다"],
      [{ tracks: { b: { submit_deadline: "2027-04-03T10:00:00Z" } } }, "tracks.b.submit_deadline", "늦어야 합니다"],
    ];
    for (const [over, path, words] of cases) {
      const found = only("V1", run(merge(SCHEDULE, over)));
      expect(found, path).toHaveLength(1);
      expect(found[0]![1]).toBe(path);
      expect(found[0]![2]).toContain(words);
    }
  });

  it("compares the deadline with score_until when a track has no vote window", () => {
    const found = only("V1", run(merge(SCHEDULE, { tracks: { a: { vote: null } }, schedule: { score_until: "2027-04-04T09:00:00+09:00" } })));
    expect(found.map(([, path]) => path)).toEqual(["schedule.score_until", "schedule.score_until"]);
  });

  it("keeps ordering across missing times, strictly when a strict link is skipped", () => {
    const at = (day: string) => `2027-04-${day}T10:00:00+09:00`;
    const cases: [unknown, string, string][] = [
      [{ schedule: { recruit: { open: "2027-05-01T10:00:00+09:00" }, main: { start: at("01") } } }, "schedule.main.start", "늦어야 합니다"],
      [{ schedule: { sessions: [{ id: "k", at: at("10"), title: "k" }], main: { submit_deadline: at("02") } } }, "schedule.main.submit_deadline", "늦어야 합니다"],
      [{ schedule: { main: { start: at("03") } }, tracks: { a: { vote: { from: at("01"), until: at("02") } } } }, "tracks.a.vote.from", "늦어야 합니다"],
      [{ schedule: { main: { start: at("03") }, score_until: at("02") } }, "schedule.score_until", "늦어야 합니다"],
      [{ schedule: { recruit: { close: at("05") }, main: { start: at("05") } } }, "", ""],
    ];
    for (const [over, path, words] of cases) {
      const found = only("V1", run(over));
      if (path === "") {
        expect(found, "close = start without sessions is allowed").toEqual([]);
        continue;
      }
      expect(found, path).toHaveLength(1);
      expect(found[0]![1]).toBe(path);
      expect(found[0]![2]).toContain(words);
    }
  });

  it("refuses days the month does not have instead of rolling them over", () => {
    expect(only("V1", run({ schedule: { main: { start: "2027-04-31T10:00:00+09:00", submit_deadline: "2027-02-29T10:00:00+09:00" } } }))).toEqual([
      ["error", "schedule.main.start", "없는 날짜나 시각입니다: 2027-04-31T10:00:00+09:00"],
      ["error", "schedule.main.submit_deadline", "없는 날짜나 시각입니다: 2027-02-29T10:00:00+09:00"],
    ]);
    expect(only("V1", run({ schedule: { main: { start: "2028-02-29T10:00:00+09:00" } } }))).toEqual([]);
  });
});

describe("V2: team number ranges", () => {
  it("passes ranges that do not overlap", () => {
    expect(problems({ tracks: { b: { name: "B", teams: ["06-10", "12"] } } })).toEqual([]);
  });

  it("refuses ranges of different tracks that overlap, and backwards ranges", () => {
    expect(only("V2", run({ tracks: { b: { name: "B", teams: ["04-08"] }, c: { name: "C", teams: ["10-09"] } } }))).toEqual([
      ["error", "tracks.c.teams[0]", '팀 번호 범위 "10-09"는 작은 번호를 앞에 적어야 합니다.'],
      ["error", "tracks.b.teams[0]", '트랙 b의 팀 번호 "04-08"가 트랙 a의 "01-05"와 겹칩니다. 한 팀은 한 트랙에만 있어야 합니다.'],
    ]);
  });
});

describe("V3: criteria", () => {
  const tree = (criteria: unknown) => ({ scoring: { criteria } });

  it("reports max_total of weighted trees, also for overrides", () => {
    const over = {
      ...tree([{ key: "a", name: "A", max: 10, weight: 2 }, { key: "g", name: "G", weight: 0.5, children: [{ key: "b", name: "B", max: 20 }, { key: "c", name: "C", max: 10, weight: 3 }] }]),
    };
    expect(only("V3", run(merge(over, { scoring: { overrides: [{ when: {}, criteria: [{ key: "z", name: "Z", max: 7 }] }] } })))).toEqual([
      ["info", "scoring.criteria", "심사 총점의 만점(max_total)은 45점입니다."],
      ["info", "scoring.overrides[0].criteria", "심사 총점의 만점(max_total)은 7점입니다."],
    ]);
  });

  it("refuses duplicate keys anywhere in the tree, weights and max not above 0, leaves without max, and keys formulas cannot read", () => {
    const found = only(
      "V3",
      run(
        tree([
          { key: "a", name: "A", max: 0 },
          { key: "g", name: "G", weight: 0, children: [{ key: "a", name: "A2", max: 5 }, { key: "leaf", name: "L" }] },
          { key: "my-key", name: "M", max: 5 },
        ]),
      ),
    );
    expect(found.map(([severity, path]) => [severity, path])).toEqual([
      ["error", "scoring.criteria[0].max"],
      ["error", "scoring.criteria[1].weight"],
      ["error", "scoring.criteria[1].children[0].key"],
      ["error", "scoring.criteria[1].children[1].max"],
      ["error", "scoring.criteria[2].key"],
    ]);
    expect(found[2]![2]).toBe('기준 key "a"가 겹칩니다. key는 기준 트리 전체에서 하나여야 합니다.');
    expect(found[3]![2]).toBe('기준 "leaf"에는 만점(max)이 있어야 합니다.');
  });
});

describe("V4: formulas", () => {
  it("passes formulas and tie_break over the allowed variables", () => {
    expect(problems({ ...POPULAR, scoring: { formula: "0.85 * judge + 15 * sqrt(min(1, votes / (2 * avg_votes)))", tie_break: ["judge", "crit.x"] } })).toEqual([]);
  });

  it("reports compile errors at the formula's path", () => {
    expect(only("V4", run({ scoring: { formula: "judge +", tie_break: ["judge", "exp(judge)", "crit.y"] } }))).toEqual([
      ["error", "scoring.formula", "8번째 글자 근처: 식이 끝나기 전에 값(숫자, 변수, 함수, 괄호)이 하나 더 와야 합니다."],
      ["error", "scoring.tie_break[1]", expect.stringContaining('알 수 없는 함수 "exp"입니다.')],
      ["error", "scoring.tie_break[2]", expect.stringContaining('"crit.y"는 쓸 수 없는 변수입니다.')],
    ]);
  });

  it("allows popular-vote variables and the popular component only with popular_vote on", () => {
    expect(only("V4", run({ scoring: { formula: "judge + votes" } }))).toEqual([["error", "scoring.formula", '9번째 글자 근처: "votes"는 인기투표 add-on(popular_vote)이 켜져 있을 때만 쓸 수 있습니다.']]);
    expect(only("V4", run({ scoring: { components: { judge: 0.85, popular: 0.15 } } }))).toEqual([
      ["error", "scoring.components.popular", "popular component는 인기투표 add-on(popular_vote)이 켜져 있을 때만 쓸 수 있습니다."],
    ]);
    expect(problems({ ...POPULAR, scoring: { components: { judge: 0.85, popular: 0.15 } } })).toEqual([]);
  });

  it("checks each track and division with the overrides that apply there", () => {
    const over = {
      divisions: { s: { name: "S" }, g: { name: "G" } },
      tracks: { a: { divisions: ["s", "g"] }, b: { name: "B", teams: ["06-10"] } },
      scoring: {
        formula: "crit.x",
        overrides: [{ when: { track: "a", division: "s" }, criteria: [{ key: "y", name: "Y", max: 5 }] }, { when: { track: "b" }, tie_break: ["crit.y"] }],
      },
    };
    expect(only("V4", run(over))).toEqual([
      ["error", "scoring.formula", '1번째 글자 근처: "crit.x"는 쓸 수 없는 변수입니다. "crit.y"을(를) 쓰려고 했나요? (트랙 a · 부문 s에 적용될 때)'],
      ["error", "scoring.overrides[1].tie_break[0]", expect.stringMatching(/"crit\.y"는 쓸 수 없는 변수입니다\..* \(트랙 b에 적용될 때\)$/)],
    ]);
  });

  it("also checks formulas no team reaches, the way build compiles them", () => {
    const shadowed = { scoring: { formula: "judge +", tie_break: ["crit.zzz"], overrides: [{ when: {}, formula: "judge", tie_break: ["judge"] }] } };
    expect(only("V4", run(shadowed))).toEqual([
      ["error", "scoring.formula", "8번째 글자 근처: 식이 끝나기 전에 값(숫자, 변수, 함수, 괄호)이 하나 더 와야 합니다."],
      ["error", "scoring.tie_break[0]", expect.stringContaining('"crit.zzz"는 쓸 수 없는 변수입니다.')],
    ]);
    const unmatched = { divisions: { s: { name: "S" } }, scoring: { overrides: [{ when: { track: "a", division: "s" }, formula: "judge +" }] } };
    expect(only("V4", run(unmatched))).toEqual([["error", "scoring.overrides[0].formula", expect.stringContaining("식이 끝나기 전에")]]);
  });

  it("passes exactly the configs that build", () => {
    const cases: [unknown, boolean][] = [
      [{ scoring: { formula: "judge +", overrides: [{ when: { track: "a" }, formula: "judge" }] } }, false],
      [{ divisions: { s: { name: "S" } }, scoring: { overrides: [{ when: { division: "s" }, tie_break: ["nope("] }] } }, false],
      [{ scoring: { overrides: [{ when: { track: "a" }, criteria: [{ key: "y", name: "Y", max: 5 }], formula: "crit.y" }] } }, true],
    ];
    for (const [over, builds] of cases) {
      const config = resolve(over);
      expect(checkConfig(config, { files: [] }).some((d) => d.severity === "error"), JSON.stringify(over)).toBe(!builds);
      if (builds) expect(() => buildEventJson(config)).not.toThrow();
      else expect(() => buildEventJson(config)).toThrow();
    }
  });
});

describe("V5: prize tables", () => {
  it("passes tables that fit the teams", () => {
    expect(problems({ tracks: { a: { prizes: [{ place: 1, teams: 1 }, { place: 2, teams: 4 }] } } })).toEqual([]);
  });

  it("refuses more prizes than teams in a track without divisions", () => {
    expect(only("V5", run({ tracks: { a: { prizes: [{ place: 1, teams: 2 }, { place: 2, teams: 4 }] } } }))).toEqual([
      ["error", "tracks.a.prizes", "트랙 a의 상금표는 6팀에게 상을 주는데 이 트랙의 팀은 5팀입니다."],
    ]);
  });

  it("only warns when divisions split the track", () => {
    const over = { divisions: { s: { name: "S" }, g: { name: "G" } }, tracks: { a: { divisions: ["s", "g"], prizes: [{ place: 1, teams: 3 }] } } };
    expect(only("V5", run(over))).toEqual([["warning", "tracks.a.prizes", expect.stringContaining("6팀에게 상을 주는데 이 트랙의 팀은 5팀입니다.")]]);
    expect(problems(merge(over, { tracks: { a: { prizes: null } } }))).toEqual([]);
  });

  it("needs division ranking for a per-division table", () => {
    const over = { divisions: { s: { name: "S" } }, tracks: { a: { divisions: ["s"], prizes: { s: [{ place: 1, teams: 1 }] } } }, scoring: { rank_groups: ["track"] } };
    expect(only("V5", run(over))).toEqual([["error", "tracks.a.prizes", "부문별 상금표는 트랙에 부문이 있고 scoring.rank_groups에 division이 있을 때만 쓸 수 있습니다."]]);
  });
});

describe("V6: vote windows", () => {
  const windows = (a: [string, string], b: [string, string]) => ({
    tracks: { a: { vote: { from: a[0], until: a[1] } }, b: { name: "B", teams: ["06-10"], order: 2, vote: { from: b[0], until: b[1] } } },
  });
  const T = (hm: string) => `2027-04-04T${hm}:00+09:00`;

  it("passes windows one after another in order", () => {
    expect(problems({ ...POPULAR, ...windows([T("12:00"), T("12:15")], [T("12:15"), T("12:30")]) })).toEqual([]);
  });

  it("refuses overlapping windows and windows out of order", () => {
    expect(only("V6", run({ ...POPULAR, ...windows([T("12:00"), T("12:20")], [T("12:15"), T("12:30")]) }))).toEqual([
      ["error", "tracks.b.vote", "트랙 b의 투표 창이 트랙 a의 투표 창과 겹칩니다."],
    ]);
    expect(only("V6", run({ ...POPULAR, ...windows([T("13:00"), T("13:15")], [T("12:00"), T("12:15")]) }))).toEqual([
      ["error", "tracks.b.vote", "트랙 b의 투표 창이 order가 앞선 트랙 a보다 먼저 열립니다. 투표 창은 order 순서대로 둡니다."],
    ]);
  });

  it("is skipped while popular_vote is off", () => {
    expect(only("V6", run(windows([T("12:00"), T("12:20")], [T("12:15"), T("12:30")])))).toEqual([]);
  });
});

describe("V7: privacy notice", () => {
  it("needs every part of the notice in an event, and none in a profile", () => {
    const empty = { privacy: { purpose: null, items: null, retention: null, refusal: null, contact: null } };
    expect(only("V7", run(empty)).map(([s, p]) => [s, p])).toEqual([
      ["error", "privacy.purpose"],
      ["error", "privacy.items"],
      ["error", "privacy.retention.days_after_event"],
      ["error", "privacy.refusal"],
      ["error", "privacy.contact"],
    ]);
    expect(only("V7", run({ ...empty, kind: "profile" }))).toEqual([]);
  });

  it("needs every collected key, the login email too, among privacy.items", () => {
    const out = only("V7", run({ privacy: { items: ["성함", "학교"] }, intake: { fields: [{ key: "성함", type: "text", roster: "name" }, { key: "학번", type: "text" }] } }));
    expect(out).toEqual([
      ["error", "privacy.items", expect.stringContaining('질문 "email"로 받는 값이')],
      ["error", "privacy.items", expect.stringContaining('질문 "학번"로 받는 값이')],
    ]);
  });

  it("refuses negative or fractional retention days in the schema", () => {
    expect(schemaErrors({ privacy: { retention: { days_after_event: -1 } } }).map(([id, p]) => [id, p])).toEqual([["SCHEMA", "privacy.retention.days_after_event"]]);
    expect(schemaErrors({ privacy: { retention: { winners_days: 1.5 } } }).map(([id, p]) => [id, p])).toEqual([["SCHEMA", "privacy.retention.winners_days"]]);
  });
});

describe("V22: site images", () => {
  const assets = (value: string, file: string | null = "/nowhere/profile.yaml") => checkConfig(resolve(), { files: [], assets: [{ key: "site.logo", value, file }] });
  it("measures data: images and cannot measure remote ones", () => {
    const b64 = (n: number) => `data:image/png;base64,${"A".repeat(Math.ceil((n * 4) / 3))}`;
    expect(only("V22", assets(b64(1000)))).toEqual([]);
    expect(only("V22", assets(b64(400_000)))).toEqual([["warning", "site.logo", expect.stringContaining("300 KB 이하를 권합니다")]]);
    expect(only("V22", assets(b64(1_200_000)))).toEqual([["error", "site.logo", expect.stringContaining("1 MB를 넘습니다(1200 KB)")]]);
    expect(assets("https://example.com/logo.png").filter((d) => d.id === "V22").map((d) => d.code)).toEqual(["REMOTE_IMAGE"]);
  });
  it("finds local files next to the layer that set them, and refuses what is not an image", () => {
    expect(only("V22", assets("assets/logo.svg"))).toEqual([["error", "site.logo", expect.stringContaining("찾을 수 없습니다: assets/logo.svg")]]);
    expect(only("V22", assets("logo.txt"))).toEqual([["error", "site.logo", expect.stringContaining("이미지 파일이 아닙니다")]]);
    expect(only("V22", assets("assets/logo.svg", null))).toEqual([]);
    expect(only("V22", checkConfig(resolve(), { files: [] }))).toEqual([]);
  });
  it("refuses other schemes and paths outside the file's folder in the schema", () => {
    expect(schemaErrors({ site: { logo: "javascript:alert(1)" } }).map(([id, p]) => [id, p])).toEqual([["SCHEMA", "site.logo"]]);
    expect(schemaErrors({ site: { logo: "../secret.png" } }).map(([id, p]) => [id, p])).toEqual([["SCHEMA", "site.logo"]]);
    expect(schemaErrors({ site: { logo: "http://example.com/a.png" } }).map(([id, p]) => [id, p])).toEqual([["SCHEMA", "site.logo"]]);
  });
});

describe("V8: secrets", () => {
  // Fake secrets for testing config check V8 (secret scan); none is a real credential.
  // Built at runtime so this public source file never holds a full token-shaped literal
  // (GitHub secret scanning and push protection would flag it). Do not replace them with
  // real values or turn them back into single literals.
  const SECRETS = [
    "-----BEGIN RSA " + "PRIVATE KEY-----",
    "token: " + "ghp" + "_" + "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789",
    "pat: " + "github" + "_pat_" + "11ABCDEFG0123456789_abcdefghijklmnop",
    "key: " + "AI" + "za" + "SyA-1234567890abcdefghijklmnopqrstu",
    '{ "private_key": "x" }',
    "private_key: x",
  ];

  it("refuses secret-looking strings in any file, with file and line, without echoing them", () => {
    const files = [
      { path: "/x/events/e/event.yaml", text: `schema: 2\n${SECRETS.slice(0, 3).join("\n")}\n` },
      { path: "/x/profiles/p.yaml", text: SECRETS.slice(3).join("\n") },
    ];
    const found = only("V8", run({}, files));
    expect(found.map(([, path]) => path)).toEqual(["/x/events/e/event.yaml:2", "/x/events/e/event.yaml:3", "/x/events/e/event.yaml:4", "/x/profiles/p.yaml:1", "/x/profiles/p.yaml:2", "/x/profiles/p.yaml:3"]);
    for (const [, , message] of found) {
      expect(message).toMatch(/^비밀로 보이는 값\(.+\)이 있습니다\./);
      for (const secret of ["aBcDeFg", "11ABCDEFG", "SyA-1234"]) expect(message).not.toContain(secret);
    }
  });

  it("also finds other GitHub tokens, Google OAuth client secrets, quoted private_key keys and PGP keys", () => {
    // Fake GitHub tokens and OAuth client secret for the V8 test, assembled at runtime like SECRETS above.
    // Not real credentials; do not replace them with real values or turn them back into literals.
    const fakeGitHub = (kind: string) => "gh" + kind + "_" + "16C7e42F292c6912E7710c838347Ae178B4a";
    const lines = [
      "github: { org: x, token: " + fakeGitHub("o") + " }",
      "app: " + fakeGitHub("s"),
      "user: " + fakeGitHub("u"),
      "refresh: " + fakeGitHub("r"),
      "oauth: { client_secret: " + "GOC" + "SPX-" + "abcdefghijklmnopqrstuvwx12 }",
      `repo: { 'private_key': "abc" }`,
      "-----BEGIN PGP PRIVATE KEY BLOCK-----",
    ];
    const found = only("V8", run({}, [{ path: "/x/e.yaml", text: lines.join("\n") }]));
    expect(found.map(([, path]) => path)).toEqual(lines.map((_, i) => `/x/e.yaml:${i + 1}`));
    for (const [, , message] of found) expect(message).not.toContain("16C7e42F");
  });

  it("leaves ordinary text alone", () => {
    // Bare prefixes and look-alikes only: V8 must not flag them, and they are not secrets.
    const text = "note: ghp_ and gho_ tokens never go here\nemail: AIza@example.com\nGOCSPX- is the prefix\nmy_private_key_count: 1\n-----BEGIN PUBLIC KEY-----\n";
    expect(only("V8", run({}, [{ path: "a.yaml", text }]))).toEqual([]);
  });
});

describe("V10: GitHub identity", () => {
  it("warns when github_ops is on but GitHub ids are optional", () => {
    const over = { github: { org: "o" }, addons: { github_ops: { enabled: true } } };
    expect(only("V10", run(over))).toEqual([["warning", "intake.identity.github.required", expect.stringContaining("GitHub 아이디를 필수로 받지 않습니다")]]);
    expect(problems(merge(over, { intake: { identity: { github: { required: true } } } }))).toEqual([]);
  });
});

describe("V11: questions", () => {
  it("refuses duplicate keys, duplicate roster roles and a missing name role", () => {
    const fields = [
      { key: "성함", type: "text", roster: "name" },
      { key: "성함", type: "text" },
      { key: "팀", type: "textarea", roster: "team_hint" },
      { key: "팀원", type: "textarea", roster: "team_hint" },
    ];
    expect(only("V11", run({ intake: { fields } }))).toEqual([
      ["error", "intake.fields[1].key", '질문 key "성함"가 intake.fields[0]와 겹칩니다. key는 시트의 열 이름이라 하나여야 합니다.'],
      ["error", "intake.fields[3].roster", "명단 역할 team_hint를 intake.fields[2]가 이미 맡고 있습니다."],
    ]);
    expect(only("V11", run({ intake: { fields: [{ key: "q", type: "text" }] } }))).toEqual([["error", "intake.fields", "이름을 받는 질문이 없습니다. 질문 하나에 roster: name을 적어 주세요."]]);
  });
});

describe("V12: locked keys", () => {
  it("refuses a layer that changes a locked key, read from the raw files", () => {
    const files = [
      { path: "/x/events/e/event.yaml", text: "schema: 2\nkind: event\nintake:\n  identity: { google_login: optional }\n" },
      { path: "/x/profiles/p.yaml", text: "schema: 2\nkind: profile\nintake: { identity: { google_login: required } }\nreviewers: { permission: push }\n" },
    ];
    expect(only("V12", run({}, files)).map(([severity, path]) => [severity, path])).toEqual([
      ["error", "intake.identity.google_login"],
      ["error", "reviewers.permission"],
    ]);
  });

  it("also checks the merged values, for a config built in memory, and reports a key once", () => {
    const changed = { intake: { identity: { google_login: "optional", one_per_account: false } }, reviewers: { permission: "admin" } };
    const found = only("V12", run(changed));
    expect(found.map(([, path]) => path)).toEqual(["intake.identity.google_login", "intake.identity.one_per_account", "reviewers.permission"]);
    expect(found[0]![2]).toContain('병합된 설정에서 "optional"로 바꾸려고 했습니다.');
    const file = { path: "/x/events/e/event.yaml", text: "schema: 2\nkind: event\nintake:\n  identity: { google_login: optional }\n" };
    expect(only("V12", run({ intake: { identity: { google_login: "optional" } } }, [file])).map(([, path, message]) => [path, message.includes("event.yaml")])).toEqual([
      ["intake.identity.google_login", true],
    ]);
  });
});

describe("V14: modules and add-ons", () => {
  it("passes available add-ons with what they need and valid options", () => {
    expect(problems({ github: { org: "o" }, intake: { identity: { github: { required: true } } }, addons: { popular_vote: { enabled: true, votes_per_voter: 2 }, github_ops: { enabled: true }, checkin: {} } })).toEqual([]);
  });

  it("refuses unknown add-ons, planned ones switched on, missing modules or config and bad options", () => {
    const found = only(
      "V14",
      run({ modules: { judge: false }, addons: { fancy: { enabled: true }, peer_vote: { enabled: true }, popular_vote: { enabled: true, votes_per_voter: 0 }, github_ops: { enabled: true } } }),
    );
    expect(found).toEqual([
      ["error", "addons.fancy", expect.stringMatching(/^알 수 없는 add-on입니다: fancy\. 있는 add-on: popular_vote, team_finder, /)],
      ["error", "addons.peer_vote", "팀 상호 투표(peer_vote)는 아직 준비 중이라 켤 수 없습니다."],
      ["error", "addons.peer_vote", "팀 상호 투표(peer_vote)를 켜려면 module judge이 켜져 있어야 합니다."],
      ["error", "addons.popular_vote.votes_per_voter", expect.stringMatching(/^인기투표 옵션: /)],
      ["error", "addons.popular_vote", "인기투표(popular_vote)를 켜려면 module judge이 켜져 있어야 합니다."],
      ["error", "addons.github_ops", "GitHub org 운영(github_ops)를 켜려면 github 설정이 있어야 합니다."],
    ]);
    expect(only("V14", run({ addons: { team_finder: { enabled: false, colour: "red" } } }))).toEqual([["error", "addons.team_finder", expect.stringContaining('팀원 모집 게시판 옵션: 인식할 수 없는 키: "colour"')]]);
    expect(only("V14", run({ addons: { integrity_check: { enabled: true } } }))).toEqual([["error", "addons.integrity_check", "커밋 이력 점검(integrity_check)를 켜려면 add-on github_ops이 켜져 있어야 합니다."]]);
  });
});

describe("V15: references", () => {
  it("passes defined divisions, question fields, email fields, hosted_domain and every team rule", () => {
    const over = {
      divisions: {
        s: { name: "S", when: { all: [{ field: "성함", exists: true }, { field: "email_domain", domain_in: ["example.ac.kr"] }, { not: { field: "email", exists: false } }, { field: "hosted_domain", eq: "example.ac.kr" }] } },
        r: { name: "R", team_rule: { ratio: 0.5 } },
        k: { name: "K", team_rule: { at_least: 2 } },
        n: { name: "N", team_rule: "no_member" },
      },
      tracks: { a: { divisions: ["s", "n", "k", "r"], division_as_of: "submission", prizes: { s: [{ place: 1, teams: 1 }] } } },
      intake: { eligibility: [{ when: { field: "성함", exists: true }, message: "이름을 적어 주세요" }] },
      scoring: { overrides: [{ when: { track: "a", division: "s" }, precision: 1 }] },
    };
    expect(problems(over)).toEqual([]);
  });

  it("refuses undefined divisions and tracks, unknown fields and unknown proofs", () => {
    const over = {
      divisions: { s: { name: "S", when: { any: [{ field: "학번", eq: "1" }, { not: { field: "verified.재학", exists: true } }] } } },
      tracks: { a: { divisions: ["s", "ghost"], prizes: { s: [], other: [] } } },
      intake: { eligibility: [{ when: { field: "재학", eq: "재학" }, message: "m" }] },
      scoring: { overrides: [{ when: { track: "b", division: "x" }, precision: 1 }] },
    };
    expect(only("V15", run(over)).map(([, path, message]) => [path, message.split(":")[0]])).toEqual([
      ["tracks.a.divisions[1]", '트랙 a가 여는 부문 "ghost"가 divisions에 없습니다.'],
      ["tracks.a.prizes.other", '상금표의 부문 "other"는 트랙 a에서 열리지 않습니다.'],
      ["scoring.overrides[0].when.track", '덮어쓰기가 가리키는 트랙 "b"이 tracks에 없습니다.'],
      ["scoring.overrides[0].when.division", '덮어쓰기가 가리키는 부문 "x"이 divisions에 없습니다.'],
      ["divisions.s.when.any[0].field", '조건이 읽는 질문 "학번"가 intake.fields에 없습니다. 질문 key나 email, email_domain, hosted_domain을 적어 주세요.'],
      ["divisions.s.when.any[1].not.field", '조건이 읽는 증빙 "재학"가 intake.proofs에 없습니다. 질문 key나 email, email_domain, hosted_domain을 적어 주세요.'],
      ["intake.eligibility[0].when.field", '조건이 읽는 질문 "재학"가 intake.fields에 없습니다. 질문 key나 email, email_domain, hosted_domain을 적어 주세요.'],
    ]);
  });

  it("refuses team rules and conditions of the wrong shape or over the limits as SCHEMA errors", () => {
    const deep = Array.from({ length: 17 }).reduce<object>((c) => ({ not: c }), { field: "성함", exists: true });
    const over = {
      divisions: {
        a: { name: "A", team_rule: { at_least: 0 } },
        b: { name: "B", team_rule: { ratio: 0.1234567 } },
        c: { name: "C", team_rule: "everyone" },
        d: { name: "D", when: deep },
        e: { name: "E", when: { field: "성함", in: Array.from({ length: 201 }, (_, i) => i) } },
      },
    };
    expect(schemaErrors(over).map(([id, path]) => `${id} ${path}`)).toEqual([
      "SCHEMA divisions.a.team_rule.at_least",
      "SCHEMA divisions.b.team_rule.ratio",
      "SCHEMA divisions.c.team_rule",
      "SCHEMA divisions.d.when.not.not.not.not.not.not.not.not.not.not.not.not.not.not.not.not.not",
      "SCHEMA divisions.e.when.in",
    ]);
  });
  it("warns about an override that matches no track × division", () => {
    const over = { divisions: { s: { name: "S" }, g: { name: "G" } }, tracks: { a: { divisions: ["g"] } }, scoring: { overrides: [{ when: { division: "s" }, precision: 1 }, { when: { track: "a", division: "g" }, precision: 0 }] } };
    expect(only("V15", run(over))).toEqual([["warning", "scoring.overrides[0].when", expect.stringContaining("어느 팀에도 쓰이지 않습니다")]]);
  });

});

describe("V16: team rules and divisions", () => {
  const field = (key: string, type: string, extra = {}) => ({ key, type, ...extra });

  it("refuses pick on a question that is not single, number or date, and warns about at_least over the team size", () => {
    const over = {
      intake: { fields: [{ key: "성함", type: "text", roster: "name" }, field("학년", "single", { options: ["1", "2"] }), field("메모", "textarea")] },
      divisions: {
        a: { name: "A", team_rule: { pick: { by: "학년", order: "max" } } },
        b: { name: "B", team_rule: { pick: { by: "메모", order: "max" } } },
        c: { name: "C", team_rule: { pick: { by: "없음", order: "min" } } },
        d: { name: "D", team_rule: { at_least: 11 } },
      },
    };
    expect(only("V16", run(over))).toEqual([
      ["error", "divisions.b.team_rule", '팀 정량자가 올바르지 않습니다: pick.by "메모"는 single, number, date 형식의 질문이어야 합니다.'],
      ["error", "divisions.c.team_rule", '팀 정량자가 올바르지 않습니다: pick.by "없음"는 single, number, date 형식의 질문이어야 합니다.'],
      ["warning", "divisions.d.team_rule", "팀원이 최대 10명이라 11명 이상은 만족할 수 없습니다."],
    ]);
  });

  it("warns when the last division of a track does not take every team", () => {
    const tracks = (divisions: string[], unit = "team") => ({ tracks: { a: { divisions, division_as_of: "application", unit } } });
    const divisions = {
      s: { name: "S", when: { field: "성함", exists: true } },
      open: { name: "O", when: { all: [] } },
      lead: { name: "L", team_rule: "leader" },
      few: { name: "F", team_rule: { at_most: 9 } },
      all: { name: "A", team_rule: { at_most: 10 } },
      one: { name: "1", team_rule: { at_least: 1 } },
    };
    const warned = (list: string[], unit?: string) => only("V16", run({ divisions, ...tracks(list, unit) })).length > 0;
    expect(warned(["s"])).toBe(true);
    expect(warned(["s", "open"])).toBe(false);
    expect(warned(["lead"])).toBe(true);
    expect(warned(["few"])).toBe(true);
    expect(warned(["all"])).toBe(false);
    expect(warned(["one"])).toBe(false);
    expect(warned(["lead"], "individual")).toBe(false);
  });

  it("reads each track's team_size, and an individual track's team is one person (design doc 10.2, D57)", () => {
    const divisions = { big: { name: "B", team_rule: { at_least: 5 } }, all: { name: "A", team_rule: { at_most: 4 } } };
    const track = (extra: object) => ({ divisions: ["big", "all"], division_as_of: "application", ...extra });
    // at_least 5 against a track of at most 4, and at_most 4 now takes every team of that track.
    expect(only("V16", run({ divisions, tracks: { a: track({ team_size: { min: 2, max: 4 } }) } }))).toEqual([
      ["warning", "divisions.big.team_rule", "팀원이 최대 4명이라 5명 이상은 만족할 수 없습니다."],
    ]);
    expect(only("V16", run({ divisions, tracks: { a: track({}) } }))).toEqual([["warning", "tracks.a.divisions", expect.stringContaining("어느 부문에도")]]);

    const solo = (team_size?: object) => run({ divisions: { o: { name: "O" } }, tracks: { a: { unit: "individual", divisions: ["o"], division_as_of: "application", ...(team_size ? { team_size } : {}) } } });
    expect(only("V16", solo({ min: 1, max: 3 }))).toEqual([
      ["error", "tracks.a.team_size", "개인 단위 트랙의 팀 인원은 1명입니다. team_size를 지우거나 { min: 1, max: 1 }로 적어 주세요."],
    ]);
    expect(only("V16", solo({ min: 2, max: 2 }))).toEqual([["error", "tracks.a.team_size", expect.stringContaining("1명입니다")]]);
    expect(only("V16", solo({ min: 1, max: 1 }))).toEqual([]);
    expect(only("V16", solo())).toEqual([]);
    expect(schemaErrors({ tracks: { a: { team_size: { min: 1, max: 51 } } } }).map(([id, path]) => `${id} ${path}`)).toEqual(["SCHEMA tracks.a.team_size.max"]);
  });

  it("notes a track that fixes divisions at team_lock without a team lock time", () => {
    const over = { divisions: { g: { name: "G" } }, tracks: { a: { divisions: ["g"] } } };
    expect(only("V16", run(over))).toEqual([["info", "tracks.a.division_as_of", "팀 잠금 시각이 없어 운영진이 팀을 잠글 때 부문을 고정합니다."]]);
  });
});

describe("V21: unique identifiers", () => {
  it("refuses resident registration numbers by word, key or mask, and warns about other identifiers", () => {
    const q = (key: string, extra = {}) => ({ key, type: "text", ...extra });
    const over = {
      intake: {
        fields: [
          { key: "성함", type: "text", roster: "name" },
          q("주민 등록 번호"),
          q("user_rrn"),
          q("생년월일", { placeholder: "900101-1******" }),
          q("신분증", { label: "Jumin no." }),
          q("여권", { label: "여권 번호" }),
          q("학번", { placeholder: "20231234" }),
        ],
      },
    };
    expect(only("V21", run(over)).map(([severity, path]) => [severity, path])).toEqual([
      ["error", "intake.fields[1]"],
      ["error", "intake.fields[2]"],
      ["error", "intake.fields[3]"],
      ["error", "intake.fields[4]"],
      ["warning", "intake.fields[5]"],
    ]);
    expect(only("V21", run(over))[0]![2]).toMatch(/^주민등록번호를 받는 것으로 보이는 질문입니다\(질문 "주민 등록 번호"\)\. 법령 근거 없이/);
  });
});

describe("V23: the public event.json", () => {
  it("refuses email and secret shapes anywhere in event.json except the public contact, without echoing them", () => {
    const token = `ghp_${"a".repeat(30)}`;
    const over = {
      site: { tagline: "문의: someone@example.com", contact: { email: "staff@example.com" } },
      privacy: { contact: "개인정보 문의 privacy@example.com" },
      intake: { eligibility: [{ when: { field: "email", in: ["kim@example.com"] }, message: token }] },
      tracks: { a: { prizes: { "x@example.com": [{ place: 1, teams: 1 }] } } },
    };
    const v23 = only("V23", run(over));
    expect(v23.map(([severity, path]) => [severity, path])).toEqual([
      ["error", "event.json:site.tagline"],
      ["error", "event.json:tracks.a.prizes.x@example.com"],
      ["error", "event.json:intake.eligibility[0].when.in[0]"],
      ["error", "event.json:intake.eligibility[0].message"],
    ]);
    expect(v23[3]![2]).toBe("공개 파일(event.json)에 비밀 모양 문자열이 있습니다(intake.eligibility[0].message). 공개 문의처는 site.contact나 privacy.contact에만 적어 주세요.");
    expect(JSON.stringify(v23)).not.toMatch(/someone@|kim@|ghp_a/);
  });
});

describe("V24: regular expressions", () => {
  it("refuses matches anywhere in a condition and pattern or regex on a question, saying what replaces them", () => {
    const over = {
      divisions: { s: { name: "S", when: { not: { field: "성함", matches: "^김" } } } },
      intake: {
        eligibility: [{ when: { all: [{ field: "성함", matches: "^(\\w+\\s?)*$" }] }, message: "m" }],
        fields: [{ key: "학번", type: "text", pattern: "^\\d{8}$" }, { key: "메모", type: "text", regex: "." }, { key: "성함", type: "text", format: "alnum" }],
      },
    };
    const v24 = only("V24", run(over));
    expect(v24.map(([severity, path]) => [severity, path])).toEqual([
      ["error", "divisions.s.when.not.matches"],
      ["error", "intake.eligibility[0].when.all[0].matches"],
      ["error", "intake.fields[0].pattern"],
      ["error", "intake.fields[1].regex"],
    ]);
    expect(v24[0]![2]).toMatch(/^정규식 조건\(matches\)은 v0\.5에서 없앴습니다\. 형식 검사는 질문의 format/);
  });

  it("allows format on text questions only", () => {
    expect(schemaErrors({ intake: { fields: [{ key: "점수", type: "number", format: "digits" }] } })).toEqual([["SCHEMA", "intake.fields[0].format", "format은 text 질문에만 씁니다."]]);
  });
});
