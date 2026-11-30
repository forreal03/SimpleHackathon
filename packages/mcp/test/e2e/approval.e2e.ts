// B4: event_plan -> plan_apply needs a person on every path (SPEC 12.2, MCP-3): the server's own prompt through
// elicitation (2025 server-to-client request, 2026-07-28 input_required), or the confirm code for a client without
// elicitation, which five wrong codes invalidate. The applied revision only appears after an approval, and the audit
// log says how each apply was approved.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { exampleHome, startServer, type Answer } from "./harness.js";

const EVENT = "example-2027";
const appliedFile = (home: string) => path.join(home, "events", EVENT, "applied", "_config.json");
const revision = (home: string) => (existsSync(appliedFile(home)) ? JSON.parse(readFileSync(appliedFile(home), "utf8")).revision : null);
type Server = Awaited<ReturnType<typeof startServer>>;

async function expectPlanApplyNeedsPerson(server: Server) {
  const { tools } = await server.client.listTools();
  const apply = tools.find((t) => t.name === "plan_apply")!;
  expect(apply._meta?.["anthropic/requiresUserInteraction"]).toBe(true);
  expect(apply.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
}

/** The audit rows of the event plan's approval and apply, oldest first. */
async function auditOf(server: Server, planId: string) {
  const rows = (await server.call("status", { event: EVENT, section: "audit" })).json as { tool: string; plan_id: string | null; result: string; detail?: { via?: string } }[];
  return rows.filter((r) => r.plan_id === planId).reverse().map((r) => `${r.tool} ${r.result}${r.detail?.via ? ` ${r.detail.via}` : ""}`);
}

describe("plan_apply with a client that shows the approval prompt", () => {
  it.each(["2025", "2026"] as const)("applies only on accept with approve on; decline, cancel and approve off change nothing (%s protocol)", async (era) => {
    const answers: Answer[] = ["decline", "cancel", "accept-unchecked", "accept"];
    const server = await startServer({ home: exampleHome(), era, elicitation: () => answers.shift()! });
    try {
      await expectPlanApplyNeedsPerson(server);
      const plan = await server.call("event_plan", { event: EVENT });
      expect(plan.json).toMatchObject({ approval: "operator_prompt", changes: [{ op: "write_revision", target: "revision 1" }] });
      expect(plan.json.confirm_code).toBeUndefined();
      expect(plan.text).not.toMatch(/"[A-Z]+-\d{4}"/);
      const apply = () => server.call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id });

      expect((await apply()).text).toMatch(/^Not applied: the operator declined\. Nothing changed\./);
      expect(revision(server.home)).toBeNull();
      expect((await apply()).text).toMatch(/^Not applied: the operator closed the approval prompt, or it was not shown\. Nothing changed\./);
      expect(revision(server.home)).toBeNull();
      expect((await apply()).text).toMatch(/^Not applied: the operator declined\./);
      expect(revision(server.home)).toBeNull();

      const done = await apply();
      expect(done.json).toMatchObject({ status: "done", approval: "operator_prompt", applied: [{ op: "write_revision", target: "revision 1" }] });
      expect(revision(server.home)).toBe(1);

      expect(server.prompts).toHaveLength(4);
      expect(server.prompts[0]!.message).toContain(`${EVENT} 대회의 event 계획(${plan.json.plan_id})을 적용할까요?`);
      expect(server.prompts[0]!.message).toContain("AI 모델은 대신 답할 수 없습니다");
      expect(server.prompts[0]!.requestedSchema).toMatchObject({ properties: { approve: { type: "boolean" } }, required: ["approve"] });
      expect(await auditOf(server, plan.json.plan_id)).toEqual([
        "event:plan planned",
        "event:approve declined elicitation",
        "event:approve cancelled elicitation",
        "event:approve declined elicitation",
        "event:approve approved elicitation",
        "event:apply ok",
      ]);
    } finally {
      await server.close();
    }
  });
});

describe("plan_apply on the 2026-07-28 input_required path, answered by hand", () => {
  it("returns the prompt as input_required, writes nothing until the answer, and binds the answer to that prompt", async () => {
    const server = await startServer({ home: exampleHome(), era: "2026", elicitation: "accept", manualInput: true });
    try {
      const plan = await server.call("event_plan", { event: EVENT });
      const args = { event: EVENT, plan_id: plan.json.plan_id };
      const raw = (extra: Record<string, unknown> = {}) =>
        server.client.callTool({ name: "plan_apply", arguments: args, ...extra } as never, { allowInputRequired: true } as never) as Promise<Record<string, any>>;

      const asked = await raw();
      expect(asked.resultType).toBe("input_required");
      expect(asked.inputRequests.approve).toMatchObject({ method: "elicitation/create", params: { mode: "form", requestedSchema: { required: ["approve"] } } });
      expect(asked.inputRequests.approve.params.message).toContain(plan.json.plan_id);
      expect(asked.requestState).toEqual(expect.any(String));
      expect(revision(server.home)).toBeNull();

      const accept = { approve: { action: "accept", content: { approve: true } } };
      // An answer with a made-up requestState, or none, is not an approval: the prompt comes back.
      for (const requestState of ["made-up", undefined]) {
        const forged = await raw({ inputResponses: accept, ...(requestState ? { requestState } : {}) });
        expect(forged.resultType).toBe("input_required");
        expect(revision(server.home)).toBeNull();
      }
      const declined = await raw({ inputResponses: { approve: { action: "decline" } }, requestState: asked.requestState });
      expect(declined.isError).toBe(true);
      expect(declined.content[0].text).toMatch(/^Not applied: the operator declined/);
      expect(revision(server.home)).toBeNull();

      const again = await raw();
      const done = await raw({ inputResponses: accept, requestState: again.requestState });
      expect(JSON.parse(done.content[0].text)).toMatchObject({ status: "done", approval: "operator_prompt" });
      expect(revision(server.home)).toBe(1);
      expect(await auditOf(server, plan.json.plan_id)).toEqual(["event:plan planned", "event:approve declined elicitation", "event:approve approved elicitation", "event:apply ok"]);
    } finally {
      await server.close();
    }
  });
});

describe("plan_apply with a client without elicitation", () => {
  it.each(["2025", "2026"] as const)("falls back to the confirm code, says nobody's approval was verified, and invalidates the plan after 5 wrong codes (%s protocol)", async (era) => {
    const server = await startServer({ home: exampleHome(), era, elicitation: null });
    try {
      await expectPlanApplyNeedsPerson(server);
      const plan = await server.call("event_plan", { event: EVENT });
      expect(plan.json).toMatchObject({ approval: "confirm_code_unverified", confirm_code: expect.stringMatching(/^[A-Z]+-\d{4}$/) });
      expect(plan.json.approval_note).toMatch(/cannot check that a person approved/);
      const apply = (confirm_code?: string) => server.call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id, ...(confirm_code ? { confirm_code } : {}) });

      expect((await apply()).text).toMatch(/^confirm_code is required/);
      const wrong = plan.json.confirm_code.replace(/\d{4}$/, (d: string) => String((Number(d) + 1) % 10000).padStart(4, "0"));
      for (let left = 4; left >= 1; left--) expect((await apply(wrong)).text).toContain(`(${left} attempt(s) left`);
      expect((await apply(wrong)).text).toMatch(/invalidated after 5 wrong confirm codes/);
      // Even the right code no longer works for this plan.
      expect((await apply(plan.json.confirm_code)).text).toMatch(/invalidated after 5 wrong confirm codes/);
      expect(revision(server.home)).toBeNull();
      expect(await auditOf(server, plan.json.plan_id)).toEqual([
        "event:plan planned",
        ...Array(5).fill("event:approve wrong_code confirm_code"),
        "event:approve invalidated confirm_code",
      ]);

      const next = await server.call("event_plan", { event: EVENT });
      const done = await server.call("plan_apply", { event: EVENT, plan_id: next.json.plan_id, confirm_code: next.json.confirm_code.toLowerCase() });
      expect(done.json).toMatchObject({ status: "done", approval: "confirm_code_unverified", approval_note: expect.stringMatching(/cannot check/) });
      expect(revision(server.home)).toBe(1);
      expect(await auditOf(server, next.json.plan_id)).toEqual(["event:plan planned", "event:approve unverified confirm_code", "event:apply ok"]);
    } finally {
      await server.close();
    }
  });
});
