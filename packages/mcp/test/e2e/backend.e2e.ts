// M3 I: with the bundle alone, backend_plan create -> plan_apply (the person approves in the prompt) -> the fake
// sheet's menu 연결 -> the code on setup_wizard action google's page -> doctor section backend passes health and the
// sha256 of dist/backend/ against dist/SHA256SUMS. clasp is the fake clasp and the web app runs what it deployed.
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { exampleHome, PKG, startServer } from "./harness.js";
import { claspWebApp } from "../google-fakes.js";
// @ts-expect-error: plain .mjs test helper without type declarations
import { readState, writeState } from "../fake-clasp.mjs";

const EVENT = "example-2027";
const stateOf = (html: string) => html.match(/name="state" value="([\w-]+)"/)![1]!;

describe("backend_plan in the bundle", () => {
  it.each(["2025", "2026"] as const)("creates, deploys and connects the backend, and doctor passes health and sha256 (%s protocol)", async (era) => {
    const home = exampleHome();
    const yaml = path.join(home, "events", EVENT, "event.yaml");
    // popular_vote is not in this kit yet (D99), so the backend of the reference example would be refused.
    writeFileSync(yaml, readFileSync(yaml, "utf8").replace(/  popular_vote: .*\n/, "").replace(/  formula: .*\n/, '  formula: "judge"\n'));
    const claspHome = mkdtempSync(path.join(tmpdir(), "fake-clasp-e2e-"));
    writeState(claspHome, readState(claspHome));
    const google = await claspWebApp({ state: () => readState(claspHome) });
    const server = await startServer({
      era,
      home,
      elicitation: "accept",
      env: { E2E_FAKE_CLASP: path.join(PKG, "test", "fake-clasp.mjs"), FAKE_CLASP_HOME: claspHome, E2E_FAKE_GOOGLE: google.web.base },
    });
    try {
      const plan = await server.call("backend_plan", { event: EVENT });
      expect(plan.json.changes.map((c: { op: string }) => c.op)).toEqual(["project", "push", "version", "deploy", "health"]);
      expect(plan.json).toMatchObject({ approval: "operator_prompt", info: { code: { kit: expect.any(String) } } });

      const applied = await server.call("plan_apply", { event: EVENT, plan_id: plan.json.plan_id });
      expect(applied.json).toMatchObject({ status: "done", approval: "operator_prompt" });
      expect(server.prompts.at(-1)!.message).toMatch(/backend 계획[\s\S]*Apps Script 프로젝트 만들기/);
      const binding = JSON.parse(readFileSync(path.join(home, "events", EVENT, "binding.json"), "utf8"));
      expect(binding).toMatchObject({ provisioning_mode: "tier1", script_id: "script-0001", deployed_version: 1 });

      // Not connected yet: doctor says so.
      const before = await server.call("doctor", { event: EVENT, section: "backend" });
      expect(before.json).toMatchObject({ bound: true, health: { ok: true, setup: false }, sha256: { match: true }, operator_key: null });

      const wizard = await server.call("setup_wizard", { action: "google", event: EVENT });
      const page = await fetch(wizard.json.url).then((r) => r.text());
      expect(page).not.toContain('name="web_app_url"');
      const done = await fetch(`${wizard.json.url}connect`, { method: "POST", body: new URLSearchParams({ state: stateOf(page), code: google.menuCode() }) });
      expect(done.status).toBe(200);

      const after = await server.call("doctor", { event: EVENT, section: "backend" });
      expect(after.json).toMatchObject({
        health: { ok: true, script_id_matches: true, setup: true, operator_keys: true, missing_scopes: [] },
        sha256: { match: true, files: { "Core.gs": "match", "Rules.gs": "match" } },
        operator_request: "ok",
        operator_key: "secrets.env",
        problems: [],
      });
      expect((await server.call("backend_plan", { event: EVENT, action: "upgrade" })).json.plan_id).toBeNull();

      // M3 K: an applicant in the event sheet, accepted with participants_plan action status. The participant's /me/
      // reading the status is tested in packages/backend (participant.test.mjs).
      const tab = google.gas.sheets.get("participants")!;
      tab.appendRow(["kim@example.com", "applied", "hackathon", JSON.stringify({ 성함: "김예시" }), "{}", "t", "t", "n", "sub-kim"]);
      const select = await server.call("participants_plan", { event: EVENT, action: "status", status: "accepted", emails: ["kim@example.com"] });
      expect(select.json.changes[0].summary).toMatch(/1명의 선발 상태를 합격/);
      expect(select.text).not.toContain("kim@");
      expect((await server.call("plan_apply", { event: EVENT, plan_id: select.json.plan_id })).json.status).toBe("done");
      expect(tab.getDataRange().getValues()[1]![1]).toBe("accepted");
    } finally {
      await server.close();
      await google.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
