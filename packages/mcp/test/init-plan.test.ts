// event_init_plan and notice_plan (SPEC 8.4 #7, 12.1, M3 J): the site repository and Pages, the backend through the
// fake clasp, a stop at the sheet's 연결 approval and the same plan continuing after the code is exchanged, the first
// revision in the sheet and the site; copying a past event; notices posted, edited and taken down.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { exchangeCode, operatorRequest } from "../src/google/backend-client.js";
import { operatorKey, readBinding, storeOperatorKey } from "../src/google/binding.js";
import { codeSet, type KitCode } from "../src/google/deploy.js";
import { applyPlan, createPlan, type PlanKind } from "../src/plans/engine.js";
import { initPlan } from "../src/plans/init.js";
import { noticeDrafts, noticePlan } from "../src/plans/notice.js";
import { eventCtxFor } from "../src/tools/common.js";
import { FakeGh } from "./fake-gh.js";
import { claspWebApp, fakeClasp } from "./google-fakes.js";
import { exampleHome, withoutVotes } from "./v2-helpers.js";
// @ts-expect-error: plain .mjs helpers without type declarations
import { BUILT } from "../../backend/test/helpers.mjs";
// @ts-expect-error: plain .mjs helper without type declarations
import { BASE_SCOPES } from "../../backend/src/manifest.mjs";
// @ts-expect-error: plain .mjs build script without type declarations
import { writeKit } from "../../site/scripts/build.mjs";

const EVENT = "example-2027";
const built = BUILT as Record<string, string>;
const CODE: KitCode = codeSet("0.3.0", ["Core.gs", "Rules.gs", "Build.gs", "appsscript.json"].map((name) => ({ name, source: built[name]! })), BASE_SCOPES);
let kitDir: string;
beforeAll(async () => {
  kitDir = mkdtempSync(path.join(tmpdir(), "site-kit-"));
  await writeKit(kitDir);
});
afterAll(() => rmSync(kitDir, { recursive: true, force: true }));

let home: string;
let gh: FakeGh;
let clasp: ReturnType<typeof fakeClasp>;
beforeEach(() => {
  home = withoutVotes(exampleHome());
  process.env.HACKATHON_OPS_HOME = home;
  process.env.HACKATHON_OPS_NO_KEYCHAIN = "1";
  process.env.HACKATHON_OPS_OPERATOR = "tester";
  gh = new FakeGh();
  gh.org = "example-hackathon-org";
  clasp = fakeClasp();
});
afterEach(() => {
  for (const k of ["HACKATHON_OPS_HOME", "HACKATHON_OPS_NO_KEYCHAIN", "HACKATHON_OPS_OPERATOR"]) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

type Planned = { plan_id: string | null; confirm_code?: string; changes: { op: string; summary: string }[]; warnings: string[] };
type Applied = { status: string; applied: { op: string; note?: string }[]; failed?: { op: string; error: string } };
const ctx = async (event = EVENT) => ({ ...(await eventCtxFor(event, undefined, true)), clasp: clasp.runner, code: () => CODE, site: { gh, kitDir } });
async function run<I>(kind: PlanKind<I, string, never>, input: I, event = EVENT) {
  const k = kind as unknown as PlanKind<I, string, Awaited<ReturnType<typeof ctx>>>;
  const p = (await createPlan(await ctx(event), k, input)) as Planned;
  return { p, apply: async () => (await applyPlan(await ctx(event), k, p.plan_id!, p.confirm_code)) as Applied };
}
const files = () => gh.files.get("example-2027")!;

describe("event_init_plan", () => {
  it("makes the site and the backend, stops for the 연결 approval, then writes revision 1 with the same plan", async () => {
    const google = await claspWebApp(clasp);
    try {
      const { p, apply } = await run(initPlan, {});
      expect(p.changes.map((c) => c.op)).toEqual(["site_repo", "pages", "project", "push", "version", "deploy", "health", "first_revision"]);
      google.web.setState("unauthorized");
      const first = await apply();
      expect(first.status).toBe("partial");
      expect(first.applied.find((a) => a.op === "health")!.note).toMatch(/Not approved yet/);
      expect(first.failed).toMatchObject({ op: "first_revision" });
      expect(first.failed!.error).toMatch(/not connected on this PC[\s\S]*setup_wizard action google/);
      const b = readBinding(EVENT)!;
      expect(b.site).toEqual({ repo: "example-hackathon-org/example-2027", branch: "main", url: "https://example-hackathon-org.github.io/example-2027/" });
      expect(gh.repos.get("example-2027")!.private).toBe(false);

      // The operator approves in the sheet and enters the code (what setup_wizard action google does).
      google.web.setState("ok");
      const { operator, key } = await exchangeCode(b.web_app_url!, google.menuCode());
      storeOperatorKey(EVENT, "tester", operator, key);
      const second = await apply();
      expect(second.status).toBe("done");
      expect(second.applied.map((a) => a.op)).toEqual(["first_revision"]);
      const sheet = await operatorRequest(b.web_app_url!, operatorKey(EVENT, "tester")!, { type: "config_get" });
      expect(sheet.revision).toBe(1);
      expect(JSON.parse(files().get("event.json")!)).toMatchObject({ revision: 1, config_hash: sheet.public_hash });
      expect(files().get("index.html")).toContain(`data-endpoint="${b.web_app_url}"`);
      expect(files().get("index.html")).toContain('content="https://example-hackathon-org.github.io/example-2027/"');
      expect((await run(initPlan, {})).p).toMatchObject({ plan_id: null, changes: [] });
    } finally {
      await google.close();
    }
  });

  it("copies a past event under a new id first, and refuses a new event without a config or a source", async () => {
    const { p, apply } = await run(initPlan, { from_event: EVENT }, "example-2028");
    expect(p.changes.map((c) => c.op)).toEqual(["copy_config"]);
    expect((await apply()).status).toBe("done");
    expect(readFileSync(path.join(home, "events", "example-2028", "event.yaml"), "utf8")).toMatch(/^  id: example-2028$/m);
    await expect(run(initPlan, {}, "example-2029")).rejects.toThrow(/setup_wizard action init[\s\S]*from_event/);
    expect(existsSync(path.join(home, "events", "example-2027", "binding.json"))).toBe(false);
  });

  it("refuses the D99 add-ons before making anything", async () => {
    rmSync(home, { recursive: true, force: true });
    home = exampleHome();
    process.env.HACKATHON_OPS_HOME = home;
    await expect(run(initPlan, {})).rejects.toThrow(/popular_vote[\s\S]*D99/);
    expect(gh.calls).not.toContain("createRepo");
  });
});

describe("notice_plan", () => {
  it("posts, edits and takes down a notice with one commit each, and needs a site", async () => {
    await expect(run(noticePlan, { action: "post", title: "t", body: "b" })).rejects.toThrow(/no site yet[\s\S]*event_init_plan/);
    gh.addRepo("example-2027", { private: false });
    const { writeBinding } = await import("../src/google/binding.js");
    writeBinding(EVENT, { site: { repo: "example-hackathon-org/example-2027", branch: "main", url: "https://example-hackathon-org.github.io/example-2027/" } });

    const post = await run(noticePlan, { action: "post", title: "참가 신청 안내", body: "신청은 다음 주에 열립니다." });
    expect(post.p.changes[0]!.summary).toMatch(/공지 "참가 신청 안내"를 올립니다/);
    expect((await post.apply()).status).toBe("done");
    const [n] = JSON.parse(files().get("notices.json")!) as { id: string; title: string; at: string }[];
    expect(n).toMatchObject({ title: "참가 신청 안내", at: expect.stringMatching(/^\d{4}-/) });

    await (await run(noticePlan, { action: "edit", id: n!.id, title: "참가 신청 안내(수정)", body: "신청은 월요일에 열립니다." })).apply();
    expect(JSON.parse(files().get("notices.json")!)[0]).toMatchObject({ id: n!.id, title: "참가 신청 안내(수정)", at: n!.at });
    await expect(run(noticePlan, { action: "remove", id: "nope" })).rejects.toThrow(/No notice "nope"/);
    await (await run(noticePlan, { action: "remove", id: n!.id })).apply();
    expect(JSON.parse(files().get("notices.json")!)).toEqual([]);
    expect(gh.calls.filter((c) => c === "commit:notices.json (simple-hackathon-ops)")).toHaveLength(3);
  });

  it("drafts the stage-change notices still ahead, with the time to post each", () => {
    const { drafts } = noticeDrafts(EVENT, new Date("2027-03-18T00:00:00+09:00"));
    expect(drafts.map((d) => d.title)).toEqual(["내일 일정: 1차 · 팀 발표와 교육", "내일 일정: 2차 · 연사와 멘토링", "제출 마감 3일 전입니다", "Example Hackathon 2027 내일 시작", "결과를 발표합니다"]);
    expect(drafts[0]).toMatchObject({ post_at: "2027-03-24T10:00:00.000Z", body: expect.stringMatching(/3월 25일[\s\S]*예시관 101호에서 1차/) });
  });
});
