// The rules bundle's own functions (design doc 7.10, 8.3, 11.2, 0.2): isoToMs, trackWindows, recruitState,
// validateApplication, readConfigShape and buildConfigTab. rules-bundle.test.ts runs the same calls in the bundles.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildConfigTab } from "../src/build/event-json.js";
import { checkConfig } from "../src/config/check.js";
import { readConfigShape } from "../src/runtime/config-shape.js";
import { EngineError } from "../src/runtime/errors.js";
import { validateApplication } from "../src/runtime/intake.js";
import { recruitState, trackWindows } from "../src/runtime/schedule.js";
import { selfTest } from "../src/runtime/selftest.js";
import type { ApplicationInput, PublicIntake } from "../src/runtime/types.js";
import { isoToMs } from "../src/runtime/util.js";
import { buildExample } from "./examples.js";

const codeOf = (f: () => unknown): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof EngineError ? e.code : String(e);
  }
};

describe("isoToMs", () => {
  it("agrees with Date.parse on valid times, offsets, leap days and milliseconds", () => {
    for (const iso of ["2027-03-01T09:00:00+09:00", "2027-03-01T09:00+09:00", "2028-02-29T23:59:59.999Z", "1970-01-01T00:00:00Z", "1969-12-31T23:59:59-00:30", "2400-02-29T12:00:00+14:00", "2100-03-01T00:00:00-12:00"]) {
      expect(isoToMs(iso), iso).toBe(Date.parse(iso));
    }
  });

  it("refuses what the rule refuses: no offset, impossible dates and times, bad offsets, two-digit milliseconds", () => {
    for (const iso of ["2027-03-01T09:00:00", "2027-02-29T00:00:00Z", "2100-02-29T00:00:00Z", "2027-03-01T24:00:00Z", "2027-03-01T09:60:00Z", "2027-03-01T09:00:00+24:00", "2027-03-01T09:00:00.12Z", "2027-3-01T09:00:00Z", " 2027-03-01T09:00:00Z"]) {
      expect(codeOf(() => isoToMs(iso)), iso).toBe("E_INPUT");
    }
    expect(codeOf(() => isoToMs(42 as unknown as string))).toBe("E_INPUT");
  });
});

describe("trackWindows and recruitState", () => {
  const source = {
    schedule: { recruit: { open: "2027-02-01T00:00:00+09:00", close: "2027-02-20T23:59:59+09:00" }, main: { submit_deadline: "2027-03-02T09:00:00+09:00", grace_min: 5 }, results_at: "off" },
    tracks: { h: { submit_deadline: "2027-03-02T12:00:00+09:00", vote: { from: "2027-03-02T13:00:00+09:00", until: "2027-03-02T14:00:00+09:00" } }, i: {} },
    addons: {},
  };

  it("takes the track's deadline over the event's, adds the grace, and opens the vote window only with popular_vote", () => {
    const h = trackWindows(source, "h");
    expect(h.submit_deadline).toBe("2027-03-02T12:00:00+09:00");
    expect(h.accept_until_ms).toBe(Date.parse("2027-03-02T12:05:00+09:00"));
    expect(h.vote).toBeNull();
    expect(trackWindows({ ...source, addons: { popular_vote: { votes_per_voter: 3 } } }, "h").vote).toEqual(source.tracks.h.vote);
    expect(trackWindows({ ...source, addons: { popular_vote: { enabled: false } } }, "h").vote).toBeNull();
    expect(trackWindows(source, "i").submit_deadline).toBe("2027-03-02T09:00:00+09:00");
    expect(trackWindows(source, null)).toMatchObject({ recruit: source.schedule.recruit, score_until: null, results_at: "off" });
    expect(codeOf(() => trackWindows(source, "nope"))).toBe("E_CONFIG");
    expect(codeOf(() => trackWindows(source, "constructor"))).toBe("E_CONFIG");
  });

  it("takes applications from open through close inclusive", () => {
    const open = Date.parse(source.schedule.recruit.open);
    const close = Date.parse(source.schedule.recruit.close);
    expect([open - 1, open, close, close + 1, close + 1000].map((t) => recruitState(source, t))).toEqual(["before", "open", "open", "closed", "closed"]);
    expect(recruitState({ schedule: {}, tracks: {} }, 0)).toBe("open");
  });
});

describe("validateApplication", () => {
  const intake: PublicIntake = {
    identity: { email_domains: ["example.ac.kr"], hosted_domains: [] },
    eligibility: [{ when: { field: "status", eq: "student" }, message: "재학생만 신청할 수 있습니다." }],
    fields: [
      { key: "name", type: "text", required: true, roster: "name" },
      { key: "status", type: "single", required: true, options: ["student", "leave"] },
      { key: "student_id", type: "text", format: "digits", max: 8 },
      { key: "phone", type: "tel" },
      { key: "github", type: "github", required: true },
      { key: "intro", type: "textarea" },
      { key: "year", type: "number" },
      { key: "birthday", type: "date" },
      { key: "stack", type: "multi", options: ["ts", "py", "none"], solo: ["none"] },
    ],
    consents: [{ key: "rules", text: "규정 확인", version: "v1" }],
  };
  const good = { name: " 홍길동 ", status: "student", student_id: "20271234", phone: "010-1234-5678", github: "octo-cat", intro: "a\r\nb\rc", year: "3", birthday: "2008-02-29", stack: ["py", "ts"] };
  const input = (answers: Record<string, unknown>, more: Partial<ApplicationInput> = {}): ApplicationInput => ({
    identity: { email: "kim@cs.example.ac.kr", hosted_domain: null },
    answers,
    accepted: { age_14_plus: "1", rules: "v1" },
    ...more,
  });
  const codes = (answers: Record<string, unknown>, more?: Partial<ApplicationInput>) => validateApplication(intake, input(answers, more)).errors.map((e) => `${e.key}:${e.code}`);

  it("cleans a good application: trims, normalizes line breaks, orders multi answers, turns number strings into numbers", () => {
    const r = validateApplication(intake, input({ ...good, extra: "x", 이메일: "fake@example.com" }));
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.dropped).toBe(2);
    expect(Object.getPrototypeOf(r.values)).toBeNull();
    expect({ ...r.values }).toEqual({ ...good, name: "홍길동", intro: "a\nb\nc", year: 3, stack: ["ts", "py"] });
    expect(r.eligibility).toEqual({ ok: true, overridden: false, messages: [], failed: [] });
  });

  it("reports each question's first problem and keeps checking the others", () => {
    expect(codes({ ...good, name: "   ", status: "x", student_id: "12a", phone: "12-34", github: "-octo", year: "1e3", birthday: "2027-02-29", stack: ["none", "ts"] })).toEqual([
      "name:REQUIRED",
      "status:OPTION",
      "student_id:FORMAT",
      "phone:FORMAT",
      "github:FORMAT",
      "year:TYPE",
      "birthday:FORMAT",
      "stack:SOLO",
    ]);
    expect(codes({ ...good, student_id: "123456789", intro: 5, stack: ["ts", "ts"], year: 2e9 })).toEqual(["student_id:LENGTH", "intro:TYPE", "year:TYPE", "stack:OPTION"]);
    expect(codes({ ...good, name: "a\u0000b", intro: "line\nwith\ttab" })).toEqual(["name:FORMAT"]);
    expect(codes({ ...good, stack: [] })).toEqual([]);
    expect(codes({ status: "student" })).toEqual(["name:REQUIRED", "github:REQUIRED"]);
  });

  it("stops at twice the type's longest answer before cleaning, and counts code points after", () => {
    expect(codes({ ...good, name: `${" ".repeat(401)}x` })).toEqual(["name:LENGTH"]);
    expect(codes({ ...good, name: "😀".repeat(200) })).toEqual([]);
    expect(codes({ ...good, name: "😀".repeat(201) })).toEqual(["name:LENGTH"]);
  });

  it("requires the built-in 14-or-older consent and every configured consent at its version", () => {
    expect(codes(good, { accepted: { rules: "v1" } })).toEqual(["age_14_plus:CONSENT"]);
    expect(codes(good, { accepted: { age_14_plus: "1", rules: "v0" } })).toEqual(["rules:CONSENT"]);
    expect(codes(good, { accepted: { age_14_plus: true as unknown as string, rules: "v1" } })).toEqual(["age_14_plus:CONSENT"]);
  });

  it("checks the account: email domain by label boundary, hosted domain exactly", () => {
    expect(codes(good, { identity: { email: "kim@badexample.ac.kr", hosted_domain: null } })).toEqual(["email:IDENTITY_DOMAIN"]); // brand-scan: allow (a fake domain that ends in example.ac.kr without a label boundary)
    expect(codes(good, { identity: { email: "KIM@EXAMPLE.AC.KR", hosted_domain: null } })).toEqual([]);
    const hosted = { ...intake, identity: { hosted_domains: ["Example.ac.kr"] } };
    const hd = (h: string | null) => validateApplication(hosted, input(good, { identity: { email: "a@example.com", hosted_domain: h } })).errors.map((e) => e.code);
    expect([hd("example.ac.kr"), hd(null), hd("cs.example.ac.kr")]).toEqual([[], ["IDENTITY_HOSTED_DOMAIN"], ["IDENTITY_HOSTED_DOMAIN"]]);
  });

  it("decides eligibility on the cleaned answers, and an override lets a failed rule pass", () => {
    const r = validateApplication(intake, input({ ...good, status: "leave" }));
    expect(r).toMatchObject({ ok: false, errors: [], eligibility: { ok: false, overridden: false, messages: ["재학생만 신청할 수 있습니다."], failed: [0] } });
    expect(validateApplication(intake, input({ ...good, status: "leave" }, { eligibility_override: { reason: "확인함" } })).ok).toBe(true);
  });

  it("refuses input of the wrong shape or with too many keys, and never reads inherited keys", () => {
    expect(codeOf(() => validateApplication(intake, input([] as unknown as Record<string, unknown>)))).toBe("E_INPUT");
    expect(codeOf(() => validateApplication(intake, input(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, "x"])))))).toBe("E_INPUT");
    expect(codeOf(() => validateApplication(intake, input(good, { accepted: null as unknown as Record<string, string> })))).toBe("E_INPUT");
    const proto = JSON.parse('{"__proto__": {"name": "x"}, "status": "student", "github": "a"}') as Record<string, unknown>;
    expect(codes(proto)).toEqual(["name:REQUIRED"]);
    const tricky = { ...intake, fields: [{ key: "constructor", type: "text" as const, required: true }] };
    expect(validateApplication(tricky, input({})).errors.map((e) => e.code)).toEqual(["REQUIRED"]);
  });
});

describe("_config: buildConfigTab and readConfigShape", () => {
  for (const name of ["reference", "company"] as const) {
    it(`builds and reads back the ${name} example's tab`, () => {
      const { config, eventJson } = buildExample(name);
      const tab = buildConfigTab(config, { revision: 3 });
      expect(readConfigShape(JSON.parse(JSON.stringify(tab)))).toEqual(tab);
      expect(tab).toMatchObject({ kind: "config", schema: 2, revision: 3, public_hash: eventJson.config_hash });
      expect(tab.config_hash).toMatch(/^[0-9a-f]{16}$/);
      expect(tab.config).not.toHaveProperty("roster");
    });
  }

  it("matches the tab the backend tests load (SHK_UPDATE_FIXTURES=1 rewrites it)", () => {
    const file = path.resolve(import.meta.dirname, "../../backend/test/fixtures/company.config-tab.json");
    const text = `${JSON.stringify(buildConfigTab(buildExample("company").config, { revision: 1 }), null, 2)}\n`;
    if (process.env.SHK_UPDATE_FIXTURES === "1" || !existsSync(file)) writeFileSync(file, text);
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  it("refuses a tab of the wrong shape with E_CONFIG", () => {
    const tab = JSON.parse(JSON.stringify(buildConfigTab(buildExample("company").config, { revision: 1 })));
    const broken = (edit: (t: Record<string, any>) => void) => {
      const t = structuredClone(tab);
      edit(t);
      return codeOf(() => readConfigShape(t));
    };
    expect(broken(() => undefined)).toBeNull();
    for (const edit of [
      (t: Record<string, any>) => (t.kind = "event"),
      (t: Record<string, any>) => (t.revision = 0),
      (t: Record<string, any>) => (t.revision = 1.5),
      (t: Record<string, any>) => (t.config_hash = "x"),
      (t: Record<string, any>) => delete t.config.intake,
      (t: Record<string, any>) => (t.config.intake.fields = {}),
      (t: Record<string, any>) => (t.config.intake.fields[0].type = "file"),
      (t: Record<string, any>) => (t.config.intake.consents = [{ key: "x" }]),
      (t: Record<string, any>) => (t.config.tracks = []),
      (t: Record<string, any>) => (t.config.event.id = 1),
    ]) {
      expect(broken(edit)).toBe("E_CONFIG");
    }
    expect(codeOf(() => readConfigShape("{}"))).toBe("E_CONFIG");
    expect(() => buildConfigTab(buildExample("company").config, { revision: 0 })).toThrow();
  });
});

describe("selfTest and V11", () => {
  it("passes in Node", () => {
    expect(selfTest()).toEqual({ ok: true, failures: [] });
  });

  it("refuses a configured consent that takes the built-in key", () => {
    const { config } = buildExample("company");
    const taken = { ...config, intake: { ...config.intake, consents: [{ key: "age_14_plus", text: "x", version: "1" }] } };
    expect(checkConfig(taken, { files: [] }).filter((d) => d.id === "V11").map((d) => d.path)).toEqual(["intake.consents[0].key"]);
  });
});
