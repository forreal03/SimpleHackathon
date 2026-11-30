import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrateV010 } from "@simple-hackathon/core";
import { loadEvent, parseEventYaml } from "../src/config/load.js";
import { describeSchedule, setSchedule, toEventTime } from "../src/ops/schedule.js";
import { reposActivity } from "../src/ops/read.js";
import { deadlineOf, latePushChecked } from "../src/repos/discover.js";
import { freezePlan } from "../src/plans/freeze.js";
import { createPlan } from "../src/plans/engine.js";
import { EVENT_YAML, makeCtx } from "./helpers.js";

const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-schedule-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function eventOnDisk() {
  process.env.HACKATHON_OPS_HOME = home;
  const dir = path.join(home, "events", "test-event");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "event.yaml"), "# my comment\ntimezone: Asia/Seoul\n" + EVENT_YAML);
  return { file: path.join(dir, "event.yaml"), ev: loadEvent("test-event") };
}

describe("a v2 event.yaml for the GitHub tools (MCP config unification)", () => {
  function v2OnDisk() {
    process.env.HACKATHON_OPS_HOME = home;
    const dir = path.join(home, "events", "test-event");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "event.yaml");
    writeFileSync(file, migrateV010("timezone: Asia/Seoul\n" + EVENT_YAML).yaml!);
    return file;
  }

  it("reads the converted file as the 0.1.0 file was read", () => {
    v2OnDisk();
    const v2 = loadEvent("test-event").cfg;
    const v1 = parseEventYaml("timezone: Asia/Seoul\n" + EVENT_YAML);
    expect(v2.roster).toEqual(v1.roster);
    expect(v2.github).toEqual(v1.github);
    expect(v2.repo).toEqual(v1.repo);
    expect(v2.tracks).toEqual(v1.tracks);
    expect(v2.teams).toEqual(v1.teams);
    expect(v2.schedule).toEqual({ ...v1.schedule, late_push: true }); // integrity_check.late_push
    // write_delay_ms 0 became 1000: writes stay at least a second apart in v2.
    expect([v1.write_delay_ms, v2.write_delay_ms]).toEqual([0, 1000]);
  });

  it("schedule_set writes the v2 places", () => {
    const file = v2OnDisk();
    setSchedule(loadEvent("test-event"), { track: "assignment", freeze_at: "2026-11-14 11:30" });
    setSchedule(loadEvent("test-event"), { start_at: "2026-11-13 18:00", prep_enabled: true, prep_from: "2026-11-01 00:00" });
    const text = readFileSync(file, "utf8");
    expect(text).toMatch(/assignment:[\s\S]*submit_deadline: 2026-11-14T11:30:00\+09:00/);
    expect(text).toMatch(/start: 2026-11-13T18:00:00\+09:00/);
    const cfg = loadEvent("test-event").cfg;
    expect(cfg.schedule).toMatchObject({ start_at: "2026-11-13T18:00:00+09:00", prep_enabled: true, prep_from: "2026-11-01T00:00:00+09:00" });
    expect(cfg.tracks.assignment!.freeze_at).toBe("2026-11-14T11:30:00+09:00");
  });

  it("flags no late pushes when integrity_check.late_push is off, for the event or one track, and keeps the deadline", () => {
    const file = v2OnDisk();
    const on = loadEvent("test-event").cfg;
    expect([latePushChecked(on, "assignment"), deadlineOf(on, "assignment")]).toEqual([true, "2026-11-14T09:00:00+09:00"]);
    writeFileSync(file, readFileSync(file, "utf8").replace(/integrity_check:\n\s+enabled: true/, "integrity_check:\n    enabled: true\n    late_push: { tracks: { assignment: false } }"));
    const track = loadEvent("test-event").cfg;
    expect([latePushChecked(track, "assignment"), latePushChecked(track, "hackathon"), deadlineOf(track, "assignment")]).toEqual([false, true, "2026-11-14T09:00:00+09:00"]);
    writeFileSync(file, readFileSync(file, "utf8").replace(/integrity_check:\n\s+enabled: true/, "integrity_check:\n    enabled: false"));
    expect(latePushChecked(loadEvent("test-event").cfg, "hackathon")).toBe(false);
  });

  it("asks for addons.github_ops", () => {
    const file = v2OnDisk();
    writeFileSync(file, readFileSync(file, "utf8").replace(/github_ops:\n\s+enabled: true/, "github_ops:\n    enabled: false"));
    expect(() => loadEvent("test-event")).toThrow(/addons\.github_ops/);
  });
});

describe("schedule_set", () => {
  it("reads local times in the event time zone", () => {
    expect(toEventTime("2026-11-14 10:00", "Asia/Seoul")).toBe("2026-11-14T10:00:00+09:00");
    expect(toEventTime("2026-11-04", "Asia/Seoul")).toBe("2026-11-04T00:00:00+09:00");
    expect(toEventTime("2026-11-14T01:00:00Z", "Asia/Seoul")).toBe("2026-11-14T01:00:00Z");
    expect(() => toEventTime("next friday", "Asia/Seoul")).toThrow(/not a date/);
  });

  it("toggles the preparation period and deadlines, per track too, keeping comments", () => {
    const { file, ev } = eventOnDisk();
    const out = setSchedule(ev, { prep_enabled: true, prep_from: "2026-11-04 00:00" });
    expect(out.changed).toEqual(["schedule.prep_enabled = true", "schedule.prep_from = 2026-11-04T00:00:00+09:00"]);
    expect(out.schedule.preparation).toMatchObject({ enabled: true, from: "2026-11-04T00:00:00+09:00" });

    const t = setSchedule(loadEvent("test-event"), { track: "hackathon", freeze_enabled: false });
    expect(t.schedule.tracks.hackathon).toMatchObject({ deadline_enabled: false, deadline: null });
    expect(t.schedule.tracks.assignment).toMatchObject({ deadline_enabled: true, deadline: "2026-11-14T09:00:00+09:00" });

    setSchedule(loadEvent("test-event"), { track: "assignment", freeze_at: "2026-11-14 11:30" });
    const text = readFileSync(file, "utf8");
    expect(text).toContain("# my comment");
    expect(describeSchedule(loadEvent("test-event").cfg).tracks.assignment.deadline).toBe("2026-11-14T11:30:00+09:00");
  });

  it("refuses dates in the wrong order and event-wide fields with a track", () => {
    const { ev } = eventOnDisk();
    expect(() => setSchedule(ev, { prep_enabled: true, prep_from: "2026-11-20 00:00" })).toThrow(/prep_from must be before start_at/);
    expect(() => setSchedule(ev, { freeze_at: "2026-11-01 00:00" })).toThrow(/must be after start_at/);
    expect(() => setSchedule(ev, { track: "hackathon", prep_enabled: true })).toThrow(/event-wide/);
    expect(() => setSchedule(ev, { track: "nope", freeze_enabled: false })).toThrow(/Unknown track/);
  });
});

describe("preparation period and deadline toggles in the checks", () => {
  async function withCommits() {
    const made = await makeCtx();
    made.gh.addRepo("Team02", {
      commits: [
        { sha: "late", date: "2026-11-14T00:30:00Z", author_login: "carol-gh", author_key: "carol-gh", parents: 1 },
        { sha: "prep", date: "2026-11-05T00:00:00Z", author_login: "dave-gh", author_key: "dave-gh", parents: 1 },
        { sha: "old", date: "2026-10-01T00:00:00Z", author_login: "carol-gh", author_key: "carol-gh", parents: 1 },
        { sha: "root", date: "2026-09-30T00:00:00Z", author_login: null, author_key: "x", parents: 0 },
      ],
    });
    made.gh.activity.set("Team02", [{ type: "push", timestamp: "2026-11-14T00:30:05Z", actor: "carol-gh", ref: "refs/heads/main" }]);
    return made;
  }

  it("off: everything before the start is early", async () => {
    const { ctx } = await withCommits();
    const r = (await reposActivity(ctx, { track: "assignment" })).repos[0]!;
    expect(r.by_commit_date).toMatchObject({ early: 2, preparation: null });
  });

  it("on with a start date: only commits before it are early", async () => {
    const { ctx } = await withCommits();
    ctx.ev.cfg.schedule.prep_enabled = true;
    ctx.ev.cfg.schedule.prep_from = "2026-11-04T00:00:00+09:00";
    const r = (await reposActivity(ctx, { track: "assignment" })).repos[0]!;
    expect(r.by_commit_date).toMatchObject({ early: 1, preparation: 1 });
    expect(r.flags[0]).toMatch(/before the preparation period/);
  });

  it("on without a start date: nothing before the start is flagged", async () => {
    const { ctx } = await withCommits();
    ctx.ev.cfg.schedule.prep_enabled = true;
    const r = (await reposActivity(ctx, { track: "assignment" })).repos[0]!;
    expect(r.by_commit_date).toMatchObject({ early: 0, preparation: 2 });
  });

  it("deadline off for a track: no late-push flags, locking still allowed", async () => {
    const { ctx } = await withCommits();
    ctx.ev.cfg.tracks.assignment!.freeze_enabled = false;
    const r = (await reposActivity(ctx, { track: "assignment" })).repos[0]!;
    expect(r.deadline).toBeNull();
    expect(r.flags.join(" ")).not.toMatch(/after the/);
    const plan = await createPlan(ctx, freezePlan, { track: "assignment", tag: false });
    expect(plan.warnings.join(" ")).not.toMatch(/before the deadline/);
  });

  it("warns when locking before the deadline", async () => {
    const { ctx } = await withCommits();
    ctx.now = () => new Date("2026-11-13T23:00:00Z");
    ctx.gh.repos.get("Team02")!.teamPerms.set("team02", "push");
    const plan = await createPlan(ctx, freezePlan, { track: "assignment", tag: false });
    expect(plan.warnings.join(" ")).toMatch(/Locking before the deadline \(2026-11-14T09:00:00\+09:00\)/);
  });
});

describe("roster_source_set", () => {
  it("switches to local CSV files with headers, keeps custom names, and back to a Google Sheet", async () => {
    const { setRosterSource } = await import("../src/ops/rostersource.js");
    const { file } = eventOnDisk();
    const dir = path.dirname(file);

    // The test config uses its own names ("participants", ...), which are kept.
    const local = setRosterSource("test-event", "local");
    expect(local.files_or_tabs).toEqual({ participants: "participants", assignment: "assignment", github_ids: "github_ids" });
    expect(readFileSync(path.join(dir, "assignment"), "utf8")).toBe("\uFEFF팀 번호,이메일,역할,트랙\n");
    expect(loadEvent("test-event").cfg.roster.source).toBe("local");

    expect(() => setRosterSource("test-event", "google_sheets")).toThrow(/Give the Google Sheet's link/);
    setRosterSource("test-event", "google_sheets", `https://docs.google.com/spreadsheets/d/${"1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-xy"}/edit`);
    expect(loadEvent("test-event").cfg.roster.spreadsheet_id).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-xy");
  });

  it("uses the default file and tab names when the config has the other mode's defaults", async () => {
    const { setRosterSource } = await import("../src/ops/rostersource.js");
    const { file } = eventOnDisk();
    writeFileSync(file, readFileSync(file, "utf8").replace("participants_tab: participants", "participants_tab: 웹신청"));
    expect(setRosterSource("test-event", "local").files_or_tabs.participants).toBe("participants.csv");
    expect(setRosterSource("test-event", "google_sheets", "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-xy").files_or_tabs.participants).toBe("웹신청");
  });
});
