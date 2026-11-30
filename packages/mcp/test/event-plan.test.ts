// event_plan and plan_apply: plan -> approval -> apply on the v2 config with the 0.2.0 approval rules
// (SPEC 12.2: elicitation, confirm code with 5 tries, audit log, stale plans refused), and the scoring trial.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openState } from "../src/state/db.js";
import { connectTo, exampleHome } from "./v2-helpers.js";

const EVENT = "example-2027";
const LEAVES = ["idea", "done", "ux", "arch"];
const VOTES = [80, 36, 27, 18, 9, 3, 0, 4, 2, 1];

/** The reference case of core's golden test: teams 01-10 hackathon, 11-20 assignment, 03 judged 76/84, 06 judged 70. */
function referenceSample() {
  const id = (n: number) => String(n).padStart(2, "0");
  const teams = Array.from({ length: 20 }, (_, i) => ({ id: id(i + 1), track: i < 10 ? "hackathon" : "assignment" }));
  const sheet = (judge: string, team: string, total: number, blank?: string) => ({
    judge,
    team,
    scores: Object.fromEntries(LEAVES.map((k) => [k, k === blank ? null : total / LEAVES.length])),
  });
  return {
    teams,
    scores: [sheet("j1", "03", 76), sheet("j2", "03", 84), sheet("j1", "06", 70), sheet("j2", "06", 90, "ux")],
    votes: Object.fromEntries(teams.map((t, i) => [t.id, i < 10 ? VOTES[i]! : 5])),
  };
}

describe("event_plan and plan_apply", () => {
  let home: string;
  let file: string;
  beforeEach(() => {
    home = exampleHome();
    file = path.join(home, "events", EVENT, "event.yaml");
    process.env.HACKATHON_OPS_MODE = "developer"; // these tests read the JSON Patch (MODE-3)
  });
  afterEach(() => {
    delete process.env.HACKATHON_OPS_MODE;
    rmSync(home, { recursive: true, force: true });
  });

  const applied = (name: string) => JSON.parse(readFileSync(path.join(home, "events", EVENT, "applied", name), "utf8"));
  const editFormula = (formula: string) =>
    writeFileSync(file, readFileSync(file, "utf8").replace(/formula: ".*"/, `formula: "${formula}"`));

  it("plans the first revision, applies it with the confirm code, then has nothing to change", async () => {
    const { call, restore } = await connectTo(home);
    try {
      const plan = await call("event_plan", { event: EVENT });
      expect(plan.isError).toBe(false);
      expect(plan.json).toMatchObject({ kind: "event", approval: "confirm_code_unverified", info: { base: { revision: 0 }, target: { revision: 1 }, sections: ["(all)"] } });
      expect(plan.json.changes).toEqual([expect.objectContaining({ op: "write_revision", target: "revision 1" })]);
      expect(plan.json.info.patch.ops[0]).toMatchObject({ op: "replace", path: "" });
      expect(plan.json.info.patch.ops[0].value).toBeUndefined(); // the whole config is too long to show
      // D99: turning on an add-on this kit version does not hold is a warning until the plan deploys (M3).
      expect(plan.json.warnings).toContain("인기투표(popular_vote)은(는) 이 키트 버전에 아직 들어 있지 않습니다. 대회 시트와 사이트에 반영하는 계획(M3)은 이 add-on을 켠 설정을 거절합니다.");
      expect(existsSync(path.join(home, "events", EVENT, "applied"))).toBe(false);

      const done = await call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id, confirm_code: plan.json.confirm_code });
      expect(done.json).toMatchObject({ status: "done", approval: "confirm_code_unverified" });
      expect(applied("_config.json")).toMatchObject({ kind: "_config", revision: 1, config_hash: plan.json.info.target.config_hash });
      expect(applied("event.json")).toMatchObject({ revision: 1, config_hash: plan.json.info.target.public_hash, event: { id: EVENT } });

      const again = await call("event_plan", { event: EVENT });
      expect(again.json).toMatchObject({ plan_id: null, changes: [], info: { base: { revision: 1 } } });
    } finally {
      restore();
    }
  });

  it("shows a formula change as a patch and tries it on sample scores next to the applied config", async () => {
    const { call, restore } = await connectTo(home, "approve");
    try {
      const first = await call("event_plan", { event: EVENT });
      await call("plan_apply", { event: EVENT, plan_id: first.json.plan_id });

      editFormula("judge");
      const plan = await call("event_plan", { event: EVENT, sample: referenceSample() });
      expect(plan.json.info.patch.ops).toEqual([{ op: "replace", path: "/scoring/formula", value: "judge" }]);
      expect(plan.json.info.sections).toEqual(["scoring"]);
      expect(plan.json.changes[0].summary).toMatch(/바뀌는 곳 1개: scoring/);

      const sim = plan.json.info.simulation;
      const hack = sim.after.teams.filter((t: { group: string }) => t.group === "hackathon");
      expect(hack.slice(0, 2).map((t: { id: string; score: number }) => [t.id, t.score])).toEqual([
        ["03", 80],
        ["06", 70],
      ]);
      expect(sim.moved_since_applied).toContainEqual({ id: "03", group: "hackathon", rank: [1, 1], score: [80.99, 80] });
      expect(sim.prizes_applied[0]).toMatchObject({ pool: "hackathon", place: 1, awards: [{ team: "03" }] });
      expect(sim.public_level).toBe("winners");
      expect(sim.public_notice).toBeUndefined();
      // Teams without a judge sheet leave the ranking and block publishing (SPEC 7.4); the old engine notes are gone.
      expect(sim.engine_notes).toBeUndefined();
      expect(sim.after.publishable).toBe(false);
      expect(sim.after.blocking[0]).toMatchObject({ code: "UNSCORED" });
    } finally {
      restore();
    }
  });

  it("tries the engine even when there is nothing to apply", async () => {
    const { call, restore } = await connectTo(home, "approve");
    try {
      const first = await call("event_plan", { event: EVENT });
      await call("plan_apply", { event: EVENT, plan_id: first.json.plan_id });
      const plan = await call("event_plan", { event: EVENT, sample: referenceSample() });
      expect(plan.json.plan_id).toBeNull();
      expect(plan.json.info.simulation.after.teams.find((t: { group: string }) => t.group === "hackathon")).toMatchObject({ id: "03", rank: 1, score: 80.99 });
      expect(plan.json.info.simulation.moved_since_applied).toEqual([]);
      // Decisions and stage ids go through to the engine.
      const sample = referenceSample();
      const tried = await call("event_plan", {
        event: EVENT,
        sample: { ...sample, scores: [...sample.scores, { judge: "j1", team: "03", stage: "final_round", scores: {} }], decisions: [{ kind: "exclude", team: "03", scope: "prizes", reason: "규정 위반 확인" }] },
      });
      const after = tried.json.info.simulation.after;
      expect(after.decisions).toEqual({ applied: 1, stale: [] });
      expect(after.prizes[0]).toMatchObject({ pool: "hackathon", place: 1, awards: [{ team: "06" }] });
      expect(after.prizes[0].skipped).toContainEqual({ team: "03", reason: "EXCLUDED" });
      expect(after.warnings).toContainEqual(expect.objectContaining({ code: "ROW_UNKNOWN_STAGE", team: "03", message: expect.stringMatching(/final_round/) }));
    } finally {
      restore();
    }
  });

  it("asks the person through elicitation and writes nothing when they decline", async () => {
    const declined = await connectTo(home, "decline");
    try {
      const plan = await declined.call("event_plan", { event: EVENT });
      expect(plan.json.confirm_code).toBeUndefined();
      const res = await declined.call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/Not applied: the operator declined/);
      expect(declined.prompts[0]).toMatch(/example-2027 대회의 event 계획/);
      expect(existsSync(path.join(home, "events", EVENT, "applied"))).toBe(false);
    } finally {
      declined.restore();
    }
  });

  it("refuses a plan when event.yaml changed after it was made", async () => {
    const { call, restore } = await connectTo(home);
    try {
      const plan = await call("event_plan", { event: EVENT });
      editFormula("judge");
      const res = await call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id, confirm_code: plan.json.confirm_code });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/changed since this plan was made/);
      expect(existsSync(path.join(home, "events", EVENT, "applied", "_config.json"))).toBe(false);
    } finally {
      restore();
    }
  });

  it("invalidates a plan after five wrong confirm codes and logs it", async () => {
    const { call, restore } = await connectTo(home);
    try {
      const plan = await call("event_plan", { event: EVENT });
      for (let i = 0; i < 5; i++) {
        const res = await call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id, confirm_code: "EVENT-0000" });
        expect(res.isError).toBe(true);
      }
      const right = await call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id, confirm_code: plan.json.confirm_code });
      expect(right.text).toMatch(/invalidated after 5 wrong confirm codes/);
      const audit = await call("status", { event: EVENT, section: "audit", tool: "event:approve" });
      expect(audit.json.map((r: { result: string }) => r.result)).toContain("invalidated");
    } finally {
      restore();
    }
  });

  it("stops on config errors and lists them with their rule and path", async () => {
    const { call, restore } = await connectTo(home);
    try {
      editFormula("0.85 * nope");
      const res = await call("event_plan", { event: EVENT });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/has \d+ error\(s\), so no plan was made/);
      expect(res.text).toMatch(/\[V4\] scoring\.formula/);
    } finally {
      restore();
    }
  });

  it("refuses sample ids that are not ids (emails, free text)", async () => {
    const { call, restore } = await connectTo(home);
    try {
      const res = await call("event_plan", { event: EVENT, sample: { teams: [{ id: "a@example.com", track: "hackathon" }] } });
      expect(res.isError).toBe(true);
    } finally {
      restore();
    }
  });

  it("applies plans of every kind and refuses unknown kinds", async () => {
    const { call, restore } = await connectTo(home);
    try {
      const db = await openState(path.join(home, "events", EVENT));
      db.insertPlan({
        id: "pln_old",
        kind: "nonsense",
        input: {},
        changes: [],
        changes_hash: "x",
        confirm_code: "TEAMS-1234",
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        status: "pending",
        done: [],
      });
      const res = await call("plan_apply", { event: EVENT, plan_id: "pln_old", confirm_code: "TEAMS-1234" });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/has an unknown kind "nonsense"/);
    } finally {
      restore();
    }
  });
});
