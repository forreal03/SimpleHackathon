// M3 J in the bundle: event_init_plan copies a past event through plan_apply, notice_plan needs a site, and doctor
// section drift reads an event without a backend. The site and backend steps themselves run in test/init-plan.test.ts.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { exampleHome, startServer } from "./harness.js";

describe("event_init_plan, notice_plan and doctor section drift in the bundle", () => {
  it("copies a past event, refuses a notice without a site, and shows an unbound event's drift", async () => {
    const home = exampleHome();
    const server = await startServer({ home });
    try {
      const plan = await server.call("event_init_plan", { event: "example-2028", from_event: "example-2027" });
      expect(plan.json.changes.map((c: { op: string }) => c.op)).toEqual(["copy_config"]);
      const done = await server.call("plan_apply", { event: "example-2028", plan_id: plan.json.plan_id, confirm_code: plan.json.confirm_code });
      expect(done.json.status).toBe("done");
      expect(readFileSync(path.join(home, "events", "example-2028", "event.yaml"), "utf8")).toMatch(/^  id: example-2028$/m);

      const notice = await server.call("notice_plan", { event: "example-2027", title: "안내", body: "본문" });
      expect(notice.isError).toBe(true);
      expect(notice.text).toMatch(/no site yet/);

      const drift = await server.call("doctor", { section: "drift", event: "example-2027" });
      expect(drift.json).toMatchObject({ sheet: "not bound", site: "not bound", in_sync: false });
      expect(existsSync(path.join(home, "events", "example-2027", "binding.json"))).toBe(false);
    } finally {
      await server.close();
    }
  });
});
