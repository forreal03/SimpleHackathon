// A person approves every apply (SPEC 12.2): through the server's own prompt (MCP elicitation) when the client
// supports it, otherwise through the confirm code, with the result and the audit log saying it was not verified.
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyPlan, createPlan, type Approval } from "../src/plans/engine.js";
import { teamsPlan } from "../src/plans/teams.js";
import { liftedDeadlines } from "../src/ops/schedule.js";
import { parseEventYaml } from "../src/config/load.js";
import { ADDON_TOOLS, createServer, OLD_TOOL_NAMES } from "../src/server.js";
import { EVENT_YAML, makeCtx } from "./helpers.js";
import { connectTo, exampleHome } from "./v2-helpers.js";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

type Planned = { plan_id: string; confirm_code?: string; approval: string; approval_note?: string; next: string };

function approver(answer: Approval | Error) {
  const asked: string[] = [];
  return {
    asked,
    approver: {
      async ask(message: string) {
        asked.push(message);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  };
}

describe("apply with the server's own approval prompt", () => {
  it("gives the model no confirm code and applies only after the person approves", async () => {
    const { ctx, gh } = await makeCtx();
    const a = approver("approved");
    ctx.approver = a.approver;
    const p = (await createPlan(ctx, teamsPlan, {})) as unknown as Planned;
    expect(p.confirm_code).toBeUndefined();
    expect(JSON.stringify(p)).not.toMatch(/TEAMS-\d{4}/);
    expect(p.approval).toBe("operator_prompt");

    const r = await applyPlan(ctx, teamsPlan, p.plan_id);
    expect(r).toMatchObject({ status: "done", approval: "operator_prompt" });
    expect(a.asked).toHaveLength(1);
    expect(a.asked[0]).toContain(p.plan_id);
    expect(a.asked[0]).toContain("Create secret team");
    expect(gh.teams.length).toBeGreaterThan(0);
    expect(ctx.db.queryAudit({ tool: "teams:approve", limit: 5 })).toMatchObject([{ result: "approved", detail: { via: "elicitation" } }]);
  });

  it.each([
    ["declined", /operator declined/],
    ["cancelled", /not shown/],
  ] as const)("changes nothing when the person %s", async (answer, message) => {
    const { ctx, gh } = await makeCtx();
    ctx.approver = approver(answer).approver;
    const p = (await createPlan(ctx, teamsPlan, {})) as unknown as Planned;
    await expect(applyPlan(ctx, teamsPlan, p.plan_id, "ignored")).rejects.toThrow(message);
    expect(gh.teams).toHaveLength(0);
    expect(gh.invitations).toHaveLength(0);
    expect(ctx.db.getPlan(p.plan_id)?.status).toBe("pending");
    expect(ctx.db.queryAudit({ tool: "teams:approve", limit: 5 })).toMatchObject([{ result: answer }]);
  });

  it("changes nothing when the prompt fails", async () => {
    const { ctx, gh } = await makeCtx();
    ctx.approver = approver(new Error("timed out")).approver;
    const p = (await createPlan(ctx, teamsPlan, {})) as unknown as Planned;
    await expect(applyPlan(ctx, teamsPlan, p.plan_id)).rejects.toThrow(/could not be shown.*timed out/);
    expect(gh.teams).toHaveLength(0);
  });
});

describe("apply without elicitation (confirm code)", () => {
  it("says in the plan, the result and the audit log that no person's approval was verified", async () => {
    const { ctx } = await makeCtx();
    const p = (await createPlan(ctx, teamsPlan, {})) as unknown as Planned;
    expect(p.confirm_code).toMatch(/^TEAMS-\d{4}$/);
    expect(p).toMatchObject({ approval: "confirm_code_unverified" });
    expect(p.approval_note).toMatch(/cannot check that a person approved/);
    await expect(applyPlan(ctx, teamsPlan, p.plan_id)).rejects.toThrow(/confirm_code is required/);

    const r = await applyPlan(ctx, teamsPlan, p.plan_id, p.confirm_code);
    expect(r).toMatchObject({ status: "done", approval: "confirm_code_unverified" });
    expect(ctx.db.queryAudit({ tool: "teams:approve", limit: 5 })).toMatchObject([{ result: "unverified", detail: { via: "confirm_code" } }]);
  });
});

describe("schedule changes that lift a deadline", () => {
  const cfg = parseEventYaml(EVENT_YAML);
  const edited = (patch: string) => parseEventYaml(EVENT_YAML + patch);

  it("are turning it off, removing it or moving it earlier, not pushing it later", () => {
    expect(liftedDeadlines(cfg, cfg)).toEqual([]);
    expect(liftedDeadlines(cfg, edited('  freeze_enabled: false\n')).map((l) => l.scope)).toEqual(["(event)", "hackathon", "assignment"]);
    const later = parseEventYaml(EVENT_YAML.replace(/(schedule:[\s\S]*freeze_at: )"2026-11-14T10:00:00\+09:00"/, '$1"2026-11-15T10:00:00+09:00"'));
    expect(liftedDeadlines(cfg, later)).toEqual([]);
    const earlier = parseEventYaml(EVENT_YAML.replace('freeze_at: "2026-11-14T09:00:00+09:00"', 'freeze_at: "2026-11-14T08:00:00+09:00"'));
    expect(liftedDeadlines(cfg, earlier)).toEqual([{ scope: "assignment", before: "2026-11-14T09:00:00+09:00", after: "2026-11-14T08:00:00+09:00" }]);
  });
});

describe("the server's tools", () => {
  const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-approval-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  const connect = (elicitation: "approve" | "decline" | null, era: "2025" | "2026" = "2025") => connectTo(home, elicitation, era);

  // Written directly (not with event_init, whose example file is copied in only by the build).
  function newEvent(id: string) {
    const dir = path.join(home, "events", id);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "event.yaml");
    writeFileSync(file, "timezone: Asia/Seoul\n" + EVENT_YAML.replace("event_id: test-event", `event_id: ${id}`));
    return file;
  }

  it("has one apply tool, and only it needs a person", async () => {
    const { client } = await connect(null);
    const { tools } = await client.listTools();
    const marked = tools.filter((t) => t._meta?.["anthropic/requiresUserInteraction"] === true).map((t) => t.name);
    expect(marked).toEqual(["plan_apply"]);
    expect(tools.find((t) => t.name === "plan_apply")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it.each(["2025", "2026"] as const)("asks the person when plan_apply applies a privacy_plan (%s protocol)", async (era) => {
    const { call, prompts } = await connect("approve", era);
    newEvent(`approve-yes-${era}`);
    const plan = await call("privacy_plan", { event: `approve-yes-${era}` });
    expect(plan.json.confirm_code).toBeUndefined();
    const done = await call("plan_apply", { event: `approve-yes-${era}`, plan_id: plan.json.plan_id });
    expect(done.json).toMatchObject({ status: "done", approval: "operator_prompt" });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("event_close");
  });

  it.each(["2025", "2026"] as const)("does not apply when the person declines (%s protocol)", async (era) => {
    const { call } = await connect("decline", era);
    newEvent(`approve-no-${era}`);
    const plan = await call("privacy_plan", { event: `approve-no-${era}` });
    const res = await call("plan_apply", { event: `approve-no-${era}`, plan_id: plan.json.plan_id });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/Not applied/);
  });

  it("does not count an approval the client made up without showing the prompt", async () => {
    newEvent("approve-forged");
    const { call } = await connect(null);
    const plan = await call("privacy_plan", { event: "approve-forged" });
    // A 2026 client that answers nothing itself and sends an "accept" with a requestState the server never issued.
    const client = new Client({ name: "forger", version: "0.0.0" }, { capabilities: { elicitation: {} }, versionNegotiation: { mode: { pin: "2026-07-28" } }, inputRequired: { autoFulfill: false } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    serveStdio(() => createServer(), { transport: a });
    await client.connect(b);
    const accept = { approve: { action: "accept", content: { approve: true } } };
    for (const requestState of ["made-up", undefined]) {
      const res = await client
        .callTool({ name: "plan_apply", arguments: { event: "approve-forged", plan_id: plan.json.plan_id }, inputResponses: accept, ...(requestState ? { requestState } : {}) } as never)
        .catch((e: unknown) => e);
      expect(JSON.stringify(res)).not.toContain('\\"status\\": \\"done\\"');
    }
    // Still pending: applying it the ordinary way works.
    const done = await call("plan_apply", { event: "approve-forged", plan_id: plan.json.plan_id, confirm_code: plan.json.confirm_code });
    expect(done.json).toMatchObject({ status: "done" });
  });

  it("falls back to the confirm code and says so", async () => {
    const { call } = await connect(null);
    newEvent("approve-code");
    const plan = await call("privacy_plan", { event: "approve-code" });
    expect(plan.json).toMatchObject({ approval: "confirm_code_unverified" });
    const done = await call("plan_apply", { event: "approve-code", plan_id: plan.json.plan_id, confirm_code: plan.json.confirm_code });
    expect(done.json).toMatchObject({ status: "done", approval: "confirm_code_unverified" });
  });

  it("plans event_plan action schedule when it turns a deadline off, and writes later deadlines right away", async () => {
    const { call } = await connect(null);
    const file = newEvent("approve-schedule");
    const later = await call("event_plan", { event: "approve-schedule", action: "schedule", freeze_enabled: true, freeze_at: "2030-01-01 10:00" });
    expect(later.json.changed).toContain("schedule.freeze_at = 2030-01-01T10:00:00+09:00");

    const off = await call("event_plan", { event: "approve-schedule", action: "schedule", freeze_enabled: false });
    expect(off.json.plan_id).toMatch(/^pln_/);
    expect(off.json.warnings.join("\n")).toMatch(/going public is refused for those repos and for every other track/);
    expect(readFileSync(file, "utf8")).not.toMatch(/freeze_enabled: false/);

    const applied = await call("plan_apply", { event: "approve-schedule", plan_id: off.json.plan_id, confirm_code: off.json.confirm_code });
    expect(applied.json).toMatchObject({ status: "done" });
    expect(readFileSync(file, "utf8")).toMatch(/freeze_enabled: false/);
  });

  it("checks each call against the chosen action and names arguments that do not belong", async () => {
    const { call } = await connect(null);
    newEvent("surface-args");
    const stray = await call("event_plan", { event: "surface-args", freeze_enabled: false });
    expect(stray.isError).toBe(true);
    expect(stray.text).toMatch(/freeze_enabled does not apply to event_plan without action/);
    const missing = await call("teams_plan", { event: "surface-args", action: "move_member" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/login/);
  });

  it("lists every 0.2.0 tool name in the instructions", async () => {
    const { client } = await connect(null);
    const instructions = client.getInstructions() ?? "";
    for (const old of Object.keys(OLD_TOOL_NAMES)) if (!old.endsWith("_apply")) expect(instructions, old).toContain(old);
    expect(instructions).toContain("every *_apply");
    expect(instructions.length).toBeLessThanOrEqual(4096);
    const { tools } = await client.listTools();
    expect(tools.length).toBeLessThanOrEqual(20);
    for (const { tool } of Object.values(OLD_TOOL_NAMES)) if (!Object.hasOwn(ADDON_TOOLS, tool)) expect(tools.map((t) => t.name)).toContain(tool);
  });

  it("keeps the descriptions within MCP-7 with the default tools and with every add-on tool on", async () => {
    // MCP-7: what a client loads up front to pick a tool, the tool descriptions and every argument description in
    // the input schemas, stays within 4,096 characters together and 800 per tool (details: hackathon://guide/tools).
    // The add-on tools (ADD-6) are loaded up front too, so the largest set counts: an event that turns them all on.
    const argText = (schema: unknown): number => {
      if (!schema || typeof schema !== "object") return 0;
      return Object.entries(schema).reduce((n, [k, v]) => n + (k === "description" && typeof v === "string" ? v.length : argText(v)), 0);
    };
    const loaded = async (c: Client) => (await c.listTools()).tools.map((t) => ({ name: t.name, chars: (t.description ?? "").length + argText(t.inputSchema) }));
    const all = exampleHome();
    const file = path.join(all, "events", "example-2027", "event.yaml");
    const on = Object.values(ADDON_TOOLS).map((addon) => `  ${addon}: { enabled: true }\n`).join("");
    writeFileSync(file, readFileSync(file, "utf8").replace("  github_ops: { enabled: true }\n", `  github_ops: { enabled: true }\n${on}`));
    const defaults = await loaded((await connect(null)).client);
    const largest = await connectTo(all);
    try {
      const sets = { default: defaults, "every add-on": await loaded(largest.client) };
      expect(sets["every add-on"]).toHaveLength(sets.default.length + Object.keys(ADDON_TOOLS).length);
      for (const [set, tools] of Object.entries(sets)) {
        expect(tools.reduce((n, t) => n + t.chars, 0), set).toBeLessThanOrEqual(4096);
        for (const t of tools) expect(t.chars, `${set}: ${t.name}`).toBeLessThanOrEqual(800);
      }
    } finally {
      largest.restore();
      rmSync(all, { recursive: true, force: true });
    }
  });
});

describe("add-on tools (ADD-6)", () => {
  it("are listed only while an event turns the add-on on, and the client hears when that changes", async () => {
    const home = exampleHome();
    const { client, call, restore } = await connectTo(home);
    try {
      const changed: number[] = [];
      client.setNotificationHandler("notifications/tools/list_changed", async () => void changed.push(Date.now()));
      const names = async () => (await client.listTools()).tools.map((t) => t.name);
      expect(await names()).toHaveLength(16);
      expect(await names()).not.toContain("repo_activity");
      await expect(client.callTool({ name: "repo_activity", arguments: { event: "example-2027" } })).rejects.toThrow(/disabled/);

      const file = path.join(home, "events", "example-2027", "event.yaml");
      const before = readFileSync(file, "utf8");
      writeFileSync(file, before.replace("  github_ops: { enabled: true }\n", "  github_ops: { enabled: true }\n  integrity_check: { enabled: true }\n  apps_review: { enabled: true }\n"));
      await call("setup_status", {});
      await vi.waitFor(() => expect(changed.length).toBeGreaterThan(0));
      expect(await names()).toEqual(expect.arrayContaining(["repo_activity", "apps_review_plan"]));
      expect(await names()).toHaveLength(18);

      const heard = changed.length;
      await call("setup_status", {});
      expect(changed.length).toBe(heard); // nothing changed, nothing sent
      writeFileSync(file, before);
      await call("setup_status", {});
      await vi.waitFor(() => expect(changed.length).toBeGreaterThan(heard));
      expect(await names()).toHaveLength(16);
    } finally {
      restore();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
