// Fixed vectors for selfTest (design doc 1.2, D71): data only, so budget.test.ts allows ISO times and keeps code out.
import type { SelfTestVector } from "./types.js";

const INTAKE = {
  identity: { email_domains: ["example.ac.kr"] },
  eligibility: [{ when: { field: "status", eq: "student" }, message: "students only" }],
  fields: [
    { key: "status", type: "single", required: true, options: ["student", "other"] },
    { key: "student_id", type: "text", format: "digits", max: 8 },
  ],
  consents: [{ key: "rules", text: "rules", version: "v1" }],
};

export const SELF_TEST_VECTORS: readonly SelfTestVector[] = [
  { name: "condition eq", fn: "evaluateCondition", args: [{ field: "status", eq: "student" }, { email: "a@example.com", answers: { status: "student" } }], pick: "ok", want: true },
  { name: "condition domain_in", fn: "evaluateCondition", args: [{ field: "email_domain", domain_in: ["example.ac.kr"] }, { email: "a@cs.example.ac.kr", answers: {} }], pick: "ok", want: true },
  { name: "condition not", fn: "evaluateCondition", args: [{ not: { field: "n", gte: 3 } }, { email: "a@example.com", answers: { n: 3 } }], pick: "ok", want: false },
  { name: "round half away", fn: "roundHalfAway", args: [-2.5, 0], pick: "", want: -3 },
  { name: "round binary error", fn: "roundHalfAway", args: [0.22499999999999998, 2], pick: "", want: 0.23 },
  { name: "iso offset", fn: "isoToMs", args: ["2027-03-01T09:00:00+09:00"], pick: "", want: 1803859200000 },
  { name: "iso leap day", fn: "isoToMs", args: ["2028-02-29T23:59:59.999Z"], pick: "", want: 1835481599999 },
  { name: "format github", fn: "checkFormat", args: ["github_login", "octo-cat"], pick: "", want: true },
  { name: "format email", fn: "checkFormat", args: ["email", "a..b@example.com"], pick: "", want: false },
  { name: "track windows", fn: "trackWindows", args: [{ schedule: { main: { submit_deadline: "2027-03-02T09:00:00+09:00", grace_min: 5 } }, tracks: { h: {} } }, "h"], pick: "accept_until_ms", want: 1803945900000 },
  { name: "recruit closed", fn: "recruitState", args: [{ schedule: { recruit: { close: "2027-03-01T09:00:00+09:00" } }, tracks: {} }, 1803859201000], pick: "", want: "closed" },
  { name: "application ok", fn: "validateApplication", args: [INTAKE, { identity: { email: "a@example.ac.kr", hosted_domain: null }, answers: { status: "student", student_id: " 2027 " }, accepted: { age_14_plus: "1", rules: "v1" } }], pick: "ok", want: true },
  { name: "application errors", fn: "validateApplication", args: [INTAKE, { identity: { email: "a@other.example", hosted_domain: null }, answers: { status: "other", student_id: "x", extra: 1 }, accepted: { rules: "v1" } }], pick: "errors.length", want: 3 },
];
