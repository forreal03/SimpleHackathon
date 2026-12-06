// CFG-7 in the MCP: the tools read every example under examples/ as it is. An example that turns on github_ops passes
// the GitHub tools' config check (status section github and event_get section schedule read it offline); one without
// it still shows its schedule, from the v2 config. Every example passes the checks of event_plan and backend_plan. A
// backend is refused only for add-ons this kit does not ship yet (D99); with the change examples/README.md gives for
// them, the same example passes.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { connectTo, REPO } from "./v2-helpers.js";

/** Each example event (example folder/event id), written out here: github_ops on, and add-ons on that the kit does not ship. */
const EXAMPLES: Record<string, { github: boolean; unshipped: string[] }> = {
  "reference-2track/example-2027": { github: true, unshipped: ["popular_vote"] },
  "company-internal/corp-hack-2027": { github: false, unshipped: ["award_show"] },
};

/** examples/README.md: turn the add-ons the kit does not ship off, and with popular_vote keep the votes out of the formula. */
function readmeFix(text: string, addons: string[]): string {
  let out = text;
  for (const id of addons) out = out.replace(new RegExp(`^  ${id}: .*$`, "m"), `  ${id}: { enabled: false }`);
  return addons.includes("popular_vote") ? out.replace(/^  formula: .*$/m, '  formula: "judge"') : out;
}

const EXAMPLES_DIR = path.join(REPO, "examples");
const found = readdirSync(EXAMPLES_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((d) => readdirSync(path.join(EXAMPLES_DIR, d.name, "events")).map((event) => `${d.name}/${event}`));

describe("the examples in the MCP tools (CFG-7)", () => {
  it("lists every example event", () => {
    expect(found.sort()).toEqual(Object.keys(EXAMPLES).sort());
  });

  it.each(Object.entries(EXAMPLES))("reads %s with the GitHub and Google tools", async (where, { github, unshipped }) => {
    const [example, event] = where.split("/") as [string, string];
    const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-example-"));
    cpSync(path.join(EXAMPLES_DIR, example), home, { recursive: true });
    const { call, restore } = await connectTo(home);
    try {
      const status = await call("status", { event, section: "github" });
      if (github) expect(status.isError, status.text).toBe(false);
      else expect(status.text).toMatch(/the GitHub tools need addons\.github_ops/);
      const schedule = await call("event_get", { event, section: "schedule" });
      expect(schedule.isError, schedule.text).toBe(false);
      if (!github) expect(schedule.json).toMatchObject({ timezone: "Asia/Seoul", github: expect.stringMatching(/github_ops is off/) });

      const plan = await call("event_plan", { event });
      expect(plan.isError, plan.text).toBe(false);
      expect(plan.json.plan_id).toMatch(/^pln_/);

      const file = path.join(home, "events", event, "event.yaml");
      let backend = await call("backend_plan", { event, tier: 0 });
      if (unshipped.length) {
        expect(backend.isError).toBe(true);
        expect(backend.text).toMatch(new RegExp(`does not have the add-on\\(s\\) ${unshipped.join(", ")}[\\s\\S]*D99`));
        writeFileSync(file, readmeFix(readFileSync(file, "utf8"), unshipped));
        backend = await call("backend_plan", { event, tier: 0 });
      }
      expect(backend.isError, backend.text).toBe(false);
      expect(backend.json).toMatchObject({ kind: "backend", tier: 0, plan_id: null });
    } finally {
      restore();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
