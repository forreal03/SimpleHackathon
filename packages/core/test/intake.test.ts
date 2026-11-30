import { describe, expect, it } from "vitest";
import { checkApplicantEligibility, checkFormat } from "../src/runtime/intake.js";
import type { Answer, Person } from "../src/runtime/types.js";

const person = (answers: Record<string, Answer> = {}, email = "kim@example.ac.kr"): Person => ({ email, answers });

describe("checkApplicantEligibility", () => {
  const rules = [
    { when: { field: "재학 상태", eq: "재학" }, message: "휴학생은 신청할 수 없습니다" },
    { when: { field: "email", domain_in: ["example.ac.kr"] }, message: "학교 메일로 신청해 주세요" },
    { when: { field: "나이", gte: 19 }, message: "만 19세 이상만 신청할 수 있습니다" },
  ];

  it("returns the messages and indexes of every failed rule in order", () => {
    expect(checkApplicantEligibility(rules, person({ "재학 상태": "휴학", 나이: 18 }, "kim@freemail.example"))).toEqual({
      ok: false,
      messages: ["휴학생은 신청할 수 없습니다", "학교 메일로 신청해 주세요", "만 19세 이상만 신청할 수 있습니다"],
      failed: [0, 1, 2],
    });
    expect(checkApplicantEligibility(rules, person({ "재학 상태": "재학", 나이: 18 }, "kim@cs.example.ac.kr"))).toEqual({ ok: false, messages: ["만 19세 이상만 신청할 수 있습니다"], failed: [2] });
    expect(checkApplicantEligibility(rules, person({ "재학 상태": "재학", 나이: 20 }))).toEqual({ ok: true, messages: [], failed: [] });
    expect(checkApplicantEligibility([], person())).toEqual({ ok: true, messages: [], failed: [] });
  });

  it("passes Localized messages through as they are", () => {
    const localized = [{ when: { field: "x", exists: true }, message: { ko: "답해 주세요", en: "Please answer" } }];
    expect(checkApplicantEligibility(localized, person()).messages).toEqual([{ ko: "답해 주세요", en: "Please answer" }]);
  });
});

describe("checkFormat", () => {
  const cases: [Parameters<typeof checkFormat>[0], string[], string[]][] = [
    ["digits", ["0", "20231234"], ["", "2023-1234", "１２", " 1", "1e3"]],
    ["alnum", ["abc123", "A"], ["", "ab_c", "한글", "a b"]],
    [
      "email",
      ["kim@example.com", "a.b+tag@cs.example.ac.kr", "x_y%z-1@a-b.example"],
      ["", "kim", "kim@", "@example.com", "a@@example.com", ".kim@example.com", "kim.@example.com", "k..im@example.com", "kim@example", "kim@-example.com", "kim@example.c", "kim@example.c0m", "김@example.com", `${"a".repeat(65)}@example.com`, `a@${"b".repeat(64)}.com`], // brand-scan: allow (malformed on purpose)
    ],
    [
      "url",
      ["https://example.com", "http://example.com:8080/a?b=c#d", "https://a.example.com/path/to?x=1", "https://localhost"],
      ["", "ftp://example.com", "HTTPS://example.com", "https://", "https://exa mple.com", "https://example.com/a b", "https://example.com:123456", "https://example.com:", "https://-example.com", "https://example.com:80:80", "https://example.com/한글", `https://example.com/${"a".repeat(2030)}`],
    ],
    ["github_login", ["octocat", "a", "my-name-1", "a".repeat(39)], ["", "-name", "name-", "na--me", "na_me", "a".repeat(40)]],
  ];

  for (const [preset, good, bad] of cases) {
    it(`${preset}: accepts and refuses by character`, () => {
      for (const v of good) expect(checkFormat(preset, v), v).toBe(true);
      for (const v of bad) expect(checkFormat(preset, v), v).toBe(false);
    });
  }

  it("throws on an unknown preset", () => {
    expect(() => checkFormat("regex" as "digits", "1")).toThrow("E_INPUT");
  });
});
