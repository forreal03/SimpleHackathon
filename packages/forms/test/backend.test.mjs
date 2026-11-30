// The sign-in tests use fake Google ID tokens built at runtime by gas-harness.mjs; none is a real credential.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { jwt, known, loadBackend, token } from "./gas-harness.mjs";

// The same input checks as the MCP roster and the application page (one shared list, see its _comment).
const VECTORS = JSON.parse(readFileSync(new URL("../../core/test/vectors/input-checks.json", import.meta.url), "utf8"));

const OPEN = { openAt: "", closeAt: "" };
const good = {
  "성함": "홍길동", "연락처": "010-1234-5678", "학번": "26101234", "학년": "1학년",
  "GitHub 아이디": "https://github.com/octocat/", "소속": ["동아리 A", "동아리 B"], "희망역할": "백엔드",
  "기술스택 및 개발 경험": "TypeScript", "팀 보유 여부 및 팀원": "없음", "참석 불가 일정": ["모든 일정 참석 가능"],
};

const A = token("a@x.example", "111");
const B = token("b@x.example", "222");
const TOK_A = jwt(A);
const TOK_B = jwt(B);

function backend(extra = {}) {
  return loadBackend({ tokens: known(A, B), gate: OPEN, ...extra });
}

describe("forms backend", () => {
  it("serves the questions without secrets", () => {
    const b = loadBackend({ props: { CLIENT_ID: "cid", SHEET_ID: "secret-sheet" } });
    const form = b.get({ form: "1" });
    expect(form.ok).toBe(true);
    expect(form.sections.flatMap((s) => s.fields.map((f) => f.key))).toContain("GitHub 아이디");
    expect(JSON.stringify(form)).not.toContain("secret-sheet");
    expect(JSON.stringify(form)).not.toContain("cid");
  });

  it("writes one row per account, e-mail from the token, GitHub id normalised, extra keys dropped", () => {
    const b = backend();
    const res = b.post({ action: "submit", idToken: TOK_A, nonce: "n1", answers: { ...good, "이메일": "fake@evil.example", "새 열": "x" } });
    expect(res).toEqual({ ok: true, updated: false });
    const sheet = b.sheets.get("웹신청");
    const [headers, row] = sheet.cells;
    expect(headers).not.toContain("새 열");
    const at = (h) => row[headers.indexOf(h)];
    expect(at("이메일")).toBe("a@x.example");
    expect(at("GitHub 아이디")).toBe("octocat");
    expect(at("소속")).toBe("동아리 A, 동아리 B");
    expect(at("계정 식별자")).toBe("111");

    expect(b.post({ action: "submit", idToken: TOK_A, nonce: "n2", answers: { ...good, "희망역할": "프론트엔드" } }).updated).toBe(true);
    expect(sheet.cells).toHaveLength(2);
  });

  it("never writes a formula", () => {
    const b = backend();
    b.post({ action: "submit", idToken: TOK_A, answers: { ...good, "기술스택 및 개발 경험": "=IMPORTXML(\"http://x\")" } });
    const [headers, row] = b.sheets.get("웹신청").cells;
    expect(row[headers.indexOf("기술스택 및 개발 경험")]).toBe("IMPORTXML(\"http://x\")");
  });

  it("checks GitHub ids, phone numbers and lengths like the shared vectors", () => {
    const b = loadBackend({ gate: OPEN });
    const reasons = (answers) => b.ctx.validate_({ ...good, ...answers }).errors.map((e) => e.reason);
    for (const { input, login } of VECTORS.github) {
      expect(b.ctx.githubLogin_(input), input).toBe(login);
      const v = b.ctx.validate_({ ...good, "GitHub 아이디": input });
      if (login) expect(v.clean["GitHub 아이디"], input).toBe(login);
      else expect(v.errors, input).toEqual([{ key: "GitHub 아이디", reason: "not_a_github_username" }]);
    }
    for (const { input, ok } of VECTORS.phone) expect(reasons({ "연락처": input }), input).toEqual(ok ? [] : ["not_a_phone_number"]);
    for (const [type, max] of Object.entries(VECTORS.maxLength.defaults)) expect(b.ctx.maxLen_({ type }), type).toBe(max);
    const sample = { text: "성함", textarea: "기술스택 및 개발 경험" };
    for (const { type, length, ok } of VECTORS.maxLength.cases) {
      expect(reasons({ [sample[type]]: "가".repeat(length) }), `${type} ${length}`).toEqual(ok ? [] : ["too_long"]);
    }
  });

  it("rejects bad input field by field", () => {
    const b = backend();
    const res = b.post({ action: "submit", idToken: TOK_A, answers: { ...good, "GitHub 아이디": "not a login!", "학년": "5학년", "소속": ["소속 없음", "동아리 A"], "연락처": "abc" } });
    expect(res.error).toBe("INVALID");
    expect(res.fields).toEqual([
      { key: "연락처", reason: "not_a_phone_number" },
      { key: "학년", reason: "not_an_option" },
      { key: "GitHub 아이디", reason: "not_a_github_username" },
      { key: "소속", reason: "exclusive_choice" },
    ]);
    expect(b.sheets.get("웹신청")).toBeUndefined();
  });

  it("enforces the period on the server", () => {
    const before = loadBackend({ tokens: known(A), gate: { openAt: "2999-01-01T00:00:00+09:00", closeAt: "" } });
    expect(before.post({ idToken: TOK_A, answers: good }).error).toBe("NOT_OPEN_YET");
    const after = loadBackend({ tokens: known(A), gate: { openAt: "", closeAt: "2000-01-01T00:00:00+09:00" } });
    expect(after.post({ idToken: TOK_A, answers: good }).error).toBe("CLOSED");
  });

  it("refuses tokens that are missing, for another site, or expired", () => {
    const old = token("a@x.example", "1", { exp: "1000" });
    const aud = token("c@x.example", "3", { aud: "other" });
    const b = backend({ tokens: known(old, aud) });
    expect(b.post({ answers: good }).error).toBe("AUTH_FAILED");
    expect(b.post({ idToken: jwt(aud), answers: good }).error).toBe("AUTH_FAILED");
    expect(b.post({ idToken: jwt(old), answers: good }).error).toBe("AUTH_FAILED");
    expect(b.post({ idToken: "x".repeat(5000), answers: good }).error).toBe("AUTH_FAILED");
    expect(b.fetched).toEqual([]); // all of these fail before asking Google
  });

  it("refuses a token Google rejects even when its payload looks right", () => {
    const b = backend();
    const forged = jwt(token("a@x.example", "111", { email: "boss@x.example" })); // not in Google's list
    expect(b.post({ idToken: forged, answers: good }).error).toBe("AUTH_FAILED");
    expect(b.fetched).toHaveLength(1);
    expect(b.sheets.get("웹신청")).toBeUndefined();
  });

  it("asks Google only about tokens that could be valid, once per token (UrlFetch quota)", () => {
    const b = loadBackend({ props: { CLIENT_ID: "cid", ALLOWED_DOMAIN: "x.example" }, tokens: known(A), gate: OPEN });
    const junk = [
      "not-a-token",
      "a.b",
      "a.b.c.d",
      "a.b!.c",
      `x.${Buffer.from("not json").toString("base64url")}.y`,
      `x.${Buffer.from("[1]").toString("base64url")}.y`,
      jwt(token("a@x.example", "1", { aud: "other" })),
      jwt(token("a@x.example", "1", { iss: "https://evil.example" })),
      jwt(token("a@x.example", "1", { email_verified: "false" })),
      jwt(token("a@x.example", "1", { exp: String(Math.floor(Date.now() / 1000) - 60) })),
      jwt(token("a@other.example", "1")),
      jwt(token("", "1")),
    ];
    for (const t of junk) expect(b.post({ action: "me", idToken: t }).error, t).toBe("AUTH_FAILED");
    expect(b.fetched).toEqual([]);

    const forged = jwt(token("z@x.example", "999"));
    for (let i = 0; i < 3; i++) expect(b.post({ action: "me", idToken: forged }).error).toBe("AUTH_FAILED");
    expect(b.fetched).toHaveLength(1); // Google's "no" is remembered

    for (let i = 0; i < 3; i++) expect(b.post({ action: "me", idToken: TOK_A }).ok).toBe(true);
    expect(b.fetched).toHaveLength(2); // and so is its "yes"
  });

  it("caps refused checks per minute, answers BUSY until the next minute, keeps known tokens working", () => {
    const b = backend();
    for (let i = 0; i < 10; i++) {
      expect(b.post({ action: "me", idToken: jwt(token(`f${i}@x.example`, `f${i}`)) }).error).toBe("AUTH_FAILED");
    }
    expect(b.fetched).toHaveLength(10);
    expect(b.post({ action: "me", idToken: TOK_B }).error).toBe("BUSY"); // not asked: a real sign-in waits too
    expect(b.post({ action: "me", idToken: jwt(token("g@x.example", "g")) }).error).toBe("BUSY");
    expect(b.fetched).toHaveLength(10);

    b.tick(60_000);
    expect(b.post({ action: "me", idToken: TOK_B }).ok).toBe(true);
    expect(b.fetched).toHaveLength(11);
  });

  it("does not hold a Google outage against the token", () => {
    const flaky = token("a@x.example", "111");
    const b = loadBackend({ tokens: { [jwt(flaky)]: 503 }, gate: OPEN });
    expect(b.post({ action: "me", idToken: jwt(flaky) }).error).toBe("AUTH_FAILED");
    b.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(flaky) });
    expect(b.post({ action: "me", idToken: jwt(flaky) }).ok).toBe(true);
  });

  it("applies a resent request once", () => {
    const b = backend();
    b.post({ action: "submit", idToken: TOK_B, nonce: "same", answers: good });
    const again = b.post({ action: "submit", idToken: TOK_B, nonce: "same", answers: good });
    expect(again.replay).toBe(true);
    expect(b.sheets.get("웹신청").cells).toHaveLength(2);
  });

  it("gives an account back its own answers only, lists as lists, without the account id", () => {
    const b = backend();
    b.post({ action: "submit", idToken: TOK_A, answers: good });
    const mine = b.post({ action: "me", idToken: TOK_A });
    expect(mine.found).toBe(true);
    expect(mine.answers["소속"]).toEqual(["동아리 A", "동아리 B"]);
    expect(mine.answers["계정 식별자"]).toBeUndefined();
    expect(b.post({ action: "me", idToken: TOK_B }).found).toBe(false);
    expect(b.post({ action: "delete", idToken: TOK_A }).error).toBe("UNKNOWN_ACTION");
  });
});
