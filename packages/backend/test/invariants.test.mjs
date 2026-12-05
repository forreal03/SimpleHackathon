// Locked invariants (SPEC 15.1) that the backend keeps. core's test/locked-invariants.test.ts names them and points
// here; each test is named by the invariant's sentence.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { backend, BUILT } from "./helpers.mjs";

describe("locked invariants of the backend", () => {
  it("배포된 백엔드 코드의 sha256이 키트 릴리스와 같다", () => {
    const sums = Object.fromEntries(BUILT.SHA256SUMS.trim().split("\n").map((l) => l.split("  ").reverse()));
    for (const name of ["Core.gs", "Rules.gs"]) assert.equal(createHash("sha256").update(BUILT[name]).digest("hex"), sums[name], name);
    assert.deepEqual(backend().get().json.sha256, { "Core.gs": sums["Core.gs"], "Rules.gs": sums["Rules.gs"] });
  });
});

// The participant-side invariants (SPEC 15.1) use the same helpers as participant.test.mjs.
import { claims, fakeGoogle, idToken, TEST_CLIENT_ID } from "./fake-google.mjs";
import { connectOwner, signed, tabAt } from "./helpers.mjs";

function open() {
  let google;
  const gas = backend({ now: Date.parse("2027-05-10T12:00:00+09:00"), fetch: (u, p) => google.fetch(u, p) });
  google = fakeGoogle({ now: () => gas.clock.now });
  const op = connectOwner(gas);
  gas.post(signed(op, { type: "config_put", tab: tabAt(1, (c) => (c.site.google_client_id = TEST_CLIENT_ID)) }, { ts: gas.clock.now }));
  const token = (email, sub) => google.sign(claims(email, sub, {}, gas.clock.now));
  let n = 0;
  const ask = (action, tok, payload) => gas.post({ action, id_token: tok, nonce: `invariant-nonce-${String(++n).padStart(4, "0")}`, payload }).json;
  return { gas, token, ask, op };
}
const ANSWERS = { 성함: "김예시", 연락처: "010-0000-0000", 사번: "E-1001", 부서: "개발문화팀", "고용 형태": "정직원" };
const ACCEPTED = { age_14_plus: "1", 개인정보: "v1" };

describe("locked invariants of participant requests", () => {
  it('"만 14세 이상" 확인(age_14_plus) 없이 낸 신청을 서버가 거절한다', () => {
    const { gas, token, ask } = open();
    assert.equal(ask("apply", token("kim@example.com", "sub-kim"), { answers: ANSWERS, accepted: { 개인정보: "v1" } }).error, "invalid");
    assert.equal(gas.sheets.get("participants").getLastRow(), 1);
  });

  it("위조·만료된 Google 토큰을 거절한다", () => {
    const { gas, token, ask } = open();
    const t = token("kim@example.com", "sub-kim");
    assert.equal(ask("me", idToken(claims("kim@example.com", "sub-kim", { jti: "forged" }, gas.clock.now))).error, "auth_failed");
    gas.tick(3_601_000);
    assert.equal(ask("me", t).error, "auth_failed");
  });

  it("명단 밖 계정과 남의 신청 조회에 아무것도 담기지 않는다", () => {
    const { token, ask } = open();
    assert.equal(ask("apply", token("kim@example.com", "sub-kim"), { answers: ANSWERS, accepted: ACCEPTED }).ok, true);
    const lee = ask("me", token("lee@example.com", "sub-lee"));
    assert.equal(lee.application, null);
    assert.equal(JSON.stringify(lee).includes("kim"), false);
    assert.equal(JSON.stringify(lee).includes("김예시"), false);
  });

  it("=HYPERLINK(...)와 <script> 입력이 글자 그대로 남는다", () => {
    const { gas, token, ask, op } = open();
    const answers = { ...ANSWERS, 성함: '=HYPERLINK("https://example.com","x")', 부서: "<script>alert(1)</script>", 사번: "+1-0" };
    const res = ask("apply", token("kim@example.com", "sub-kim"), { answers, accepted: ACCEPTED });
    assert.equal(res.ok, true, JSON.stringify(res));
    const row = gas.sheets.get("participants").getRange(2, 1, 1, 9);
    assert.deepEqual(row.getFormulas()[0], ["", "", "", "", "", "", "", "", ""]);
    const stored = JSON.parse(row.getValues()[0][3]);
    assert.equal(stored.성함, '=HYPERLINK("https://example.com","x")');
    assert.equal(stored.부서, "<script>alert(1)</script>");
    assert.equal(ask("me", token("kim@example.com", "sub-kim")).application.answers.사번, "+1-0");
    // A value that fills a cell by itself: real Sheets makes "=..." a formula even under "@" (2026-12-06).
    const req = (body) => gas.post(signed(op, body, { ts: gas.clock.now })).json;
    const team = { team: "01", track: "main", name: '=HYPERLINK("https://example.com","x")', members: [{ email: "kim@example.com", role: "leader" }] };
    assert.equal(req({ type: "teams_put", teams: [team], expect: req({ type: "roster_get" }).teams_hash }).teams, 1);
    const teams = gas.sheets.get("teams").getRange(2, 1, 1, 3);
    assert.deepEqual(teams.getFormulas()[0], ["", "", ""]);
    assert.equal(teams.getValues()[0][2], team.name);
    assert.equal(req({ type: "roster_get" }).teams[0].name, team.name);
  });

  it("마감 1초 뒤 신청을 서버가 거절한다", () => {
    const { gas, token, ask } = open();
    gas.clock.now = Date.parse("2027-05-14T18:00:01+09:00");
    assert.equal(ask("apply", token("kim@example.com", "sub-kim"), { answers: ANSWERS, accepted: ACCEPTED }).error, "closed");
  });
});
