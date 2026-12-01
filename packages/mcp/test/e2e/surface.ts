// The tool surface every e2e start must show (SPEC 12.4, MCP-9): 14 tools, or 16 when an event turns on the
// add-ons integrity_check and apps_review (ADD-6), with the input schemas of tools.expected.json, only plan_apply asking for a person, and the 0.2.0 -> 0.3.0 name table in the instructions.
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import { PKG } from "./harness.js";

export const VERSION: string = JSON.parse(readFileSync(path.join(PKG, "package.json"), "utf8")).version;
export const EXPECTED_FILE = path.join(PKG, "test", "e2e", "tools.expected.json");

/** Each 0.2.0 tool and the 0.3.0 tool that does its job now (written out here, not read from the source). */
export const OLD_TO_NEW: Record<string, string> = {
  event_init: "setup_wizard", roster_source_set: "setup_wizard", org_check: "doctor", roster_sources: "doctor",
  status_report: "status", teams_list: "status", reviewers_list: "status", audit_query: "status",
  schedule_get: "event_get", schedule_set: "event_plan", github_handles_check: "participants_plan",
  roster_sync: "teams_plan", team_move_member: "teams_plan", org_settings_plan: "repos_plan", repos_freeze: "repos_plan",
  repos_visibility_plan: "repos_plan", reviewers_plan: "repos_plan", reviewer_set: "repos_plan", reviewer_remove: "repos_plan",
  repos_activity: "repo_activity", apps_list: "apps_review_plan", app_review: "apps_review_plan", app_decide: "apps_review_plan",
  apps_drift: "apps_review_plan", app_requests_ingest: "apps_review_plan", event_close: "privacy_plan",
  org_settings_apply: "plan_apply", teams_apply: "plan_apply", repos_apply: "plan_apply", repos_visibility_apply: "plan_apply",
  reviewers_apply: "plan_apply",
};

/** What tools/list says, reduced to the parts a client relies on. */
export async function surfaceOf(client: Client) {
  const { tools } = await client.listTools();
  return tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema, ...(t._meta ? { _meta: t._meta } : {}) }));
}

/** Add-on tools (ADD-6), written out here: listed only while an event of the work folder turns the add-on on. */
export const ADDON_TOOLS = ["repo_activity", "apps_review_plan"];

export async function expectSurface(client: Client, addons = false) {
  expect(client.getServerVersion()?.version).toBe(VERSION);
  const surface = await surfaceOf(client);
  expect(surface).toHaveLength(addons ? 18 : 16);
  const expected = JSON.parse(readFileSync(EXPECTED_FILE, "utf8")) as { name: string }[];
  expect(surface).toEqual(addons ? expected : expected.filter((t) => !ADDON_TOOLS.includes(t.name)));
  expect(surface.filter((t) => t._meta?.["anthropic/requiresUserInteraction"] === true).map((t) => t.name)).toEqual(["plan_apply"]);

  const instructions = client.getInstructions() ?? "";
  const table = instructions.slice(instructions.indexOf("0.2.0 names -> 0.3.0:"));
  expect(table.length).toBeLessThan(instructions.length);
  const entries = table.slice(table.indexOf(":") + 1, table.indexOf("\n\n")).replace(/\s+/g, " ").split(";");
  for (const [old, now] of Object.entries(OLD_TO_NEW)) {
    if (old.endsWith("_apply")) continue;
    const entry = entries.find((e) => new RegExp(`(^|[ ,])${old}[ ,]`).test(e));
    expect(entry, `${old} in the name table`).toBeDefined();
    expect(entry, `${old} -> ${now}`).toMatch(new RegExp(`[ ,]${now}(\\(|$)`));
  }
  expect(table).toMatch(/every \*_apply[^;]*plan_apply/);
}
