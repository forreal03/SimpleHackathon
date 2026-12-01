// Participant requests (M3 step E, BE-4, BE-9, BE-11, APP-4, APP-7): the ID token, the server clock, the
// application check of the rules bundle, one row per account and the nonce.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { claims, fakeGoogle, idToken, TEST_CLIENT_ID } from "./fake-google.mjs";
import { backend, connectOwner, signed, tabAt } from "./helpers.mjs";

const OPEN = Date.parse("2027-05-10T12:00:00+09:00");
const CLOSE = Date.parse("2027-05-14T18:00:00+09:00");
const ANSWERS = { 성함: "김예시", 연락처: "010-0000-0000", 사번: "E-1001", 부서: "개발문화팀", "고용 형태": "정직원" };
const ACCEPTED = { age_14_plus: "1", 개인정보: "v1" };
let nonces = 0;
const nonce = () => `nonce-${String(++nonces).padStart(12, "0")}`;

/** A backend with the company example applied, its sign-in client set, and the script clock inside recruiting. */
function event({ now = OPEN, edit = (c) => (c.site.google_client_id = TEST_CLIENT_ID) } = {}) {
  let google;
  const gas = backend({ now, fetch: (url, params) => google.fetch(url, params) });
  google = fakeGoogle({ now: () => gas.clock.now });
  const op = connectOwner(gas);
  const put = gas.post(signed(op, { type: "config_put", tab: tabAt(1, edit) }, { ts: gas.clock.now })).json;
  assert.equal(put.ok, true, JSON.stringify(put));
  const token = (email, sub, extra = {}) => google.sign(claims(email, sub, extra, gas.clock.now));
  const ask = (action, tok, payload, n = nonce()) => gas.post({ action, id_token: tok, nonce: n, payload }).json;
  return { gas, google, token, ask };
}

describe("participant sign-in (BE-4)", () => {
  it("refuses forged, expired, other-site and unverified tokens, and rations what it asks Google", () => {
    const { gas, google, token, ask } = event();
    const kim = token("kim@example.com", "sub-kim");
    assert.equal(ask("me", kim).ok, true);
    assert.equal(ask("me", "not-a-jwt").error, "auth_failed");
    assert.equal(ask("me", idToken(claims("kim@example.com", "sub-kim", { jti: "forged" }, gas.clock.now))).error, "auth_failed", "forged: Google does not know it");
    assert.equal(ask("me", token("kim@example.com", "sub-kim", { aud: "other.apps.googleusercontent.com" })).error, "auth_failed");
    assert.equal(ask("me", token("kim@example.com", "sub-kim", { email_verified: "false" })).error, "auth_failed");
    const fetched = gas.fetched.length;
    assert.equal(ask("me", token("kim@example.com", "sub-kim", { aud: "other.apps.googleusercontent.com" })).error, "auth_failed");
    assert.equal(gas.fetched.length, fetched, "the free check refuses another site's token without asking Google");
    const later = token("lee@example.com", "sub-lee");
    gas.tick(3_601_000);
    assert.equal(ask("me", later).error, "auth_failed", "expired");
    for (let i = 0; i < 10; i++) {
      const t = idToken(claims(`x${i}@example.com`, `sub-x${i}`, {}, gas.clock.now));
      ask("me", t);
    }
    assert.equal(ask("me", idToken(claims("y@example.com", "sub-y", {}, gas.clock.now))).error, "busy");
  });

  it("does not remember a token as bad when Google itself failed", () => {
    const { gas, google, ask } = event();
    const c = claims("park@example.com", "sub-park", {}, gas.clock.now);
    const t = google.sign(c);
    google.set(t, 503);
    assert.equal(ask("me", t).error, "auth_failed");
    google.set(t, c);
    assert.equal(ask("me", t).ok, true);
  });

  it("is not ready without a config or a sign-in client", () => {
    const { ask, token } = event({ edit: () => {} });
    assert.equal(ask("me", token("kim@example.com", "sub-kim")).error, "not_ready");
  });
});

describe("applications (BE-9, APP-4, APP-7)", () => {
  it("takes one application per account, lets it be updated and cancelled, and records the consent versions", () => {
    const { gas, token, ask } = event();
    const kim = token("kim@example.com", "sub-kim");
    assert.equal(ask("me", kim).application, null);
    const first = ask("apply", kim, { answers: { ...ANSWERS, 메모: "설정에 없는 칸" }, accepted: ACCEPTED });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(first.application.consents, { age_14_plus: "1", 개인정보: "v1" });
    assert.equal(first.application.answers.메모, undefined, "keys that are not questions are dropped (PRIV-2)");
    assert.equal(ask("apply", kim, { answers: ANSWERS, accepted: ACCEPTED }).error, "already_applied");
    assert.equal(ask("update", kim, { answers: { ...ANSWERS, 부서: "플랫폼팀" }, accepted: ACCEPTED }).application.answers.부서, "플랫폼팀");
    assert.equal(ask("cancel", kim, {}).application.status, "cancelled");
    assert.equal(ask("apply", kim, { answers: ANSWERS, accepted: ACCEPTED }).ok, true, "applies again after cancelling");
    assert.equal(gas.sheets.get("participants").getLastRow(), 2, "one row for the account");
  });

  it("refuses an application without the 14-or-older consent, from another domain, and outside recruiting by the server clock", () => {
    const { gas, token, ask } = event();
    const kim = token("kim@example.com", "sub-kim");
    const noAge = ask("apply", kim, { answers: ANSWERS, accepted: { 개인정보: "v1" } });
    assert.equal(noAge.error, "invalid");
    assert.deepEqual(noAge.fields.map((f) => `${f.key}:${f.code}`), ["age_14_plus:CONSENT"]);
    const other = ask("apply", token("kim@example.org", "sub-org"), { answers: ANSWERS, accepted: ACCEPTED });
    assert.deepEqual(other.fields.map((f) => f.code), ["IDENTITY_DOMAIN"]);
    gas.clock.now = CLOSE + 1000;
    assert.equal(ask("apply", token("lee@example.com", "sub-lee"), { answers: ANSWERS, accepted: ACCEPTED }).error, "closed");
    gas.clock.now = Date.parse("2027-05-03T08:59:59+09:00");
    assert.equal(ask("apply", token("lee@example.com", "sub-lee"), { answers: ANSWERS, accepted: ACCEPTED }).error, "not_open");
    assert.equal(gas.sheets.get("participants").getLastRow(), 1);
  });

  it("applies a nonce once, even after the cache forgot it", () => {
    const { gas, token, ask } = event();
    const kim = token("kim@example.com", "sub-kim");
    const n = nonce();
    const a = ask("apply", kim, { answers: ANSWERS, accepted: ACCEPTED }, n);
    assert.deepEqual(ask("apply", kim, { answers: ANSWERS, accepted: ACCEPTED }, n), a);
    for (const k of [...gas.cache.keys()]) if (k.startsWith("once:")) gas.cache.delete(k);
    assert.equal(ask("apply", kim, { answers: ANSWERS, accepted: ACCEPTED }, n).ok, true);
    assert.equal(gas.sheets.get("participants").getLastRow(), 2);
    assert.equal(ask("apply", kim, { answers: ANSWERS, accepted: ACCEPTED }, "short").error, "bad_request");
  });
});

describe("the roster through operator requests (BE-3, APP-5)", () => {
  it("reads the tabs, sets selection status that an update keeps, and replaces teams and staff only on the hash it read", () => {
    const { gas, token, ask } = event();
    const op = connectOwner(gas);
    const req = (body) => gas.post(signed(op, body, { ts: gas.clock.now })).json;
    ask("apply", token("kim@example.com", "sub-kim"), { answers: ANSWERS, accepted: ACCEPTED });
    ask("apply", token("lee@example.com", "sub-lee"), { answers: { ...ANSWERS, 성함: "이예시" }, accepted: ACCEPTED });
    const first = req({ type: "roster_get" });
    assert.deepEqual(first.participants.map((p) => [p.email, p.status, p.answers.성함]), [["kim@example.com", "applied", "김예시"], ["lee@example.com", "applied", "이예시"]]);
    assert.equal(JSON.stringify(first).includes("sub-kim"), false, "no account ids or nonces");

    assert.equal(req({ type: "status_put", changes: [{ email: "kim@example.com", from: "applied", to: "accepted" }] }).changed, 1);
    assert.equal(req({ type: "status_put", changes: [{ email: "kim@example.com", from: "applied", to: "rejected" }] }).error, "stale_roster");
    assert.equal(req({ type: "status_put", changes: [{ email: "lee@example.com", from: "applied", to: "cancelled" }] }).error, "bad_request");
    const kim = token("kim@example.com", "sub-kim");
    assert.equal(ask("update", kim, { answers: { ...ANSWERS, 부서: "플랫폼팀" }, accepted: ACCEPTED }).application.status, "accepted", "an update keeps the selection");
    assert.equal(ask("me", kim).application.status, "accepted");

    const team = { team: "01", track: "main", name: "1팀", members: [{ email: "kim@example.com", role: "leader" }] };
    assert.equal(req({ type: "teams_put", teams: [team], expect: "stale" }).error, "stale_roster");
    assert.equal(req({ type: "teams_put", teams: [team, { ...team, team: "02" }], expect: first.teams_hash }).error, "bad_request", "one person, one team");
    assert.equal(req({ type: "teams_put", teams: [team], expect: first.teams_hash }).teams, 1);
    assert.equal(req({ type: "staff_put", staff: [{ email: "op@example.com", role: "operator" }], expect: first.staff_hash }).error, "bad_request", "no operators this way");
    assert.equal(req({ type: "staff_put", staff: [{ email: "Judge@example.com", role: "judge", tracks: ["main"] }], expect: first.staff_hash }).staff, 1);
    const after = req({ type: "roster_get" });
    assert.deepEqual(after.teams, [{ team: "01", track: "main", name: "1팀", members: [{ email: "kim@example.com", role: "leader" }] }]);
    assert.deepEqual(after.staff, [{ email: "judge@example.com", role: "judge", tracks: ["main"] }]);
    assert.equal(req({ type: "teams_put", teams: [], expect: after.teams_hash }).teams, 0);
    assert.equal(gas.sheets.get("teams").getLastRow(), 1, "the old rows are cleared");
  });
});
