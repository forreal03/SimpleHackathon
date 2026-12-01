// CFG-3: which layer a change belongs in, and checking an event against a profile edit not saved yet.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkFile, chooseLayer, editYaml, layerOfPath } from "../src/index.js";

const HOME = path.resolve(import.meta.dirname, "../../../examples/company-internal");
const EVENT = path.join(HOME, "events/corp-hack-2027/event.yaml");
const PROFILE = path.join(HOME, "profiles/example-corp.yaml");

describe("layer choice", () => {
  it("puts what describes the organisation in the profile and the rest in the event", () => {
    const table: [string, "profile" | "event"][] = [
      ["intake.identity.email_domains", "profile"],
      ["intake.identity", "profile"],
      ["privacy.retention.days_after_event", "profile"],
      ["site.contact", "profile"],
      ["site.google_client_id", "profile"],
      ["event.timezone", "profile"],
      ["schedule.recruit.close", "event"],
      ["intake.eligibility", "event"],
      ["intake.identity_extra", "event"],
      ["site.tagline", "event"],
      ["privacy.items", "event"],
      ["prizes", "event"],
      ["addons.popular_vote", "event"],
    ];
    for (const [p, layer] of table) expect([p, layerOfPath(p)]).toEqual([p, layer]);
  });

  it("keeps an organisation path in the event when there is no profile or event.yaml sets it", () => {
    const text = "schema: 2\nkind: event\nsite:\n  contact: { email: a@example.com }\nprivacy: null\nintake:\n  identity:\n    email_domains: [example.com]\n";
    expect(chooseLayer("privacy.retention", "schema: 2\n", false)).toEqual({ layer: "event", reason: "no_profile" });
    expect(chooseLayer("site.contact", text, true)).toEqual({ layer: "event", reason: "event_sets_it" });
    expect(chooseLayer("intake.identity", text, true)).toEqual({ layer: "event", reason: "event_sets_it" });
    expect(chooseLayer("privacy.retention.days_after_event", text, true)).toEqual({ layer: "event", reason: "event_sets_it" });
    expect(chooseLayer("event.timezone", text, true)).toEqual({ layer: "profile" });
    expect(chooseLayer("schedule.recruit.close", text, true)).toEqual({ layer: "event" });
  });

  it("checks an event against a profile text given in place of the file", () => {
    const profile = editYaml(readFileSync(PROFILE, "utf8"), [{ path: "privacy.retention.days_after_event", value: 30 }]);
    const checked = checkFile(EVENT, { home: HOME, texts: { [PROFILE]: profile } });
    expect(checked.config?.privacy.retention).toEqual({ days_after_event: 30 });
    expect(checked.files.find((f) => f.path === PROFILE)?.text).toBe(profile);
    expect(checkFile(EVENT, { home: HOME }).config?.privacy.retention).toEqual({ days_after_event: 14 });
  });
});
