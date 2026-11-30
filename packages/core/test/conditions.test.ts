import { describe, expect, it } from "vitest";
import { evaluateCondition, guardCondition } from "../src/runtime/conditions.js";
import { EngineError } from "../src/runtime/errors.js";
import type { Answer, Cond, Person } from "../src/runtime/types.js";

const person = (answers: Record<string, Answer> = {}, email = "kim@example.ac.kr", extra: Partial<Person> = {}): Person => ({ email, answers, ...extra });
const ok = (cond: Cond, p: Person) => evaluateCondition(cond, p).ok;
const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof EngineError ? `${e.code} ${e.detail[0]}` : String(e);
  }
  return "no error";
};

describe("evaluateCondition: operators", () => {
  const p = person({ 신분: "대학생", 학년: "3", 나이: 23, 생일: "2004-05-01", 학번: "20231234", 메모: "", 동의: false, 재학: true });

  it("eq and ne compare the text of the values", () => {
    expect(ok({ field: "신분", eq: "대학생" }, p)).toBe(true);
    expect(ok({ field: "신분", eq: "대학원생" }, p)).toBe(false);
    expect(ok({ field: "학년", eq: 3 }, p)).toBe(true);
    expect(ok({ field: "신분", ne: "대학원생" }, p)).toBe(true);
    expect(ok({ field: "신분", ne: "대학생" }, p)).toBe(false);
  });

  it("compares boolean answers and values, and false is an answer", () => {
    expect(ok({ field: "재학", eq: true }, p)).toBe(true);
    expect(ok({ field: "동의", eq: false }, p)).toBe(true);
    expect(ok({ field: "동의", eq: true }, p)).toBe(false);
    expect(ok({ field: "동의", exists: true }, p)).toBe(true);
    expect(ok({ field: "재학", in: [true] }, p)).toBe(true);
  });

  it("in and nin check list membership", () => {
    expect(ok({ field: "신분", in: ["대학생", "대학원생"] }, p)).toBe(true);
    expect(ok({ field: "신분", in: ["직장인"] }, p)).toBe(false);
    expect(ok({ field: "신분", nin: ["직장인"] }, p)).toBe(true);
    expect(ok({ field: "신분", nin: ["대학생"] }, p)).toBe(false);
  });

  it("gt, gte, lt and lte compare numbers, numeric text and YYYY-MM-DD dates", () => {
    expect(ok({ field: "나이", gt: 22 }, p)).toBe(true);
    expect(ok({ field: "나이", gt: 23 }, p)).toBe(false);
    expect(ok({ field: "나이", gte: 23 }, p)).toBe(true);
    expect(ok({ field: "나이", lt: 23 }, p)).toBe(false);
    expect(ok({ field: "나이", lte: 23 }, p)).toBe(true);
    expect(ok({ field: "학년", gte: 2 }, p)).toBe(true);
    expect(ok({ field: "생일", lt: "2005-01-01" }, p)).toBe(true);
    expect(ok({ field: "생일", gte: "2004-05-02" }, p)).toBe(false);
    // Dates only compare with dates, numbers only with numbers.
    expect(ok({ field: "생일", gt: 2000 }, p)).toBe(false);
    expect(ok({ field: "나이", gt: "2000-01-01" }, p)).toBe(false);
    expect(ok({ field: "신분", gt: 0 }, p)).toBe(false);
    expect(ok({ field: "재학", gt: 0 }, p)).toBe(false);
  });

  it("exists is true for a non-empty answer", () => {
    expect(ok({ field: "신분", exists: true }, p)).toBe(true);
    expect(ok({ field: "메모", exists: true }, p)).toBe(false);
    expect(ok({ field: "없는 질문", exists: false }, p)).toBe(true);
    expect(ok({ field: "없는 질문", exists: true }, p)).toBe(false);
    expect(ok({ field: "목록", exists: true }, person({ 목록: [] }))).toBe(false);
  });

  it("domain_in matches a domain and the domains under it, ignoring case", () => {
    expect(ok({ field: "email", domain_in: ["example.ac.kr", "freemail.example"] }, p)).toBe(true);
    expect(ok({ field: "email", domain_in: ["freemail.example"] }, p)).toBe(false);
    expect(ok({ field: "email", domain_in: ["example.com"] }, person({}, "Lee@Example.COM"))).toBe(true);
    expect(ok({ field: "email", domain_in: ["example.ac.kr"] }, person({}, "kim@cs.example.ac.kr"))).toBe(true);
    expect(ok({ field: "email", domain_in: ["EXAMPLE.ac.kr"] }, person({}, "kim@CS.Example.ac.kr"))).toBe(true);
    // A label boundary is needed: badexample.ac.kr is not under example.ac.kr.
    expect(ok({ field: "email", domain_in: ["example.ac.kr"] }, person({}, "kim@badexample.ac.kr"))).toBe(false); // brand-scan: allow (label boundary)
    expect(ok({ field: "email", domain_in: ["cs.example.ac.kr"] }, p)).toBe(false);
    expect(ok({ field: "학교", domain_in: ["example.ac.kr"] }, person({ 학교: "www.example.ac.kr" }))).toBe(true);
  });

  it("gives email and email_domain from the verified email, not from answers", () => {
    const spoofed = person({ email: "admin@example.com", email_domain: "example.com" }, "kim@freemail.example");
    expect(ok({ field: "email", eq: "kim@freemail.example" }, spoofed)).toBe(true);
    expect(ok({ field: "email_domain", eq: "freemail.example" }, spoofed)).toBe(true);
    expect(ok({ field: "email_domain", in: ["example.com"] }, spoofed)).toBe(false);
    expect(ok({ field: "email_domain", domain_in: ["FREEMAIL.example"] }, spoofed)).toBe(true);
  });

  it("reads hosted_domain from the ID token in lower case, with no answer when absent", () => {
    const hd = person({ hosted_domain: "example.com" }, "kim@example.ac.kr", { hosted_domain: "Example.AC.kr" });
    expect(ok({ field: "hosted_domain", eq: "example.ac.KR" }, hd)).toBe(true);
    expect(ok({ field: "hosted_domain", in: ["example.com"] }, hd)).toBe(false);
    expect(ok({ field: "hosted_domain", exists: false }, person({ hosted_domain: "example.com" }))).toBe(true);
    expect(ok({ field: "hosted_domain", exists: false }, person({}, "a@example.com", { hosted_domain: null }))).toBe(true);
  });

  it("reads verified.<key> as true only when staff checked that proof", () => {
    const checked = person({ "verified.enrollment": true }, "kim@example.ac.kr", { verified: { enrollment: true, other: false } });
    expect(ok({ field: "verified.enrollment", eq: true }, checked)).toBe(true);
    expect(ok({ field: "verified.other", exists: false }, checked)).toBe(true);
    expect(ok({ field: "verified.missing", exists: true }, checked)).toBe(false);
    expect(ok({ field: "verified.enrollment", exists: true }, person({ "verified.enrollment": true }))).toBe(false);
    expect(ok({ field: "verified.constructor", exists: true }, checked)).toBe(false);
  });

  it("fails every check on a missing answer except ne, nin and exists: false", () => {
    const empty = person();
    for (const cond of [{ eq: "x" }, { in: ["x"] }, { gt: 1 }, { lte: "2000-01-01" }, { domain_in: ["x"] }, { exists: true }]) {
      expect(ok({ field: "q", ...cond } as Cond, empty)).toBe(false);
    }
    expect(ok({ field: "q", ne: "x" }, empty)).toBe(true);
    expect(ok({ field: "q", nin: ["x"] }, empty)).toBe(true);
  });

  it("treats blank text, null and arrays of blank text as no answer for every operator", () => {
    const blanks: Answer[] = ["", "  ", null, [], ["", " "]];
    for (const blank of blanks) {
      const p = person({ q: blank });
      const label = JSON.stringify(blank);
      for (const cond of [{ eq: "" }, { eq: "  " }, { in: ["", "x"] }, { domain_in: ["x"] }, { gte: 0 }, { exists: true }]) {
        expect(ok({ field: "q", ...cond } as Cond, p), `${label} ${JSON.stringify(cond)}`).toBe(false);
      }
      for (const cond of [{ ne: "" }, { nin: [""] }, { exists: false }]) {
        expect(ok({ field: "q", ...cond } as Cond, p), `${label} ${JSON.stringify(cond)}`).toBe(true);
      }
    }
  });

  it("compares text with email_domain in lower case, as it reads the domain", () => {
    const p = person({}, "kim@Example.ac.kr");
    expect(ok({ field: "email_domain", eq: "Example.AC.kr" }, p)).toBe(true);
    expect(ok({ field: "email_domain", in: ["freemail.example", "EXAMPLE.AC.KR"] }, p)).toBe(true);
    expect(ok({ field: "email_domain", ne: "EXAMPLE.ac.kr" }, p)).toBe(false);
    expect(ok({ field: "email_domain", nin: ["Example.ac.kr"] }, p)).toBe(false);
  });

  it("never reads answers through the prototype chain", () => {
    expect(ok({ field: "constructor", exists: true }, person())).toBe(false);
    expect(ok({ field: "toString", exists: true }, person())).toBe(false);
  });
});

describe("evaluateCondition: multi answers", () => {
  const p = person({ 소속: ["동아리 A", "동아리 C"] });

  it("eq and in pass when any element matches, nin and ne when none does", () => {
    expect(ok({ field: "소속", eq: "동아리 C" }, p)).toBe(true);
    expect(ok({ field: "소속", in: ["동아리 B", "동아리 A"] }, p)).toBe(true);
    expect(ok({ field: "소속", in: ["동아리 B"] }, p)).toBe(false);
    expect(ok({ field: "소속", nin: ["동아리 B"] }, p)).toBe(true);
    expect(ok({ field: "소속", nin: ["동아리 B", "동아리 C"] }, p)).toBe(false);
    expect(ok({ field: "소속", ne: "동아리 A" }, p)).toBe(false);
  });

  it("compares sizes and domains element by element, any one passing", () => {
    const scores = person({ 점수: ["3", "8"], 메일: ["a@freemail.example", "b@Example.ac.kr"] });
    expect(ok({ field: "점수", gt: 5 }, scores)).toBe(true);
    expect(ok({ field: "점수", gt: 8 }, scores)).toBe(false);
    expect(ok({ field: "점수", lte: 3 }, scores)).toBe(true);
    expect(ok({ field: "점수", lt: 3 }, scores)).toBe(false);
    expect(ok({ field: "메일", domain_in: ["example.ac.kr"] }, scores)).toBe(true);
    expect(ok({ field: "메일", domain_in: ["othermail.example"] }, scores)).toBe(false);
  });

  it("leaves blank elements out, so an array of blanks is no answer", () => {
    const p = person({ 소속: ["", "동아리 A"], 빈: [] });
    expect(ok({ field: "소속", eq: "" }, p)).toBe(false);
    expect(ok({ field: "소속", eq: "동아리 A" }, p)).toBe(true);
    expect(ok({ field: "빈", exists: false }, p)).toBe(true);
  });
});

describe("evaluateCondition: all, any, not", () => {
  const p = person({ 신분: "대학생", 재학: "휴학" });

  it("treats {} as true, all of [] as true and any of [] as false", () => {
    expect(evaluateCondition({}, p)).toEqual({ ok: true, failed: [] });
    expect(ok({ all: [] }, p)).toBe(true);
    expect(evaluateCondition({ any: [] }, p)).toEqual({ ok: false, failed: [{ path: "", field: null, op: "any" }] });
  });

  it("reports every failing check of an all with its path", () => {
    const r = evaluateCondition({ all: [{ field: "신분", eq: "대학원생" }, { field: "신분", exists: true }, { field: "재학", eq: "재학" }] }, p);
    expect(r).toEqual({
      ok: false,
      failed: [
        { path: "all[0]", field: "신분", op: "eq" },
        { path: "all[2]", field: "재학", op: "eq" },
      ],
    });
  });

  it("reports a failing any as a whole, then why each option failed", () => {
    const r = evaluateCondition({ all: [{ any: [{ field: "신분", eq: "직장인" }, { not: { field: "재학", eq: "휴학" } }] }] }, p);
    expect(r).toEqual({
      ok: false,
      failed: [
        { path: "all[0]", field: null, op: "any" },
        { path: "all[0].any[0]", field: "신분", op: "eq" },
        { path: "all[0].any[1]", field: null, op: "not" },
      ],
    });
  });

  it("passes not when the inner condition fails, and nests freely", () => {
    expect(ok({ not: { field: "재학", eq: "재학" } }, p)).toBe(true);
    expect(ok({ not: { not: { field: "신분", eq: "대학생" } } }, p)).toBe(true);
    expect(ok({ any: [{ all: [{ field: "신분", eq: "대학생" }, { not: { field: "재학", eq: "휴학" } }] }, { field: "신분", eq: "대학원생" }] }, p)).toBe(false);
  });

  it("never puts an answer in the failures", () => {
    const secret = person({ 신분: "비밀 신분 값" }, "secret.person@corp.example");
    const text = JSON.stringify(evaluateCondition({ all: [{ field: "신분", eq: "대학생" }, { field: "email", domain_in: ["example.com"] }] }, secret));
    for (const value of ["비밀", "secret", "corp.example"]) expect(text).not.toContain(value);
  });
});

describe("guardCondition", () => {
  const p = person();

  it("throws E_COND_MALFORMED on a wrong shape instead of guessing, with the path", () => {
    expect(code(() => evaluateCondition({ field: "a", eq: 1, ne: 2 } as Cond, p))).toBe("E_COND_MALFORMED $");
    expect(code(() => evaluateCondition({ field: "a" } as Cond, p))).toBe("E_COND_MALFORMED $");
    expect(code(() => evaluateCondition({ all: [{ size: 3 }] } as unknown as Cond, p))).toBe("E_COND_MALFORMED all[0]");
    expect(code(() => evaluateCondition({ all: [], any: [] } as unknown as Cond, p))).toBe("E_COND_MALFORMED $");
    expect(code(() => evaluateCondition({ any: {} } as unknown as Cond, p))).toBe("E_COND_MALFORMED $");
    expect(code(() => evaluateCondition({ field: "a", in: [] } as Cond, p))).toBe("E_COND_MALFORMED $");
    expect(code(() => evaluateCondition({ field: "a", gt: "어제" } as Cond, p))).toBe("E_COND_MALFORMED $");
    expect(code(() => evaluateCondition({ field: "a", exists: "yes" } as unknown as Cond, p))).toBe("E_COND_MALFORMED $");
    expect(code(() => evaluateCondition(null as unknown as Cond, p))).toBe("E_COND_MALFORMED $");
  });

  it("treats matches as an unknown operator, wherever it is", () => {
    expect(code(() => evaluateCondition({ not: { field: "학번", matches: "^\\d{8}$" } } as unknown as Cond, p))).toBe("E_COND_MALFORMED not");
    expect(code(() => guardCondition({ any: [{}, { field: "x", matches: "a" }] }))).toBe("E_COND_MALFORMED any[1]");
  });

  it("throws E_COND_LIMIT past 16 levels, 100 conditions, 200 items or 200 characters", () => {
    let deep: Cond = { field: "a", exists: true };
    for (let i = 0; i < 16; i++) deep = { not: deep };
    expect(() => guardCondition(deep)).not.toThrow();
    expect(code(() => guardCondition({ not: deep }))).toMatch(/^E_COND_LIMIT /);
    const leaves = (n: number): Cond => ({ all: Array.from({ length: n }, () => ({ field: "a", exists: true })) });
    expect(() => guardCondition(leaves(99))).not.toThrow();
    expect(code(() => guardCondition(leaves(100)))).toBe("E_COND_LIMIT all[99]");
    const items = (n: number): Cond => ({ field: "a", in: Array.from({ length: n }, (_, i) => i) });
    expect(() => guardCondition(items(200))).not.toThrow();
    expect(code(() => guardCondition(items(201)))).toBe("E_COND_LIMIT $");
    expect(() => guardCondition({ field: "a", eq: "x".repeat(200) })).not.toThrow();
    expect(code(() => guardCondition({ field: "a", eq: "x".repeat(201) }))).toBe("E_COND_LIMIT $");
  });

  it("stops a very deep input at the limit without overflowing the stack", () => {
    let deep: unknown = { field: "a", exists: true };
    for (let i = 0; i < 100000; i++) deep = { not: deep };
    expect(code(() => guardCondition(deep))).toMatch(/^E_COND_LIMIT /);
  });
});
